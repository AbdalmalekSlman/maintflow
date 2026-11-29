import { Permissions, type PlantRole } from '@/lib/permissions'

export type ModuleIcon = 'dashboard' | 'workOrders' | 'schedule' | 'equipment' |
  'inventory' | 'analytics' | 'users' | 'passwords' | 'account'

type WorkspaceModule = {
  href: string
  label: string
  description: string
  icon: ModuleIcon
  group: 'workspace' | 'administration'
  visible?: (role: PlantRole) => boolean
}

const modules: WorkspaceModule[] = [
  { href: '/dashboard', label: 'Dashboard', description: '', icon: 'dashboard', group: 'workspace' },
  { href: '/dashboard/work-orders', label: 'Work Orders', description: 'Dispatch work, manage assignments, and track completion.', icon: 'workOrders', group: 'workspace' },
  { href: '/dashboard/preventive-maintenance', label: 'Preventive Maintenance', description: 'Plan recurring service and review upcoming schedules.', icon: 'schedule', group: 'workspace' },
  { href: '/dashboard/equipment', label: 'Equipment', description: 'Browse plant assets and review their operating status.', icon: 'equipment', group: 'workspace' },
  { href: '/dashboard/inventory', label: 'Inventory', description: 'Check spare parts, stock levels, and reorder thresholds.', icon: 'inventory', group: 'workspace' },
  { href: '/dashboard/analytics', label: 'Analytics', description: 'Review maintenance performance and operational metrics.', icon: 'analytics', group: 'workspace', visible: Permissions.canViewAnalytics },
  { href: '/dashboard/users', label: 'User Management', description: 'View personnel and their assigned roles.', icon: 'users', group: 'administration', visible: Permissions.canViewUsers },
  { href: '/dashboard/password-reset-requests', label: 'Password Reset Requests', description: 'Review staff requests for password assistance.', icon: 'passwords', group: 'administration', visible: Permissions.canManageUsers },
]

export function workspaceModules(role: PlantRole) {
  return modules.filter(({ visible }) => !visible || visible(role))
}

export function activeWorkspaceModule(pathname: string, role: PlantRole) {
  return workspaceModules(role).find(({ href }) =>
    pathname === href || (href !== '/dashboard' && pathname.startsWith(href + '/')))
}

export const roleLabel: Record<PlantRole, string> = {
  admin: 'Administrator',
  manager: 'Manager',
  superintendent: 'Superintendent',
  team_leader: 'Team Leader',
  technician: 'Technician',
  shift_technician: 'Shift Technician',
  stock_keeper: 'Stock Keeper',
}
