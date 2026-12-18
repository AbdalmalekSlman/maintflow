'use client'

import { useId, useState } from 'react'
import { isPlantRole, roleLabel } from '@/lib/permissions'
import { assignedTechnicianLabel, assignmentLabel, type AssignmentPerson } from '@/lib/workOrderDispatch'

export default function TechnicianPicker({ people, selected, onChange, onFocus, disabled }: {
  people: AssignmentPerson[]
  selected: string[]
  onChange: (ids: string[]) => void
  onFocus?: () => void
  disabled?: boolean
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const matches = people.filter((person) =>
    !selected.includes(person.id) && assignmentLabel(person).toLowerCase().includes(search.trim().toLowerCase())
  )

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-1.5">
      <legend className="text-xs font-medium text-slate-600">Assigned technicians</legend>
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {selected.map((technicianId) => {
            const label = assignedTechnicianLabel(technicianId, people)
            return (
              <li key={technicianId}>
                <button type="button" aria-label={`Remove ${label}`}
                  onClick={() => onChange(selected.filter((value) => value !== technicianId))}
                  className="max-w-full break-words rounded-lg bg-blue-50 px-2 py-1 text-left text-xs text-blue-800">
                  {label} <span aria-hidden="true">×</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs text-slate-600" aria-live="polite">{selected.length} selected</p>
      <label htmlFor={id} className="sr-only">Search technicians by name or employee number</label>
      <input id={id} type="search" placeholder="Name or employee number" value={search}
        onFocus={onFocus} onChange={(event) => setSearch(event.target.value)}
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
      <select aria-label="Add technician" value="" onChange={(event) => {
        const value = event.target.value
        if (value && !selected.includes(value)) onChange([...selected, value])
        setSearch('')
      }} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900">
        <option value="">{matches.length ? 'Select a technician to add' : 'No matching available technicians'}</option>
        {matches.map((person) => (
          <option key={person.id} value={person.id}>
            {assignmentLabel(person)}{isPlantRole(person.role) && ` — ${roleLabel[person.role]}`}
          </option>
        ))}
      </select>
    </fieldset>
  )
}
