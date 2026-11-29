const statuses: Record<string, { label: string; tone?: string }> = {
  assigned: { label: 'Assigned' },
  in_progress: { label: 'In progress', tone: 'blue' },
  completed_pending_review: { label: 'Pending review', tone: 'amber' },
  verified_closed: { label: 'Verified closed', tone: 'teal' },
}

const priorities: Record<string, { label: string; tone?: string }> = {
  low: { label: 'Low' },
  medium: { label: 'Medium', tone: 'blue' },
  high: { label: 'High', tone: 'amber' },
  urgent: { label: 'Urgent', tone: 'red' },
}

export function WorkOrderBadge({ value, kind }: { value?: string; kind: 'status' | 'priority' }) {
  const entry = value ? (kind === 'status' ? statuses[value] : priorities[value]) : undefined
  return <span className="ws-state" data-tone={entry?.tone}>{entry?.label ?? value?.replaceAll('_', ' ') ?? 'Unspecified'}</span>
}
