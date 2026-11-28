// app/actions/workOrders.ts  (equipment.ts / inventory.ts follow the same shape)
'use server'
import { revalidatePath } from 'next/cache'
import { verifyUserRole } from '@/utils/supabase/auth-guard'
import { createAdminClient } from '@/utils/supabase/admin'
import type { PlantRole } from '@/lib/permissions'
import { ACTIVE_WORK_ORDER_STATUSES, normalizeTaskTitle, TASK_TITLE_MAX_LENGTH, workOrderWriteError } from '@/lib/workOrderDispatch'
import type { AssignmentPerson } from '@/lib/workOrderDispatch'

const DISPATCH_ROLES: PlantRole[] = ['admin', 'superintendent', 'team_leader', 'shift_technician']
const PRIORITIES = ['low','medium','high','urgent']
const STATUSES = ['assigned','in_progress','completed_pending_review','verified_closed']
type Result = { success: true } | { success: false; error: string }

export async function getWorkOrderAssignmentOptions(orderId?: string) {
  try {
    const { role, supabase } = await verifyUserRole(DISPATCH_ROLES)
    const current = orderId
      ? await supabase.from('work_orders').select('id, assigned_to').eq('id', orderId).single()
      : null
    if (current?.error) return { error: 'Unable to load the current assignment.' }
    const assignmentRoles = role === 'shift_technician'
      ? ['admin', 'team_leader']
      : ['admin', 'team_leader', 'technician', 'stock_keeper']
    const { data, error } = await createAdminClient()
      .from('users')
      .select('id, full_name, employee_number, role, active_orders:work_orders!work_orders_assigned_to_fkey(id)')
      .in('role', assignmentRoles)
      .in('active_orders.status', ACTIVE_WORK_ORDER_STATUSES)
      .order('full_name')
      .overrideTypes<(AssignmentPerson & { active_orders: { id: string }[] })[], { merge: false }>()

    if (error) throw error
    const leaders: AssignmentPerson[] = []
    const technicians: AssignmentPerson[] = []
    for (const { active_orders, ...person } of data ?? []) {
      if (person.role === 'admin' || person.role === 'team_leader') leaders.push(person)
      else if (active_orders.every((workOrder) => workOrder.id === current?.data?.id) || person.id === current?.data?.assigned_to) {
        technicians.push(person)
      }
    }
    return { leaders, technicians }
  } catch {
    return { error: 'Unable to load work order assignment options.' }
  }
}

export async function addWorkOrderTaskTitle(value: string) {
  try {
    const { supabase } = await verifyUserRole(DISPATCH_ROLES)
    const title = typeof value === 'string' ? normalizeTaskTitle(value) : ''
    if (!title || title.length > TASK_TITLE_MAX_LENGTH) return { error: 'Enter a task title of 1–200 characters.' }
    const { data, error } = await supabase.from('work_order_task_titles').insert({ title }).select('title').single()
    if (error) return { error: error.code === '23505' ? 'This task title already exists. Select it from the list.' : 'Unable to save the task title.' }
    return { title: data.title as string }
  } catch {
    return { error: 'You are not permitted to add a task title.' }
  }
}

export async function createWorkOrder(formData: FormData): Promise<Result> {
  try {
    const { supabase, user, role } = await verifyUserRole(DISPATCH_ROLES)
    const title = String(formData.get('title') ?? '').trim()
    const priority = String(formData.get('priority') ?? 'medium')
    const equipmentId = String(formData.get('equipment_id') ?? '')
    const leaderId = String(formData.get('team_leader_id') ?? '')
    const assigneeId = role === 'shift_technician' ? user.id : String(formData.get('assigned_to') ?? '')
    if (!title) return { success: false, error: 'Select a task title.' }
    const scheduleId = String(formData.get('pm_schedule_id') ?? '')
    if (scheduleId) {
      const schedule = await supabase.from('pm_schedules').select('title').eq('id', scheduleId).maybeSingle()
      if (schedule?.error || !schedule?.data || title !== `PM: ${schedule.data.title}`.trim()) {
        return { success: false, error: 'The preventive maintenance draft changed. Reload it or select a task title.' }
      }
    } else {
      if (title.length > TASK_TITLE_MAX_LENGTH) return { success: false, error: 'Select a task title of 1–200 characters.' }
      const catalog = await supabase.from('work_order_task_titles').select('title').eq('title', title).maybeSingle()
      if (catalog.error || !catalog.data) return { success: false, error: 'Select a saved task title.' }
    }
    if (!equipmentId) return { success: false, error: 'Select target equipment.' }
    if (!leaderId || !assigneeId) return { success: false, error: 'Select a team leader and technician.' }
    if (!PRIORITIES.includes(priority)) return { success: false, error: 'Invalid priority.' }

    const { error } = await supabase.from('work_orders').insert({
      title,
      description: String(formData.get('description') ?? '').trim() || null,
      equipment_id: equipmentId,
      team_leader_id: leaderId,
      assigned_to: assigneeId,
      priority, status: 'assigned', created_by: user.id,
    })
    if (error) return { success: false, error: workOrderWriteError(error) }
    revalidatePath('/dashboard/work-orders')
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Unexpected error' }
  }
}

export async function updateWorkOrderAssignment(id: string, previousAssignee: string | null, assignee: string | null): Promise<Result> {
  try {
    const { supabase } = await verifyUserRole(['admin', 'superintendent', 'team_leader'])
    let update = supabase.from('work_orders').update({ assigned_to: assignee }).eq('id', id)
      .in('status', ACTIVE_WORK_ORDER_STATUSES)
    update = previousAssignee === null ? update.is('assigned_to', null) : update.eq('assigned_to', previousAssignee)
    const { data, error } = await update.select('id').maybeSingle()
    if (error) return { success: false, error: workOrderWriteError(error) }
    if (!data) return { success: false, error: 'This work order changed or is no longer active. Refresh and try again.' }
    revalidatePath('/dashboard/work-orders')
    return { success: true }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unable to update assignment.' }
  }
}

export async function updateWorkOrderStatus(id: string, status: string): Promise<Result> {
  try {
    const { supabase } = await verifyUserRole(['admin','superintendent','team_leader','technician','shift_technician'])
    if (!STATUSES.includes(status)) return { success: false, error: 'Invalid status.' }
    const { data, error } = await supabase.from('work_orders').update({ status }).eq('id', id).select('id')
    if (error) return { success: false, error: error.message }
    if (!data?.length) return { success: false, error: 'Not permitted or work order not found.' }
    revalidatePath('/dashboard/work-orders')
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Unexpected error' }
  }
}
