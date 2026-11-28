import 'server-only'
import { createHmac } from 'node:crypto'
import type { PlantRole } from '@/lib/permissions'

const roles = new Set<string>([
  'admin', 'manager', 'superintendent', 'team_leader',
  'technician', 'shift_technician', 'stock_keeper',
] satisfies PlantRole[])

function optionalContact(value: unknown): string | null | undefined {
  if (value == null) return null
  return typeof value === 'string' ? value.trim() || null : undefined
}

export function parseEmployeeAccount(body: Record<string, unknown> | null) {
  const { employee_number, email, phone, password, full_name, role } = body ?? {}
  const contactEmail = optionalContact(email)
  const rawPhone = optionalContact(phone)
  const contactPhone = typeof rawPhone === 'string' ? rawPhone.replace(/[ ()-]/g, '') : rawPhone
  if (
    typeof employee_number !== 'string' || !/^[1-9][0-9]{0,19}$/.test(employee_number) ||
    typeof password !== 'string' || password.length < 8 || password.length > 1024 ||
    typeof full_name !== 'string' || !full_name.trim() || full_name.trim().length > 200 ||
    typeof role !== 'string' || !roles.has(role) ||
    contactEmail === undefined || (contactEmail !== null && (
      contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail) ||
      /\.(?:invalid|localhost|test|example)$/i.test(contactEmail)
    )) ||
    contactPhone === undefined || (contactPhone !== null && !/^\+?[0-9]{7,15}$/.test(contactPhone))
  ) return null

  return {
    employeeNumber: employee_number,
    contactEmail,
    contactPhone,
    password,
    fullName: full_name.trim(),
    role,
  }
}

export function employeeAuthEmail(employeeNumber: string) {
  const key = process.env.AUTH_RATE_LIMIT_SECRET
  if (!key || key.length < 32) throw new Error('Employee identity configuration is missing')
  const digest = createHmac('sha256', key).update(`employee-auth-identity:v1:${employeeNumber}`).digest('hex')
  return `employee-${digest.slice(0, 48)}@maintflow.invalid`
}
