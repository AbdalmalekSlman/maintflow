'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { Permissions, PlantRole } from '@/lib/permissions'
import { addWorkOrderTaskTitle, createWorkOrder, getWorkOrderAssignmentOptions, getWorkOrderTechnicianNames } from '@/app/actions/workOrders'
import { createEquipment } from '@/app/actions/equipment'
import { assignedTechnicianLabel, assignmentLabel, TASK_TITLE_MAX_LENGTH, workOrderWriteError } from '@/lib/workOrderDispatch'
import type { AssignmentPerson, WorkOrderTechnician } from '@/lib/workOrderDispatch'
import DispatchPicker from './DispatchPicker'
import TechnicianPicker from './TechnicianPicker'
type WorkOrderPriority =
  | 'low'
  | 'medium'
  | 'high'
  | 'urgent'

type WorkOrderStatus =
  | 'assigned'
  | 'in_progress'
  | 'completed_pending_review'
  | 'verified_closed'
interface WorkOrder {
  id: string
  title: string
  description: string
  priority: WorkOrderPriority
status: WorkOrderStatus
  created_at: string

  equipment: { name: string } | null
  team_leader: { full_name: string } | null
  team_leader_id: string | null
  assignments: WorkOrderTechnician[]
}

interface EquipmentOption {
  id: string
  name: string
  asset_tag: string | null
  location: string | null
}

