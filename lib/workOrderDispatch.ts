export const ACTIVE_WORK_ORDER_STATUSES = ['assigned', 'in_progress'] as const
export const TASK_TITLE_MAX_LENGTH = 200

export type AssignmentPerson = {
  id: string
  full_name: string
  employee_number: string | null
  role: string
}

export function normalizeTaskTitle(value: string) {
  return value.trim().replace(/\s+/g, ' ')
}

export function assignmentLabel(person: AssignmentPerson) {
  return person.employee_number ? `${person.full_name} (${person.employee_number})` : person.full_name
}

export function workOrderWriteError(error: { code: string; message: string }) {
  if (error.code === '23505' && error.message.includes('work_orders_one_active_assignee_idx')) {
    return 'This technician already has an active work order. Choose another technician or complete or unassign their active order first.'
  }
  if (error.code === '23503' && error.message.includes('work_orders_equipment_id_fkey')) {
    return 'The selected equipment is no longer available. Select another asset.'
  }
  return error.message
}
