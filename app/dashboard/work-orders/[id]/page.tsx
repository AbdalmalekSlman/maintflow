'use client'

import { use, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { PlantRole } from '@/lib/permissions'
import { getWorkOrderAssignmentOptions, getWorkOrderTechnicianNames, updateWorkOrderAssignment } from '@/app/actions/workOrders'
import { assignedTechnicianLabel, workOrderWriteError } from '@/lib/workOrderDispatch'
import type { AssignmentPerson, WorkOrderTechnician } from '@/lib/workOrderDispatch'
import TechnicianPicker from '../TechnicianPicker'

interface WorkOrder {
  id: string
  title: string
  description: string
  priority: string
  status: string
  outcome_notes: string

  equipment?: {
    name: string
    asset_tag: string
    location: string
  } | null

  team_leader?: {
    full_name: string
  } | null

  team_leader_id: string | null
  assignments: WorkOrderTechnician[]
}

interface InventoryPart {
  id: string
  part_name: string
  part_number: string
  stock_quantity: number
}

interface UsedPart {
  id: string
  quantity_used: number
  part: { part_name: string; part_number: string }
}

export default function WorkOrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params)
  const workOrderId = resolvedParams.id

  const [workOrder, setWorkOrder] = useState<WorkOrder | null>(null)
  const [inventoryList, setInventoryList] = useState<InventoryPart[]>([])
  const [usedParts, setUsedParts] = useState<UsedPart[]>([])
  const [selectedPartId, setSelectedPartId] = useState('')
  const [quantityUsed, setQuantityUsed] = useState('1')
  const [outcomeNotes, setOutcomeNotes] = useState('')
  const [loading, setLoading] = useState(true)
  const [submittingPart, setSubmittingPart] = useState(false)
  const [savingOutcome, setSavingOutcome] = useState(false)
  const [assignment, setAssignment] = useState<string[] | null>(null)
  const [assignedNames, setAssignedNames] = useState<AssignmentPerson[]>([])
  const [namesError, setNamesError] = useState('')
  const [availableTechnicians, setAvailableTechnicians] = useState<AssignmentPerson[]>([])
  const [assignmentError, setAssignmentError] = useState('')
  const [assignmentBusy, setAssignmentBusy] = useState(false)
  const assignmentLock = useRef(false)
const savingOutcomeRef = useRef(false)
  
  const [userRole, setUserRole] = useState<PlantRole | null>(null)
  const [notFound, setNotFound] = useState(false)
  const router = useRouter()

  const isClosed = workOrder?.status === 'verified_closed'

const isPendingReview =
  workOrder?.status === 'completed_pending_review'

const isEditingLocked = isClosed || isPendingReview
  const isReadOnly = userRole === 'manager' || userRole === 'stock_keeper'
  const canApproveClose =
    userRole === 'admin' || userRole === 'superintendent' || userRole === 'team_leader'