export default function WorkOrdersPage() {
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>([])
  const [equipmentList, setEquipmentList] = useState<EquipmentOption[]>([])
  const [teamLeaders, setTeamLeaders] = useState<AssignmentPerson[]>([])
  const [technicians, setTechnicians] = useState<AssignmentPerson[]>([])
  const [titles, setTitles] = useState<string[]>([])
  const [catalogError, setCatalogError] = useState('')
  const [pmTitle, setPmTitle] = useState('')
  const [pmScheduleId, setPmScheduleId] = useState('')
  const [assignmentError, setAssignmentError] = useState('')
  const [loading, setLoading] = useState(true)
  const [userRole, setUserRole] = useState<PlantRole | null>(null)
  const [currentUserName, setCurrentUserName] = useState<string>('')

  // Form state
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<WorkOrderPriority>('medium')
  const [equipmentId, setEquipmentId] = useState('')
  const [teamLeaderId, setTeamLeaderId] = useState('')
  const [assignedTo, setAssignedTo] = useState<string[]>([])
  const [assignedNames, setAssignedNames] = useState<AssignmentPerson[]>([])
  const [technicianFilter, setTechnicianFilter] = useState('')
  const [listError, setListError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submitLock = useRef(false)
  const [formError, setFormError] = useState('')
  const [adding, setAdding] = useState<'title' | 'equipment' | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const [asset, setAsset] = useState({ name: '', asset_tag: '', location: '' })
  const [savingOption, setSavingOption] = useState(false)
  const optionLock = useRef(false)

  const router = useRouter()
  const visibleOrders = technicianFilter
    ? workOrders.filter((order) => order.assignments.some(({ technician_id }) => technician_id === technicianFilter))
    : workOrders

  // Derived role flags
  const isReadOnly = userRole === 'manager' || userRole === 'stock_keeper'
  const isShiftTech = userRole === 'shift_technician'
const canVerifyClose =
  userRole === 'admin' || userRole === 'superintendent' || userRole === 'team_leader'
  const refreshAssignments = useCallback(async () => {
    const result = await getWorkOrderAssignmentOptions()
    setTeamLeaders(result.leaders ?? [])
    setTechnicians(result.technicians ?? [])
    setAssignmentError(result.error ?? '')
    if (result.technicians) {
      const available = result.technicians
      setAssignedTo((selected) => selected.filter((id) => available.some((person) => person.id === id)))
    }
  }, [])

  const refreshTitles = useCallback(async () => {
    const { data, error } = await supabase.from('work_order_task_titles').select('title').order('title')
    if (error) setCatalogError('Unable to load task titles. Refresh and try again.')
    else {
      setCatalogError('')
      setTitles(data.map((item) => item.title))
    }
  }, [])

  const fetchData = useCallback(async (draft?: URLSearchParams) => {
    setLoading(true)

    // 1. Get current logged-in user session
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      setLoading(false)
      return
    }

    // 2. Fetch user profile to check role and display name
    const { data: profile } = await supabase
      .from('users')
      .select('role, full_name')
      .eq('id', user.id)
      .single()

    const activeRole = (profile?.role as PlantRole) || null
    const pmSchedule = draft?.get('pmSchedule')
    if (pmSchedule && activeRole && Permissions.canCreateWorkOrder(activeRole)) {
      const { data, error } = await supabase.from('pm_schedules')
        .select('title, description, equipment_id, frequency, next_due_date')
        .eq('id', pmSchedule)
        .maybeSingle()

      if (error || !data) {
        alert('The preventive maintenance schedule could not be loaded.')
      } else {
        const draftTitle = `PM: ${data.title}`
        setPmTitle(draftTitle)
        setPmScheduleId(pmSchedule)
        setTitle(draftTitle)
        setDescription(data.description ||
          `Preventive maintenance (${data.frequency}) scheduled for ${data.next_due_date}`)
        setEquipmentId(data.equipment_id ?? '')
        setPriority(draft?.get('pmPriority') === 'high' ? 'high' : 'medium')
      }
    }
    setUserRole(activeRole)
    setCurrentUserName(profile?.full_name || 'Current User')

    // 3. Build query based on role
    const query = supabase
      .from('work_orders')
      .select(
        'id, title, description, priority, status, created_at, team_leader_id, equipment:equipment_id(name), team_leader:team_leader_id(full_name), assignments:work_order_technicians(technician_id)'
      )
      .order('created_at', { ascending: false })

    const { data: woData, error: woError } = await query.overrideTypes<WorkOrder[], { merge: false }>()

    setListError('')
    if (woError) {
      setListError('Unable to load work orders. Refresh and try again.')
    } else {
      setWorkOrders(woData)
      try {
        setAssignedNames(await getWorkOrderTechnicianNames(woData.map((workOrder) => workOrder.id)))
      } catch {
        setAssignedNames([])
        setListError('Unable to load technician names. Refresh and try again.')
      }
    }
    const { data: eqData } = await supabase.from('equipment').select('id, name, asset_tag, location').order('name')
    if (eqData) setEquipmentList(eqData)

    if (activeRole && Permissions.canCreateWorkOrder(activeRole)) {
      await Promise.all([refreshAssignments(), refreshTitles()])
    }

    setLoading(false)
    }, [refreshAssignments, refreshTitles])

 useEffect(() => {
  const timer = window.setTimeout(() => {
    void fetchData(new URLSearchParams(window.location.search))
  }, 0)

  return () => window.clearTimeout(timer)
}, [fetchData])

  useEffect(() => {
    if (!userRole || !Permissions.canCreateWorkOrder(userRole)) return
    const refresh = () => { void refreshAssignments() }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [userRole, refreshAssignments])

  

  const handleCreateWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitLock.current || adding) return
    if (!title || !equipmentId || !teamLeaderId || (!isShiftTech && !assignedTo.length)) {
      setFormError('Select a task title, target equipment, team leader, and technician.')
      return
    }
    submitLock.current = true
    setSubmitting(true)
    setFormError('')
    try {
      const data = new FormData()
      for (const [name, value] of Object.entries({
        title, description, priority, equipment_id: equipmentId, team_leader_id: teamLeaderId,
        pm_schedule_id: title === pmTitle ? pmScheduleId : '',
      })) data.set(name, value)
      for (const id of assignedTo) data.append('technician_ids', id)
      const result = await createWorkOrder(data)
      if (!result.success) {
        setFormError(result.error)
        await refreshAssignments()
        return
      }
      setTitle('')
      setPmTitle('')
      setPmScheduleId('')
      setDescription('')
      setPriority('medium')
      setEquipmentId('')
      setTeamLeaderId('')
      setAssignedTo([])
      await fetchData()
    } catch {
      setFormError('Unable to create the work order. Check the work order list before retrying.')
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  const saveOption = async () => {
    if (!adding || optionLock.current) return
    optionLock.current = true
    setSavingOption(true)
    setFormError('')
    try {
      if (adding === 'title') {
        if (!newTitle.trim()) return setFormError('Enter a task title.')
        const result = await addWorkOrderTaskTitle(newTitle)
        if (!result.title) { await refreshTitles(); return setFormError(result.error ?? 'Unable to save the task title.') }
        setTitles((existing) => [...new Set([...existing, result.title])].sort())
        setTitle(result.title)
        setNewTitle('')
      } else {
        if (!asset.name.trim()) return setFormError('Enter an equipment name.')
        const data = new FormData()
        for (const [name, value] of Object.entries(asset)) data.set(name, value)
        const result = await createEquipment(data)
        if (!result.success) return setFormError(result.error)
        setEquipmentList((existing) => [...existing.filter((item) => item.id !== result.equipment.id), result.equipment])
        setEquipmentId(result.equipment.id)
        setAsset({ name: '', asset_tag: '', location: '' })
      }
      setAdding(null)
    } catch {
      setFormError('Unable to save the option. Refresh and check the list before retrying.')
    } finally {
      optionLock.current = false
      setSavingOption(false)
    }
  }

  const updateStatus = async (
  workOrder: WorkOrder,
  newStatus: WorkOrderStatus
) => {
    if (isReadOnly) return

    const { data, error } = await supabase
      .from('work_orders')
      .update({ status: newStatus })
      .eq('id', workOrder.id)
      .eq('status', workOrder.status)
      .select('id')
      .maybeSingle()

    if (error || !data) {
      alert(error ? `Unable to update status: ${workOrderWriteError(error)}` :
        'This work order changed or is no longer available. Review its current status before retrying.')
    }

    await fetchData()
  }

  const titleOptions = [...new Set(pmTitle ? [pmTitle, ...titles] : titles)].map((item) => ({ value: item, label: item }))

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Work Orders Dispatch</h1>
            <p className="text-sm text-slate-500">
              Assign a mandatory Team Leader and technicians to plant maintenance tasks
            </p>
          </div>
          <button
            onClick={() => router.push('/dashboard')}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition"
          >
            ← Back to Dashboard
          </button>
        </div>

        {/* Create Work Order Form */}
        {userRole && Permissions.canCreateWorkOrder(userRole) && (
          <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-800 mb-4">Dispatch New Work Order</h2>
            {assignmentError && <p role="alert" className="mb-4 text-sm text-red-700">{assignmentError}</p>}
            {catalogError && <p role="alert" className="mb-4 text-sm text-red-700">{catalogError}</p>}
            {formError && <p role="alert" className="mb-4 text-sm text-red-700">{formError}</p>}
            <form onSubmit={handleCreateWorkOrder} className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <DispatchPicker label="Task Title" options={titleOptions} value={title} onSelect={setTitle}
                  addLabel="+ Add New Task Title" onAdd={() => setAdding('title')} />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Priority</label>
                <select
                  value={priority}
                  onChange={(e) =>
  setPriority(e.target.value as WorkOrderPriority)
}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>

              <div>
                <DispatchPicker label="Target Equipment" options={equipmentList.map((item) => ({
                  value: item.id, label: [item.name, item.asset_tag, item.location].filter(Boolean).join(' · '),
                }))} value={equipmentId} onSelect={setEquipmentId}
                  addLabel="+ Add New Equipment" onAdd={Permissions.canEditEquipment(userRole) ? () => setAdding('equipment') : undefined} />
              </div>

              <div>
                <label htmlFor="dispatch-team-leader" className="block text-xs font-medium text-slate-600 mb-1">
                  Assign Team Leader (Required)
                </label>
                <select
                  id="dispatch-team-leader"
                  required
                  value={teamLeaderId}
                  onChange={(e) => setTeamLeaderId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">Select Team Leader</option>
                  {teamLeaders.map((tl) => (
                    <option key={tl.id} value={tl.id}>
                      {assignmentLabel(tl)}
                    </option>
                  ))}
                </select>
              </div>

              {isShiftTech ? (
                <div>
                  <label htmlFor="dispatch-technician" className="mb-1 block text-xs font-medium text-slate-600">
                    Assigned technician
                  </label>
                  <input id="dispatch-technician" value={currentUserName || 'Assigned to You'} disabled
                    className="w-full rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm text-slate-600" />
                </div>
              ) : (
                <TechnicianPicker people={technicians} selected={assignedTo} onChange={setAssignedTo}
                  onFocus={() => void refreshAssignments()} disabled={submitting} />
              )}
              {adding && (
                <fieldset disabled={savingOption} className="space-y-3 rounded-lg border border-slate-200 p-4 md:col-span-3">
                  <legend className="px-1 text-sm font-medium text-slate-800">{adding === 'title' ? 'New Task Title' : 'New Equipment'}</legend>
                  {adding === 'title' ? (
                    <label className="block text-xs text-slate-700">Title
                      <input value={newTitle} maxLength={TASK_TITLE_MAX_LENGTH} onChange={(e) => setNewTitle(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                    </label>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-3">
                      {([['name', 'Equipment name'], ['asset_tag', 'Asset tag (optional)'], ['location', 'Location (optional)']] as const).map(([key, label]) => (
                        <label key={key} className="block text-xs text-slate-700">{label}
                          <input value={asset[key]} onChange={(e) => setAsset({ ...asset, [key]: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-3">
                    <button type="button" onClick={() => void saveOption()} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">
                      {savingOption ? 'Saving…' : adding === 'title' ? 'Save Task Title' : 'Save Equipment'}
                    </button>
                    <button type="button" onClick={() => { setAdding(null); setFormError('') }} className="px-2 text-sm text-slate-700">Cancel</button>
                  </div>
                </fieldset>
              )}

              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Description & Instructions
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Provide details on symptoms, required tools, or safety notes..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="md:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={submitting || adding !== null}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition disabled:opacity-50 shadow-sm"
                >
                  {submitting ? 'Dispatching...' : 'Dispatch Work Order'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Work Orders List */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="font-semibold text-slate-800">Work Orders ({visibleOrders.length})</h2>
            {assignedNames.length > 0 && (
              <label className="mt-2 block text-sm text-slate-700">
                Filter by technician
                <select value={technicianFilter} onChange={(event) => setTechnicianFilter(event.target.value)}
                  className="ml-2 max-w-full rounded-lg border border-slate-300 px-2 py-1">
                  <option value="">All technicians</option>
                  {assignedNames.map((person) => <option key={person.id} value={person.id}>{assignmentLabel(person)}</option>)}
                </select>
              </label>
            )}
            {listError && <p role="alert" className="mt-2 text-sm text-red-700">{listError}</p>}
          </div>
          {loading ? (
            <div className="p-8 text-center text-slate-500">Loading work orders...</div>
          ) : visibleOrders.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              {technicianFilter ? 'No work orders match this technician.' : 'No work orders dispatched yet.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {visibleOrders.map((wo) => (
                <div
                  key={wo.id}
                  className="p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50 transition"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h3
                        onClick={() => router.push(`/dashboard/work-orders/${wo.id}`)}
                        className="font-semibold text-slate-900 hover:text-blue-600 cursor-pointer transition"
                      >
                        {wo.title}
                      </h3>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                          wo.priority === 'urgent'
                            ? 'bg-red-100 text-red-800'
                            : wo.priority === 'high'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        {wo.priority}
                      </span>
                    </div>
                    <p className="text-sm text-slate-600">{wo.description || 'No description provided.'}</p>
                    <p className="text-xs text-slate-400">
                      Equipment:{' '}
                      <span className="font-medium text-slate-700">
                        {wo.equipment?.name || 'General Facility'}
                      </span>{' '}
                      • Team Leader:{' '}
                      <span className="font-medium text-slate-700">
                        {wo.team_leader?.full_name || (wo.team_leader_id ? 'Assigned' : 'Unassigned')}
                      </span>{' '}
                      • Technicians:{' '}
                      <span className="font-medium text-slate-700">
                        {wo.assignments.map(({ technician_id }) => assignedTechnicianLabel(technician_id, assignedNames)).join(', ') || 'Unassigned'}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-semibold ${
                        wo.status === 'verified_closed'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : wo.status === 'completed_pending_review'
                          ? 'bg-purple-50 text-purple-700 border border-purple-200'
                          : wo.status === 'in_progress'
                          ? 'bg-blue-50 text-blue-700 border border-blue-200'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      {wo.status.replace(/_/g, ' ').toUpperCase()}
                    </span>
                    {isReadOnly ? (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 capitalize">
                        {wo.status.replace('_', ' ')}
                      </span>
                    ) : (
                      <select
  value={wo.status}
  disabled={
    (userRole === 'technician' ||
      userRole === 'shift_technician') &&
    (wo.status === 'completed_pending_review' ||
      wo.status === 'verified_closed')
  }
  onChange={(e) =>
    updateStatus(
      wo,
      e.target.value as WorkOrderStatus
    )
  }
  className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-600 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
>
  <option value="assigned">Assigned</option>
  <option value="in_progress">In Progress</option>
  <option value="completed_pending_review">
    Pending Review
  </option>
  <option
    value="verified_closed"
    disabled={!canVerifyClose}
  >
    Verified Closed
  </option>
</select>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
