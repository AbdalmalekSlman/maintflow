'use client'

import { useEffect, useId, useState } from 'react'
import { equipmentLabel, equipmentTextPattern, postgrestLiteralPattern, type EquipmentOption } from '@/lib/equipment'
import { supabase } from '@/lib/supabase'

const PAGE_SIZE = 25
const COLUMNS = 'id, asset_tag, name'

export default function EquipmentPicker({ value, onSelect, onAdd }: {
  value: EquipmentOption | null
  onSelect: (equipment: EquipmentOption | null) => void
  onAdd?: () => void
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; rows: EquipmentOption[]; hasNext: boolean; error: boolean }>()
  const term = search.trim()
  const key = JSON.stringify([term, page, retry])
  const current = result?.key === key ? result : undefined

  useEffect(() => {
    const controller = new AbortController()
    const size = term ? PAGE_SIZE - 1 : PAGE_SIZE
    const start = page * size
    const timer = window.setTimeout(async () => {
      const exact = '^' + equipmentTextPattern(term) + '$'
      let query = supabase.from('equipment').select(COLUMNS, { count: 'exact' })
        .order('asset_tag').order('id').range(start, start + size - 1).abortSignal(controller.signal)
      if (term) {
        const pattern = postgrestLiteralPattern(term)
        query = query.or('asset_tag.imatch.' + pattern + ',name.imatch.' + pattern + ',location.imatch.' + pattern)
          .not('asset_tag', 'imatch', exact)
      }
      try {
        const [matches, exactMatch] = await Promise.all([
          query,
          term && page === 0
            ? supabase.from('equipment').select(COLUMNS).filter('asset_tag', 'imatch', exact)
              .order('id').limit(1).abortSignal(controller.signal).maybeSingle()
            : null,
        ])
        if (controller.signal.aborted) return
        if (matches.error || exactMatch?.error || matches.count === null) throw new Error('Equipment lookup failed')
        setResult({
          key, rows: exactMatch?.data ? [exactMatch.data, ...matches.data] : matches.data,
          hasNext: matches.count > start + size, error: false,
        })
      } catch {
        if (!controller.signal.aborted) setResult({ key, rows: [], hasNext: false, error: true })
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [term, page, key])

  const rows = current?.rows ?? []
  const options = value && !rows.some(({ id }) => id === value.id) ? [value, ...rows] : rows
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-slate-600">Target Equipment (Required)</label>
      <input type="search" aria-label="Search target equipment" maxLength={120}
        placeholder="Asset tag, name, or location" value={search}
        onChange={(event) => { setSearch(event.target.value); setPage(0) }}
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
      <select id={id} required value={value ? 'option:' + value.id : ''} onChange={(event) => {
        if (event.target.value === '__add__') onAdd?.()
        else onSelect(options.find(({ id }) => 'option:' + id === event.target.value) ?? null)
      }} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900">
        <option value="">Select target equipment</option>
        {options.map((item) => <option key={item.id} value={'option:' + item.id}>{equipmentLabel(item)}</option>)}
        {onAdd && <option value="__add__">+ Add New Equipment</option>}
      </select>
      <p role="status" className="text-xs text-slate-600">
        {!current ? 'Loading equipment…' : current.error ? 'Could not load equipment.' :
          rows.length === 0 ? 'No equipment matches your search.' : ''}
      </p>
      {current?.error && <button type="button" className="ws-button ws-button-secondary"
        onClick={() => setRetry((value) => value + 1)}>Retry equipment search</button>}
      {(page > 0 || current?.hasNext) && (
        <nav aria-label="Target equipment results" className="flex flex-wrap gap-2">
          <button type="button" className="ws-button ws-button-secondary" disabled={page === 0}
            onClick={() => setPage(page - 1)}>Previous</button>
          <button type="button" className="ws-button ws-button-secondary" disabled={!current?.hasNext}
            onClick={() => setPage(page + 1)}>Next</button>
        </nav>
      )}
    </div>
  )
}
