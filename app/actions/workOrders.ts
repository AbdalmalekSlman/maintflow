// app/actions/workOrders.ts  (equipment.ts / inventory.ts follow the same shape)
'use server'
import { revalidatePath } from 'next/cache'
import { verifyUserRole } from '@/utils/supabase/auth-guard'
import { createAdminClient } from '@/utils/supabase/admin'
import { technicianDispatchRoles, type PlantRole } from '@/lib/permissions'
import { normalizeTaskTitle, TASK_TITLE_MAX_LENGTH, workOrderWriteError } from '@/lib/workOrderDispatch'
import type { AssignmentPerson } from '@/lib/workOrderDispatch'

const DISPATCH_ROLES: PlantRole[] = ['admin', 'superintendent', 'team_leader', 'shift_technician']
const PRIORITIES = ['low','medium','high','urgent']
const STATUSES = ['assigned','in_progress','completed_pending_review','verified_closed']
type Result = { success: true } | { success: false; error: string }

export async function getWorkOrderTechnicianNames(orderIds: string[]) {
  const { supabase } = await verifyUserRole(['admin', 'superintendent', 'team_leader', 'technician', 'shift_technician', 'manager', 'stock_keeper'])
  if (!orderIds.length) return []
  const { data, error } = await supabase.from('work_order_technicians')
    .select('technician_id').in('work_order_id', orderIds)
  if (error) throw new Error('Unable to load assigned technician names.')
  const ids = [...new Set(data.map((assignment) => assignment.technician_id as string))]
  if (!ids.length) return []
  const names = await createAdminClient().from('users')
    .select('id, full_name, employee_number, role').in('id', ids)
    .overrideTypes<AssignmentPerson[], { merge: false }>()
  if (names.error) throw new Error('Unable to load assigned technician names.')
  return names.data
}

export async function getWorkOrderAssignmentOptions(orderId?: string) {
  try {
    const { role, supabase } = await verifyUserRole(DISPATCH_ROLES)
    const current = orderId
      ? await supabase.from('work_orders').select('id').eq('id', orderId).single()
      : null
    if (current?.error) return { error: 'Unable to load the current assignment.' }
    const assignmentRoles = role === 'shift_technician'
      ? ['admin', 'team_leader']
      : ['admin', 'team_leader', ...technicianDispatchRoles]
    const { data, error } = await createAdminClient()
      .from('users')
      .select('id, full_name, employee_number, role, assignments:work_order_technicians(work_order_id)')
      .in('role', assignmentRoles)
      .eq('assignments.active', true)
      .order('full_name')
      .overrideTypes<(AssignmentPerson & { assignments: { work_order_id: string }[] })[], { merge: false }>()

    if (error) throw error
    const leaders: AssignmentPerson[] = []
    const technicians: AssignmentPerson[] = []
    for (const { assignments, ...person } of data ?? []) {
      if (person.role === 'admin' || person.role === 'team_leader') leaders.push(person)
      else if (assignments.every((assignment) => assignment.work_order_id === current?.data?.id)) {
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
    const selected = formData.getAll('technician_ids').map(String)
    const legacy = String(formData.get('assigned_to') ?? '')
    const technicianIds = role === 'shift_technician' ? [user.id] : selected.length ? selected : legacy ? [legacy] : []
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
    if (!leaderId || !technicianIds.length) return { success: false, error: 'Select a team leader and technician.' }
    if (!PRIORITIES.includes(priority)) return { success: false, error: 'Invalid priority.' }

    const { error } = await supabase.rpc('create_work_order_with_technicians', {
      p_title: title,
      p_description: String(formData.get('description') ?? '').trim() || null,
      p_equipment_id: equipmentId,
      p_team_leader_id: leaderId,
      p_priority: priority,
      p_technician_ids: technicianIds,
    })
    if (error) return { success: false, error: workOrderWriteError(error) }
    revalidatePath('/dashboard/work-orders')
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Unexpected error' }
  }
}

export async function updateWorkOrderAssignment(id: string, previousIds: string[], technicianIds: string[]): Promise<Result> {
  try {
    const { supabase } = await verifyUserRole(['admin', 'superintendent', 'team_leader'])
    const { error } = await supabase.rpc('set_work_order_technicians', {
      p_order_id: id, p_previous_ids: previousIds, p_technician_ids: technicianIds,
    })
    if (error) return { success: false, error: workOrderWriteError(error) }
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
    if (error) return { success: false, error: workOrderWriteError(error) }
    if (!data?.length) return { success: false, error: 'Not permitted or work order not found.' }
    revalidatePath('/dashboard/work-orders')
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Unexpected error' }
  }
}
