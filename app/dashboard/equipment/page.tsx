'use client'

import { PageHeading } from '../_components/PageHeading'
import Link from 'next/link'
import { WorkOrderBadge } from '../work-orders/WorkOrderBadge'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Search, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { Permissions } from '@/lib/permissions'
import { equipmentLabel, UNNAMED_EQUIPMENT } from '@/lib/equipment'
import { useWorkspaceProfile } from '../_components/WorkspaceShell'

type EquipmentStatus = 'operational' | 'under_maintenance' | 'out_of_service'
const PAGE_SIZE = 25
const SEARCH_DELAY = 250

type NameStatus = '' | 'named' | 'missing'
type EquipmentQuery = { search: string; location: string; status: EquipmentStatus | ''; nameStatus: NameStatus; page: number }
const initialQuery: EquipmentQuery = { search: '', location: '', status: '', nameStatus: '', page: 1 }
type EquipmentResult = { key: string; records: EquipmentItem[]; count: number; error: boolean }

function postgrestLiteralPattern(value: string) {
  // Escape regex metacharacters first, then escape the quoted PostgREST value.
  const pattern = value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
  return '"' + pattern.replace(/["\\]/g, '\\$&') + '"'
}

const normalizeEquipmentStatus = (status?: string | null): EquipmentStatus => {
  if (status === 'under_maintenance' || status === 'out_of_service' || status === 'operational') {
    return status
  }
  return 'operational'
}

interface EquipmentItem {
  id: string
  name: string | null
  asset_tag: string | null
  location: string | null
  status: EquipmentStatus | null
}

interface MaintenanceHistoryItem {
  id: string
  title: string
  status: string
  priority: string
  created_at: string
  completed_at: string | null
  outcome_notes: string | null
}

export default function EquipmentPage() {
  const profile = useWorkspaceProfile()
  const router = useRouter()
  const searchInput = useRef<HTMLInputElement>(null)
  const [criteria, setCriteria] = useState<EquipmentQuery>(initialQuery)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<EquipmentResult | null>(null)
  const [name, setName] = useState('')
  const [serialNumber, setSerialNumber] = useState('')
  const [location, setLocation] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editAssetTag, setEditAssetTag] = useState('')
  const [editLocation, setEditLocation] = useState('')
  const [editStatus, setEditStatus] = useState<EquipmentStatus>('operational')
  const [savingEdit, setSavingEdit] = useState(false)
  const [selectedHistoryAsset, setSelectedHistoryAsset] = useState<EquipmentItem | null>(null)
  const [historyItems, setHistoryItems] = useState<MaintenanceHistoryItem[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const term = criteria.search.trim()
  const locationFilter = criteria.location.trim()
  const { page, status: statusFilter, nameStatus } = criteria
  const queryKey = JSON.stringify([term, locationFilter, statusFilter, nameStatus, page, revision])
  const currentResult = result?.key === queryKey ? result : null
  const loading = currentResult === null
  const count = currentResult?.count ?? 0
  const totalPages = Math.max(1, Math.ceil((currentResult?.count ?? result?.count ?? 0) / PAGE_SIZE))
  const activeFilters = Boolean(criteria.search || criteria.location || statusFilter || nameStatus)
  const visiblePages = [...new Set([1, page - 1, page, page + 1, totalPages])]
    .filter((number) => number >= 1 && number <= totalPages)
    .sort((left, right) => left - right)

  function refreshEquipment() {
    setRevision((value) => value + 1)
  }

  useEffect(() => {
    window.addEventListener('focus', refreshEquipment)
    return () => window.removeEventListener('focus', refreshEquipment)
  }, [])

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) router.replace('/')
    })
    return () => subscription.unsubscribe()
  }, [router])

  useEffect(() => {
    const controller = new AbortController()
    const first = (page - 1) * PAGE_SIZE

    async function loadEquipment() {
      const filters = []
      if (term) {
        const pattern = postgrestLiteralPattern(term)
        filters.push('or(asset_tag.imatch.' + pattern + ',name.imatch.' + pattern + ',location.imatch.' + pattern + ')')
      }
      if (locationFilter) filters.push('location.imatch.' + postgrestLiteralPattern(locationFilter))

      let query = supabase.from('equipment')
        .select('id, name, asset_tag, location, status', { count: 'exact' })
        .order('asset_tag', { ascending: true, nullsFirst: false })
        .order('id', { ascending: true })
        .range(first, first + PAGE_SIZE - 1)
        .abortSignal(controller.signal)
      if (filters.length) query = query.or('and(' + filters.join(',') + ')')
      if (statusFilter) query = query.eq('status', statusFilter)
      if (nameStatus === 'missing') query = query.is('name', null)
      if (nameStatus === 'named') query = query.not('name', 'is', null)

      try {
        const { data, error, count } = await query
        if (controller.signal.aborted) return
        const lastPage = Math.max(1, Math.ceil((count ?? 0) / PAGE_SIZE))
        if (page > 1 && (error?.code === 'PGRST103' || (count !== null && page > lastPage))) {
          setCriteria((current) => current.page === page && current.search.trim() === term &&
            current.location.trim() === locationFilter && current.status === statusFilter && current.nameStatus === nameStatus
            ? { ...current, page: count === null ? page - 1 : Math.min(page - 1, lastPage) } : current)
          return
        }
        if (error || count === null || !data) throw new Error('Equipment request failed')
        setResult({ key: queryKey, records: data as EquipmentItem[], count, error: false })
      } catch {
        if (!controller.signal.aborted) setResult({ key: queryKey, records: [], count: 0, error: true })
      }
    }

    const timer = window.setTimeout(() => void loadEquipment(), SEARCH_DELAY)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [term, locationFilter, statusFilter, nameStatus, page, queryKey])

  const handleAddEquipment = async (e: React.FormEvent) => {
    e.preventDefault()

    const normalizedTag = serialNumber.trim()
    if (!normalizedTag) {
      alert('Please enter an asset tag.')
      return
    }

    setSubmitting(true)

    try {
      const { error } = await supabase.from('equipment').insert([
        {
          name: name.trim() || null,
          asset_tag: normalizedTag,
          location: location.trim() || null,
          status: 'operational',
        },
      ])

      if (error) {
        if (error.code === '23505') {
          alert(
            normalizedTag
              ? `An asset with Asset Tag "${normalizedTag}" already exists. Please use a unique Asset Tag.`
              : 'An asset with this Asset Tag already exists. Please use a unique Asset Tag.'
          )
        } else {
          alert('Error adding equipment: ' + error.message)
        }
        return
      }

      setName('')
      setSerialNumber('')
      setLocation('')
      refreshEquipment()
    } finally {
      setSubmitting(false)
    }
  }

  const startEditing = (item: EquipmentItem) => {
    setEditingId(item.id)
    setEditName(item.name ?? '')
    setEditAssetTag(item.asset_tag ?? '')
    setEditLocation(item.location ?? '')
    setEditStatus(normalizeEquipmentStatus(item.status))
  }

  const cancelEditing = () => {
    setEditingId(null)
    setEditName('')
    setEditAssetTag('')
    setEditLocation('')
    setEditStatus('operational')
  }

  const handleSaveEdit = async (id: string) => {
    const normalizedName = editName.trim() || null
    const normalizedTag = editAssetTag.trim()
    if (!normalizedTag) {
      alert('Please enter an asset tag.')
      return
    }

    setSavingEdit(true)

    try {
      const { data, error } = await supabase
        .from('equipment')
        .update({
          name: normalizedName,
          asset_tag: normalizedTag,
          location: editLocation.trim() || null,
          status: editStatus,
        })
        .eq('id', id)
        .select('id')
        .maybeSingle()

      if (error) {
        if (error.code === '23505') {
          alert(
            normalizedTag
              ? `An asset with Asset Tag "${normalizedTag}" already exists. Please use a unique Asset Tag.`
              : 'An asset with this Asset Tag already exists. Please use a unique Asset Tag.'
          )
        } else {
          alert('Error updating equipment: ' + error.message)
        }
        return
      }

      if (!data) {
        alert('Equipment is no longer available or you do not have permission to edit it.')
        refreshEquipment()
        return
      }

      cancelEditing()
      if (selectedHistoryAsset?.id === id) {
        setSelectedHistoryAsset((prev) =>
          prev
            ? {
                ...prev,
                name: normalizedName,
                asset_tag: normalizedTag,
                location: editLocation.trim() || null,
                status: editStatus,
              }
            : null
        )
      }
      refreshEquipment()
    } finally {
      setSavingEdit(false)
    }
  }

  const handleViewHistory = async (item: EquipmentItem) => {
    setSelectedHistoryAsset(item)
    setHistoryItems([])
    setHistoryError(null)
    setLoadingHistory(true)

    try {
      const { data, error } = await supabase
        .from('work_orders')
        .select('id, title, status, priority, created_at, completed_at, outcome_notes')
        .eq('equipment_id', item.id)
        .order('created_at', { ascending: false })

      if (error) {
        setHistoryError(error.message)
      } else {
        setHistoryItems((data as MaintenanceHistoryItem[]) || [])
      }
    } catch (err) {
      setHistoryError('Failed to load maintenance history.')
      console.error('Error loading maintenance history:', err)
    } finally {
      setLoadingHistory(false)
    }
  }

  const closeHistory = () => {
    setSelectedHistoryAsset(null)
    setHistoryItems([])
    setHistoryError(null)
  }

  const canEdit = Boolean(profile && !profile.passwordChangeRequired && Permissions.canEditEquipment(profile.role))

  return (
    <div>
      <div className="module-stack">
        <PageHeading title="Equipment Registry" description="Register plant assets and review operational status and maintenance history." />

        {/* Add Equipment Form */}
        {canEdit && (
          <div className="surface surface-pad">
            <h2 className="text-lg font-semibold text-slate-800 mb-4">Register New Equipment</h2>
            <form onSubmit={handleAddEquipment} className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="equipment-field-1" className="block text-xs font-medium text-slate-600 mb-1">Equipment Name (Optional)</label>
                <input id="equipment-field-1"
                  type="text"
                  aria-describedby="equipment-name-help"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. CNC Milling Machine #2"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <p id="equipment-name-help" className="mt-1 text-xs text-slate-600">You can add a name later.</p>
              </div>
              <div>
                <label htmlFor="equipment-field-2" className="block text-xs font-medium text-slate-600 mb-1">Asset Tag</label>
                <input id="equipment-field-2"
                  type="text"
                  required
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="e.g. TAG-4421-Y"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label htmlFor="equipment-field-3" className="block text-xs font-medium text-slate-600 mb-1">Location</label>
                <input id="equipment-field-3"
                  type="text"
                  required
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="e.g. Building B - Bay 4"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="md:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="ws-button ws-button-primary"
                >
                  {submitting ? 'Registering...' : 'Register Equipment'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Equipment List Table */}
        <div className="surface overflow-hidden">
          <div className="surface-pad space-y-3 border-b border-slate-200">
            <h2 className="font-semibold">Registered Assets</h2>
            <div role="search" aria-label="Equipment register filters"
              className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4 xl:items-end">
              <div className="min-w-0 sm:col-span-2 xl:col-span-4">
                <label htmlFor="equipment-search" className="mb-1 block text-sm font-medium">Search equipment</label>
                <div className="relative">
                  <Search size={18} aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 my-auto text-slate-500" />
                  <input ref={searchInput} id="equipment-search" type="search" maxLength={120}
                    placeholder="Asset tag, name, or location"
                    value={criteria.search}
                    onChange={(event) => setCriteria({ ...criteria, search: event.target.value, page: 1 })}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-12 text-sm [&::-webkit-search-cancel-button]:hidden" />
                  {criteria.search && (
                    <button type="button" aria-label="Clear search"
                      className="workspace-icon-button absolute right-0 top-0"
                      onClick={() => {
                        setCriteria({ ...criteria, search: '', page: 1 })
                        searchInput.current?.focus()
                      }}><X size={17} aria-hidden="true" /></button>
                  )}
                </div>
              </div>
              <div className="min-w-0">
                <label htmlFor="equipment-location-filter" className="mb-1 block text-sm font-medium">Location</label>
                <input id="equipment-location-filter" type="text" maxLength={100} placeholder="All locations"
                  value={criteria.location}
                  onChange={(event) => setCriteria({ ...criteria, location: event.target.value, page: 1 })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
              </div>
              <div className="min-w-0">
                <label htmlFor="equipment-status-filter" className="mb-1 block text-sm font-medium">Equipment status</label>
                <select id="equipment-status-filter" value={statusFilter}
                  onChange={(event) => setCriteria({ ...criteria, status: event.target.value as EquipmentQuery['status'], page: 1 })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All statuses</option>
                  <option value="operational">Operational</option>
                  <option value="under_maintenance">Under maintenance</option>
                  <option value="out_of_service">Out of service</option>
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="equipment-name-status" className="mb-1 block text-sm font-medium">Name Status</label>
                <select id="equipment-name-status" value={nameStatus}
                  onChange={(event) => setCriteria({ ...criteria, nameStatus: event.target.value as NameStatus, page: 1 })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="">All Equipment</option>
                  <option value="named">Named Equipment</option>
                  <option value="missing">Missing Name</option>
                </select>
              </div>
              <button type="button" disabled={!activeFilters} className="ws-button ws-button-secondary"
                onClick={() => setCriteria(initialQuery)}>Clear all filters</button>
            </div>
            <p role="status" className="text-sm text-slate-600">
              {loading ? 'Loading equipment…' : currentResult.error ? 'Equipment results are unavailable.' :
                count + ' matching equipment ' + (count === 1 ? 'record' : 'records')}
            </p>
          </div>
          {loading ? (
            <div className="ws-empty min-h-32" aria-hidden="true">Fetching results…</div>
          ) : currentResult.error ? (
            <div className="ws-empty">
              <p>Unable to load equipment. Check your connection and try again.</p>
              <button type="button" className="ws-button ws-button-secondary mt-3" onClick={refreshEquipment}>Retry</button>
            </div>
          ) : count === 0 ? (
            <div className="ws-empty">{activeFilters
              ? 'No matching equipment found. Try a different term or clear the filters.'
              : 'No equipment is registered yet.'}</div>
          ) : (
            <div className="table-scroll" role="region" aria-label="Equipment register" tabIndex={0}>
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <th scope="col" className="px-6 py-3 font-medium">Name</th>
                    <th scope="col" className="px-6 py-3 font-medium">Asset Tag</th>
                    <th scope="col" className="px-6 py-3 font-medium">Location</th>
                    <th scope="col" className="px-6 py-3 font-medium">Status</th>
                    <th scope="col" className="px-6 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-700">
                  {currentResult.records.map((item) => {
                    const isEditing = editingId === item.id
                    const currentStatus = normalizeEquipmentStatus(item.status)

                    return (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="px-6 py-4 font-medium text-slate-900">
                          {isEditing ? (
                            <input
                              aria-label="Equipment name"
                              type="text"
                              value={editName}
                              disabled={savingEdit}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-sm text-slate-900"
                            />
                          ) : (
                            item.name || <span className="font-normal text-slate-600">{UNNAMED_EQUIPMENT}</span>
                          )}
                        </td>

                        <td className="px-6 py-4 font-mono text-xs text-slate-600">
                          {isEditing ? (
                            <input
                              aria-label="Asset tag"
                              type="text"
                              value={editAssetTag}
                              disabled={savingEdit}
                              onChange={(e) => setEditAssetTag(e.target.value)}
                              className="w-full px-2.5 py-1.5 font-mono text-xs border border-slate-300 rounded-md text-slate-900"
                            />
                          ) : (
                            item.asset_tag || '—'
                          )}
                        </td>

                        <td className="px-6 py-4">
                          {isEditing ? (
                            <input
                              aria-label="Location"
                              type="text"
                              value={editLocation}
                              disabled={savingEdit}
                              onChange={(e) => setEditLocation(e.target.value)}
                              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-sm text-slate-900"
                            />
                          ) : (
                            item.location || '—'
                          )}
                        </td>

                        <td className="px-6 py-4">
                          {isEditing ? (
                            <select
                              aria-label="Equipment status"
                              value={editStatus}
                              disabled={savingEdit}
                              onChange={(e) => setEditStatus(normalizeEquipmentStatus(e.target.value))}
                              className="px-2.5 py-1.5 border border-slate-300 rounded-md text-xs font-medium text-slate-900 bg-white"
                            >
                              <option value="operational">OPERATIONAL</option>
                              <option value="under_maintenance">UNDER MAINTENANCE</option>
                              <option value="out_of_service">OUT OF SERVICE</option>
                            </select>
                          ) : (
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${
                                currentStatus === 'operational'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : currentStatus === 'under_maintenance'
                                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                  : 'bg-red-50 text-red-700 border border-red-200'
                              }`}
                            >
                              {currentStatus.replaceAll('_', ' ').toUpperCase()}
                            </span>
                          )}
                        </td>

                        <td className="px-6 py-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleViewHistory(item)}
                              className="px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                            >
                              History
                            </button>

                            {canEdit && (
                              isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={savingEdit}
                                    onClick={() => handleSaveEdit(item.id)}
                                    className="px-3 py-1 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md disabled:opacity-50"
                                  >
                                    {savingEdit ? 'Saving...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingEdit}
                                    onClick={cancelEditing}
                                    className="px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md disabled:opacity-50"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={editingId !== null}
                                  onClick={() => startEditing(item)}
                                  className="px-3 py-1 text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded-md disabled:opacity-40"
                                >
                                  Edit
                                </button>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!currentResult?.error && Boolean(result?.count) && (
            <nav aria-label="Equipment pagination"
              className="surface-pad flex flex-wrap items-center justify-between gap-3 border-t border-slate-200">
              <p className="text-sm text-slate-600">Page {page} of {totalPages}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="ws-button ws-button-secondary"
                  disabled={loading || page <= 1} onClick={() => setCriteria({ ...criteria, page: page - 1 })}>
                  Previous
                </button>
                {visiblePages.map((number, index) => (
                  <Fragment key={number}>
                    {index > 0 && number - visiblePages[index - 1] > 1 && <span aria-hidden="true">…</span>}
                    <button type="button" aria-label={'Page ' + number} aria-current={number === page ? 'page' : undefined}
                      className={number === page ? 'ws-button ws-button-primary' : 'ws-button ws-button-secondary'}
                      disabled={loading || number === page} onClick={() => setCriteria({ ...criteria, page: number })}>
                      {number}
                    </button>
                  </Fragment>
                ))}
                <button type="button" className="ws-button ws-button-secondary"
                  disabled={loading || page >= totalPages} onClick={() => setCriteria({ ...criteria, page: page + 1 })}>
                  Next
                </button>
              </div>
            </nav>
          )}
        </div>

        {/* Linked Maintenance History Panel */}
        {selectedHistoryAsset && (
          <div className="surface surface-pad space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-800">
                  Maintenance History — {equipmentLabel(selectedHistoryAsset)}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Asset Tag: <span className="font-mono">{selectedHistoryAsset?.asset_tag || '—'}</span>
                  {' • '}
                  Location: <span>{selectedHistoryAsset?.location || '—'}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={closeHistory}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Close
              </button>
            </div>

            {loadingHistory ? (
              <div className="py-6 text-center text-sm text-slate-500">
                Loading maintenance history...
              </div>
            ) : historyError ? (
              <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                Error loading history: {historyError}
              </div>
            ) : historyItems.length === 0 ? (
              <div className="py-6 text-center text-sm text-slate-500">
                No work orders linked to this asset yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {historyItems.map((wo) => (
                  <div
                    key={wo.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link href={`/dashboard/work-orders/${wo.id}`} className="ws-link text-sm font-semibold">
                          {wo.title}
                        </Link>
                        <WorkOrderBadge kind="status" value={wo.status} />
                        <WorkOrderBadge kind="priority" value={wo.priority} />
                      </div>

                      <p className="text-xs text-slate-500">
                        Created: {new Date(wo.created_at).toLocaleDateString()}
                        {wo.completed_at
                          ? ` • Completed: ${new Date(wo.completed_at).toLocaleDateString()}`
                          : ''}
                      </p>

                      {wo.outcome_notes && (
                        <p className="text-xs text-slate-600 bg-slate-50 px-3 py-1.5 rounded-md border border-slate-100">
                          Notes: {wo.outcome_notes}
                        </p>
                      )}
                    </div>

                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
