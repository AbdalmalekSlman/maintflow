import { NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { isTrustedRequestOrigin } from '@/utils/auth/request-origin'
import { employeeAuthEmail, parseEmployeeAccount } from '@/utils/auth/employee-account'

export async function POST(request: Request) {
  if (!isTrustedRequestOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: me, error: roleError } = await supabase.from('users')
      .select('role, must_change_password').eq('id', user.id).single()
    if (roleError || me?.role !== 'admin' || me.must_change_password) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const account = parseEmployeeAccount(await request.json().catch(() => null))
    if (!account) {
      return NextResponse.json(
        { error: 'Enter a valid employee number, name, temporary password, role, and optional phone. Do not submit an email address.' },
        { status: 400 },
      )
    }

    const admin = createAdminClient()
    const { data: existing, error: lookupError } = await admin.from('users')
      .select('id').eq('employee_number', account.employeeNumber).maybeSingle()
    if (lookupError) {
      return NextResponse.json({ error: 'Unable to check employee number.' }, { status: 500 })
    }
    if (existing) {
      return NextResponse.json({ error: 'Employee number already exists.' }, { status: 409 })
    }

    const authEmail = employeeAuthEmail(account.employeeNumber)
    const { data, error } = await admin.auth.admin.createUser({
      email: authEmail,
      password: account.password,
      email_confirm: true,
      user_metadata: { full_name: account.fullName },
    })
    if (error || !data.user) {
      const duplicate = error?.code === 'email_exists' || error?.code === 'user_already_exists'
      const status = duplicate ? 409 : error?.status === 422 ? 400 : 500
      return NextResponse.json(
        { error: duplicate ? 'Employee sign-in identity already exists.' : 'Unable to create the sign-in account.' },
        { status },
      )
    }

    const { error: profileError } = await admin.rpc('provision_employee_profile', {
      p_actor_id: user.id,
      p_user_id: data.user.id,
      p_employee_number: account.employeeNumber,
      p_auth_email: authEmail,
      p_full_name: account.fullName,
      p_role: account.role,
      p_email: null,
      p_phone: account.contactPhone,
    })
    if (profileError) {
      // If the request outcome is uncertain, leave the identity for reconciliation.
      // Deleting it could also delete a profile that was successfully committed.
      const rolledBack = /^[0-9A-Z]{5}$/.test(profileError.code) || profileError.code === 'PGRST202'
      if (!rolledBack) {
        console.error('Employee provisioning outcome uncertain', { userId: data.user.id })
        return NextResponse.json({ error: 'Account creation requires administrator review.' }, { status: 500 })
      }

      const { error: cleanupError } = await admin.auth.admin.deleteUser(data.user.id)
      if (cleanupError) {
        console.error('Employee provisioning cleanup failed', { userId: data.user.id })
        return NextResponse.json({ error: 'Account creation requires administrator review.' }, { status: 500 })
      }

      const status = profileError.code === '23505' ? 409 : profileError.code === '42501' ? 403 : 500
      return NextResponse.json(
        { error: status === 409 ? 'Employee number already exists.' : 'Unable to create the employee profile.' },
        { status },
      )
    }
    return NextResponse.json({ success: true, userId: data.user.id })
  } catch {
    console.error('Employee provisioning failed unexpectedly')
    return NextResponse.json({ error: 'Unable to create the employee account.' }, { status: 500 })
  }
}


export async function DELETE(request: Request) {
  try {
    // 1. Authenticate current user
    const supabase = await createClient()

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    // 2. Verify Admin role
    const { data: me, error: roleError } = await supabase
      .from('users')
      .select('role, must_change_password')
      .eq('id', user.id)
      .single()

    if (roleError || me?.role !== 'admin' || me.must_change_password) {
      return NextResponse.json(
        { error: 'Forbidden: Admin access required' },
        { status: 403 }
      )
    }

    // 3. Validate target user ID
    const targetUserId = new URL(request.url)
      .searchParams.get('userId')

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    if (!targetUserId || !uuidPattern.test(targetUserId)) {
      return NextResponse.json(
        { error: 'Valid user ID is required' },
        { status: 400 }
      )
    }

    // 4. Prevent deleting yourself
    if (targetUserId === user.id) {
      return NextResponse.json(
        { error: 'You cannot delete your own Admin account' },
        { status: 400 }
      )
    }

    // 5. Find target user
    const { data: target, error: targetError } = await supabase
      .from('users')
      .select('id, full_name, role')
      .eq('id', targetUserId)
      .maybeSingle()

    if (targetError) {
      return NextResponse.json(
        { error: targetError.message },
        { status: 500 }
      )
    }

    if (!target) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      )
    }

    // 6. Prevent deleting the last Admin
    if (target.role === 'admin') {
      const { count, error: countError } = await supabase
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'admin')

      if (countError) {
        return NextResponse.json(
          { error: 'Unable to verify Admin accounts' },
          { status: 500 }
        )
      }

      if ((count ?? 0) <= 1) {
        return NextResponse.json(
          { error: 'Cannot delete the last Admin account' },
          { status: 409 }
        )
      }
    }

    // 7. Prevent orphaning active maintenance assignments
    const { count: assignedCount, error: assignedError } =
      await supabase
        .from('work_orders')
        .select('id, assignments:work_order_technicians!inner(technician_id)', { count: 'exact', head: true })
        .eq('assignments.technician_id', targetUserId)
        .or('status.is.null,status.neq.verified_closed')

    if (assignedError) {
      return NextResponse.json(
        { error: 'Unable to check assigned work orders' },
        { status: 500 }
      )
    }

    const { count: leaderCount, error: leaderError } =
      await supabase
        .from('work_orders')
        .select('id', { count: 'exact', head: true })
        .eq('team_leader_id', targetUserId)
        .or('status.is.null,status.neq.verified_closed')

    if (leaderError) {
      return NextResponse.json(
        { error: 'Unable to check Team Leader assignments' },
        { status: 500 }
      )
    }

    if ((assignedCount ?? 0) > 0 || (leaderCount ?? 0) > 0) {
      return NextResponse.json(
        {
          error:
            'This user has active work orders. Reassign or close them before deleting the account.',
          assignedWorkOrders: assignedCount ?? 0,
          ledWorkOrders: leaderCount ?? 0,
        },
        { status: 409 }
      )
    }

    // 8. Initialize Supabase Admin client
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

    if (!serviceKey) {
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      )
    }

    const admin = createAdminClient()

    // 9. Delete Supabase Auth account
    // public.users is deleted through its existing
    // ON DELETE CASCADE foreign key.
    const { error: deleteError } =
      await admin.auth.admin.deleteUser(targetUserId)

    if (deleteError) {
      const message = deleteError.message

      return NextResponse.json(
        { error: message },
        {
          status: message.toLowerCase().includes('last admin')
            ? 409
            : 400,
        }
      )
    }

    return NextResponse.json({
      success: true,
      message: `${target.full_name || 'User'} was successfully deleted`,
      userId: targetUserId,
    })

  } catch (error) {
    console.error('User deletion error:', error)

    return NextResponse.json(
      { error: 'Unexpected error while deleting user' },
      { status: 500 }
    )
  }
}
