import {
  Boxes, CalendarDays, ChartNoAxesCombined, ClipboardList, Factory,
  KeyRound, LayoutDashboard, UserRound, Users,
} from 'lucide-react'
import type { ModuleIcon } from './navigation'

const icons = {
  dashboard: LayoutDashboard,
  workOrders: ClipboardList,
  schedule: CalendarDays,
  equipment: Factory,
  inventory: Boxes,
  analytics: ChartNoAxesCombined,
  users: Users,
  passwords: KeyRound,
  account: UserRound,
}

export function WorkspaceIcon({ name, size = 20 }: { name: ModuleIcon; size?: number }) {
  const Icon = icons[name]
  return <Icon aria-hidden="true" size={size} strokeWidth={1.8} />
}