const selectedPart = inventoryList.find((p) => p.id === selectedPartId)
const equipment = workOrder?.equipment
  const assignedIds = workOrder?.assignments.map(({ technician_id }) => technician_id) ?? []
  const assignmentChanged = assignment !== null
    && (assignment.length !== assignedIds.length || assignment.some((id) => !assignedIds.includes(id)))
  const loadAssignment = async () => {
    const result = await getWorkOrderAssignmentOptions(workOrderId)
    setAvailableTechnicians(result.technicians ?? [])
    if (result.error) setAssignmentError(result.error)
  }

  const saveAssignment = async () => {
    if (!workOrder || assignment === null || assignmentLock.current) return
    assignmentLock.current = true
    setAssignmentBusy(true)
    setAssignmentError('')
    try {
      const result = await updateWorkOrderAssignment(workOrderId, assignedIds, assignment)
      if (!result.success) {
        setAssignmentError(result.error)
        await loadAssignment()
      } else {
        setAssignment(null)
        await fetchWorkOrderDetails()
      }
    } catch {
      setAssignmentError('Unable to confirm the assignment. Refresh the work order before retrying.')
    } finally {
      assignmentLock.current = false
      setAssignmentBusy(false)
    }
  }
  const fetchWorkOrderDetails = useCallback(async () => {
    if (!workOrderId) return

    // Fetch current user's role so view-only roles stay restricted
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (user) {
      const { data: profile } = await supabase
        .from('users')
        .select('role')
        .eq('id', user.id)
        .single()

      if (profile?.role) {
        setUserRole(profile.role as PlantRole)
      }
    }

    // Fetch Work Order with team_leader and assignee relations
    const { data: woData, error: woError } = await supabase
  .from('work_orders')
  .select(
    'id, title, description, priority, status, outcome_notes, team_leader_id, equipment:equipment_id(name, asset_tag, location), team_leader:team_leader_id(full_name), assignments:work_order_technicians(technician_id)'
  )
  .eq('id', workOrderId)
  .single()
  .overrideTypes<WorkOrder, { merge: false }>()

if (woError || !woData) {
  setNotFound(true)
  setLoading(false)
  return
}
    setNotFound(false)
    setWorkOrder(woData)
    setNamesError('')
    try {
      setAssignedNames(await getWorkOrderTechnicianNames([workOrderId]))
    } catch {
      setAssignedNames([])
      setNamesError('Unable to load technician names. Refresh and try again.')
    }
    setOutcomeNotes(woData.outcome_notes || '')

    const { data: partsData } = await supabase
      .from('work_order_parts')
      .select('id, quantity_used, part:part_id(part_name, part_number)')
      .eq('work_order_id', workOrderId)

    if (partsData) {
      setUsedParts(partsData as unknown as UsedPart[])
    }

    const { data: invData } = await supabase
      .from('inventory')
      .select('id, part_name, part_number, stock_quantity')
      .order('part_name')

    if (invData) {
      setInventoryList(invData)
    }

    setLoading(false)
   }, [workOrderId])

useEffect(() => {
  if (!workOrderId) return

  const timer = window.setTimeout(() => {
    void fetchWorkOrderDetails()
  }, 0)

  return () => {
    window.clearTimeout(timer)
  }
}, [fetchWorkOrderDetails, workOrderId])

  

const handleLogPart = async (e: React.FormEvent) => {
  e.preventDefault()
  if (isReadOnly || isEditingLocked || !selectedPartId) return

  const rawQty = quantityUsed.trim()
  if (!/^\d+$/.test(rawQty)) {
    alert('Validation error: Quantity used must be a whole number greater than 0.')
    return
  }

  const qty = Number(rawQty)
  if (!Number.isInteger(qty) || qty < 1) {
    alert('Validation error: Quantity used must be at least 1.')
    return
  }

  if (selectedPart && qty > selectedPart.stock_quantity) {
    alert(
      `Insufficient stock: only ${selectedPart.stock_quantity} available for ${selectedPart.part_name}.`
    )
    return
  }

  setSubmittingPart(true)

  const { error } = await supabase.rpc('log_work_order_part', {
    p_work_order_id: workOrderId,
    p_part_id: selectedPartId,
    p_quantity_used: qty,
  })

  if (error) {
    alert('Error logging part: ' + error.message)
  } else {
    setSelectedPartId('')
    setQuantityUsed('1')
    await fetchWorkOrderDetails()
  }

  setSubmittingPart(false)
}

 const handleSaveOutcome = async () => {
  if (
  isReadOnly ||
  isEditingLocked ||
  !workOrder ||
  savingOutcomeRef.current
) return

  savingOutcomeRef.current = true
  setSavingOutcome(true)

  try {
    const nextStatus = canApproveClose ? 'verified_closed' : 'completed_pending_review'

    const { data, error } = await supabase
  .from('work_orders')
  .update({
    outcome_notes: outcomeNotes.trim() || null,
    status: nextStatus,
    completed_at: new Date().toISOString(),
  })
  .eq('id', workOrderId)
  .eq('status', workOrder.status)
  .select('id')
  .maybeSingle()

    if (error || !data) {
  alert(
    error
      ? workOrderWriteError(error)
      : 'Work Order was not updated. Please refresh and try again.'
  )
  await fetchWorkOrderDetails()
} else {
  router.replace('/dashboard/work-orders')
  router.refresh()
}
  } finally {
    savingOutcomeRef.current = false
    setSavingOutcome(false)
  }
}

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-600">
        Loading work order...
      </div>
    )
  }
