export const roleLabel = {
  admin: 'Administrator',
  manager: 'Manager',
  superintendent: 'Superintendent',
  team_leader: 'Team Leader',
  technician: 'Technician',
  contractor_engineer: 'Contractor Engineer',
  shift_technician: 'Shift Technician',
  stock_keeper: 'Stock Keeper',
} as const

export type PlantRole = keyof typeof roleLabel
export const plantRoles = Object.keys(roleLabel).filter(isPlantRole)

export function isPlantRole(value: unknown): value is PlantRole {
  return typeof value === 'string' && Object.hasOwn(roleLabel, value)
}

export function permissionRole(role: PlantRole): Exclude<PlantRole, 'contractor_engineer'> {
  return role === 'contractor_engineer' ? 'technician' : role
}

export const technicianDispatchRoles = ['technician', 'contractor_engineer', 'stock_keeper'] as const

export const Permissions = {
  // User & Role Management (Admin: Full | Manager & Superintendent: View Only)
  canManageUsers: (role: PlantRole) => role === 'admin',
  canViewUsers: (role: PlantRole) => ['admin', 'manager', 'superintendent'].includes(role),

  // Work Orders (Manager is View Only)
  canViewAllWorkOrders: (role: PlantRole) => ['admin', 'manager', 'superintendent'].includes(role),
  canCreateWorkOrder: (role: PlantRole) => ['admin', 'superintendent', 'team_leader', 'shift_technician'].includes(role), // Manager excluded

  // Preventive Maintenance (Manager is View Only)
  canManagePM: (role: PlantRole) => ['admin', 'superintendent', 'team_leader'].includes(role), // Manager excluded

  // Inventory & Spare Parts (Manager is View Only)
  canManageInventory: (role: PlantRole) => ['admin', 'stock_keeper', 'superintendent', 'team_leader'].includes(role), // Manager excluded

  // Equipment & Assets (Manager is View Only)
  canEditEquipment: (role: PlantRole) => ['admin', 'superintendent', 'team_leader'].includes(role), // Manager excluded

  // Operational Analytics (Manager has view access to analytics)
  canViewAnalytics: (role: PlantRole) => ['admin', 'manager', 'superintendent', 'team_leader'].includes(role),
}
