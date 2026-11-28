'use client'

import { useId, useState } from 'react'

type Option = { value: string; label: string }

export default function DispatchPicker({ label, options, value, onSelect, addLabel, onAdd }: {
  label: string
  options: Option[]
  value: string
  onSelect: (value: string) => void
  addLabel?: string
  onAdd?: () => void
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = options.filter((option) => option.value === value || option.label.toLowerCase().includes(query))

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-slate-600">{label} (Required)</label>
      <input type="search" aria-label={`Search ${label.toLowerCase()}`} placeholder={`Search ${label.toLowerCase()}`}
        value={search} onChange={(event) => setSearch(event.target.value)}
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
      <select id={id} required value={value ? `option:${value}` : ''} onChange={(event) => {
        if (event.target.value === '__add__') onAdd?.()
        else {
          onSelect(event.target.value.slice(7))
          setSearch('')
        }
      }} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900">
        <option value="">Select {label.toLowerCase()}</option>
        {matches.map((option) => <option key={option.value} value={`option:${option.value}`}>{option.label}</option>)}
        {onAdd && <option value="__add__">{addLabel}</option>}
      </select>
      {query && !matches.length && <p role="status" className="text-xs text-slate-500">No matching options.</p>}
    </div>
  )
}