if (notFound) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white p-8 rounded-xl border border-slate-200 shadow-sm text-center space-y-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          404 • Not Found
        </p>
        <h1 className="text-xl font-bold text-slate-900">Work Order Unavailable</h1>
        <p className="text-sm text-slate-600">
          This work order does not exist or is not assigned to your account.
        </p>
        <button
          type="button"
          onClick={() => router.push('/dashboard/work-orders')}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition"
        >
          ← Back to Work Orders
        </button>
      </div>
    </div>
  )
}
  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">{workOrder?.title}</h1>
            <p className="text-sm text-slate-500">
              Work Order ID: <span className="font-mono">{workOrderId}</span>
            </p>
          </div>
          <button
            onClick={() => router.push('/dashboard/work-orders')}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition"
          >
            ← Back to Work Orders
          </button>
        </div>

        {/* Overview Card */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 border-b border-slate-100 pb-4">
            <div>
              <span className="text-xs text-slate-400 block uppercase font-semibold">Status</span>
              <span
                className={`inline-flex mt-1 px-3 py-1 rounded-full text-xs font-semibold border uppercase ${
                  isClosed
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-blue-50 text-blue-700 border-blue-200'
                }`}
              >
                {workOrder?.status?.replace(/_/g, ' ')}
              </span>
            </div>
            <div>
              <span className="text-xs text-slate-400 block uppercase font-semibold">Priority</span>
              <span className="inline-flex mt-1 px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-800 uppercase">
                {workOrder?.priority}
              </span>
            </div>
            <div>
              <span className="text-xs text-slate-400 block uppercase font-semibold">Team Leader</span>
              <span className="text-sm font-medium text-slate-800 mt-1 block">
                {workOrder?.team_leader?.full_name || (workOrder?.team_leader_id ? 'Assigned' : 'Unassigned')}
              </span>
            </div>
            <div>
              <span className="text-xs text-slate-400 block uppercase font-semibold">Assigned Technicians</span>
              <span className="text-sm font-medium text-slate-800 mt-1 block">
                {assignedIds.map((id) => assignedTechnicianLabel(id, assignedNames)).join(', ') || 'Unassigned'}
              </span>
            </div>
          </div>

          {namesError && <p role="alert" className="text-sm text-red-700">{namesError}</p>}
          {workOrder && canApproveClose && !isEditingLocked && (
            <div className="space-y-2">
              {assignmentError && <p role="alert" className="text-sm text-red-700">{assignmentError}</p>}
              {assignment === null ? (
                <button type="button" className="text-sm font-medium text-blue-700" onClick={() => {
                  setAssignment(assignedIds)
                  setAssignmentError('')
                  void loadAssignment()
                }}>Change assigned technicians</button>
              ) : (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-full">
                    <TechnicianPicker
                      people={[...availableTechnicians, ...assignedNames.filter((person) =>
                        assignment.includes(person.id) && !availableTechnicians.some((option) => option.id === person.id))]}
                      selected={assignment} onChange={setAssignment} disabled={assignmentBusy}
                      onFocus={() => void loadAssignment()} />
                  </div>
                  <button type="button" disabled={assignmentBusy || !assignmentChanged}
                    onClick={() => void saveAssignment()} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50">
                    {assignmentBusy ? 'Saving…' : 'Save assignment'}
                  </button>
                  <button type="button" disabled={assignmentBusy} onClick={() => { setAssignment(null); setAssignmentError('') }}
                    className="px-2 py-2 text-sm text-slate-700">Cancel</button>
                </div>
              )}
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold text-slate-400 uppercase">
              Instructions & Description
            </h3>
            <p className="text-sm text-slate-700 mt-1">
              {workOrder?.description || 'No description provided.'}
            </p>
          </div>

          {equipment && (
  <div className="bg-slate-50 p-4 rounded-lg border border-slate-200 space-y-1">
    <h3 className="text-xs font-semibold text-slate-500 uppercase">
      Target Asset
    </h3>

    <p className="text-sm font-semibold text-slate-900">
      {equipment.name}{' '}
      <span className="font-mono text-xs text-slate-500">
        ({equipment.asset_tag})
      </span>
    </p>

    <p className="text-xs text-slate-600">
      Location: {equipment.location}
    </p>
  </div>
)}
        </div>

        {/* Log Spare Parts Section */}
        {!isReadOnly && (
          <div
  className={`p-6 rounded-xl border shadow-sm space-y-4 transition-colors ${
    isEditingLocked
      ? 'bg-slate-100 border-slate-300'
      : 'bg-white border-slate-200'
  }`}
>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-800">Log Spare Parts Used</h2>
              {isEditingLocked && (
  <span className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full">
    {isClosed
      ? 'Verified Closed — Editing Disabled'
      : 'Pending Review — Editing Disabled'}
  </span>
)}
            </div>

            <form
              onSubmit={handleLogPart}
              className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end"
            >
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Select Spare Part
                </label>
                <select
  required
  disabled={isEditingLocked || submittingPart}
  value={selectedPartId}
  onChange={(e) => setSelectedPartId(e.target.value)}
  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 bg-white disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-600"
>
  <option value="">Choose part from inventory...</option>
  {inventoryList.map((part) => (
    <option key={part.id} value={part.id} disabled={part.stock_quantity <= 0}>
      {part.part_name} ({part.part_number}) — In Stock: {part.stock_quantity}
      {part.stock_quantity <= 0 ? ' (Out of Stock)' : ''}
    </option>
  ))}
</select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Quantity Used
                </label>
                <div className="flex gap-2">
                  <input
  type="number"
  min="1"
  step="1"
  max={selectedPart?.stock_quantity ?? undefined}
  required
  disabled={isEditingLocked || submittingPart}
  value={quantityUsed}
  onChange={(e) => setQuantityUsed(e.target.value)}
  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-600"
/>
                  <button
                    type="submit"
                    disabled={isEditingLocked || submittingPart}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shadow-sm"
                  >
                    {submittingPart ? 'Logging...' : 'Log Part'}
                  </button>
                </div>
              </div>
            </form>

            {usedParts.length > 0 && (
              <div className="border-t border-slate-100 pt-4 mt-4">
                <h3 className="text-xs font-semibold text-slate-500 uppercase mb-2">
                  Parts Logged For This Task
                </h3>
                <ul className="divide-y divide-slate-100 text-sm">
                  {usedParts.map((up) => (
                    <li
                      key={up.id}
                      className="py-2 flex justify-between items-center text-slate-700"
                    >
                      <span>
                        {up.part?.part_name}{' '}
                        <span className="font-mono text-xs text-slate-400">
                          ({up.part?.part_number})
                        </span>
                      </span>
                      <span className="font-semibold text-slate-900">Qty: {up.quantity_used}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Outcome Notes & Completion */}
        {!isReadOnly && (
          <div
  className={`p-6 rounded-xl border shadow-sm space-y-4 transition-colors ${
    isEditingLocked
      ? 'bg-slate-100 border-slate-300'
      : 'bg-white border-slate-200'
  }`}
>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-800">Outcome & Completion Notes</h2>
              {isEditingLocked && (
  <span className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full">
    {isClosed
      ? 'Verified Closed — Editing Disabled'
      : 'Pending Review — Editing Disabled'}
  </span>
)}
            </div>

            <textarea
              rows={3}
              disabled={isEditingLocked || savingOutcome}
              value={outcomeNotes}
              onChange={(e) => setOutcomeNotes(e.target.value)}
              placeholder="Summarize work performed, test results, or recommendations..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <div className="flex justify-end">
              <button
  type="button"
  disabled={isEditingLocked || savingOutcome}
  onClick={handleSaveOutcome}
  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
>
  {isClosed
  ? 'Verified Closed'
  : isPendingReview
  ? 'Pending Review — Locked'
  : savingOutcome
  ? 'Saving...'
  : 'Save Notes & Complete Task'}
</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
