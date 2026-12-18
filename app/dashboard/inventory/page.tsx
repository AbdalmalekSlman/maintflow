'use client'
import { PageHeading } from '../_components/PageHeading'
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { Permissions, permissionRole, type PlantRole } from '@/lib/permissions'
import { addInventoryItem } from '@/app/actions/inventory'
interface InventoryItem {
  id: string
  part_name: string
  part_number: string
  stock_quantity: number
  min_threshold: number
}

export default function InventoryPage() {
  const [items, setItems] = useState<InventoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [partName, setPartName] = useState('')
  const [partNumber, setPartNumber] = useState('')
  const [stockQuantity, setStockQuantity] = useState('10')
  const [minThreshold, setMinThreshold] = useState('5')
  const [submitting, setSubmitting] = useState(false)
  
  
  const [userRole, setUserRole] = useState<PlantRole | null>(null)
  const isReadOnly = userRole !== null && ['manager', 'technician', 'shift_technician'].includes(permissionRole(userRole))
  const fetchInventory = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
     if (!user) {
      setUserRole(null)
      setLoading(false)
      return
    }
    const { data, error } = await supabase
      .from('inventory')
      .select('*')
      .order('part_name', { ascending: true })

    if (!error && data) {
      setItems(data as InventoryItem[])
    }
    setLoading(false)

    // 2. Fetch user profile to check their role
    const { data: profile } = await supabase
      .from('users')
      .select('role')
      .eq('id', user.id)
      .single()

    if (profile?.role) {
      setUserRole(profile.role as PlantRole) // <-- Add this line
    }
    }, [])

  useEffect(() => {
  const timer = window.setTimeout(() => {
    void fetchInventory()
  }, 0)

  return () => window.clearTimeout(timer)
}, [fetchInventory])

  const handleAddPart = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitting(true)

    const fields = new FormData()
    fields.set('part_name', partName)
    fields.set('part_number', partNumber)
    fields.set('stock_quantity', stockQuantity)
    fields.set('min_threshold', minThreshold)

    try {
      const result = await addInventoryItem(fields)
      if (!result.success) {
        alert('Error adding part: ' + result.error)
        return
      }
      setPartName('')
      setPartNumber('')
      setStockQuantity('10')
      setMinThreshold('5')
      await fetchInventory()
    } catch {
      alert('Unable to add the spare part. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  
const handleQuickRestock = async (
  id: string,
  _currentQty: number,
  amount: number
) => {
  const { error } = await supabase.rpc('adjust_stock', {
    p_part_id: id,
    p_delta: amount,
  })

  if (error) {
    alert('Unable to update stock: ' + error.message)
    return
  }

  await fetchInventory()
}


  return (
    <div>
      <div className="module-stack">
        <PageHeading title="Spare Parts Inventory" description="Track stock levels, reorder thresholds, and restock quantities." />

        {/* Add Spare Part Form */}
        {userRole && Permissions.canManageInventory(userRole) && (
        <div className="surface surface-pad">
          <h2 className="text-lg font-semibold text-slate-800 mb-4">Add New Spare Part</h2>
          <form onSubmit={handleAddPart} className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="inventory-field-1" className="block text-xs font-medium text-slate-600 mb-1">Part Name</label>
              <input id="inventory-field-1"
                type="text"
                required
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
                placeholder="e.g. Ball Bearing 6204"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label htmlFor="inventory-field-2" className="block text-xs font-medium text-slate-600 mb-1">Part Number (SKU)</label>
              <input id="inventory-field-2"
                type="text"
                required
                value={partNumber}
                onChange={(e) => setPartNumber(e.target.value)}
                placeholder="e.g. BRG-6204-ZZ"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label htmlFor="inventory-field-3" className="block text-xs font-medium text-slate-600 mb-1">Initial Stock Qty</label>
              <input id="inventory-field-3"
                type="number"
                min="0"
                required
                value={stockQuantity}
                onChange={(e) => setStockQuantity(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label htmlFor="inventory-field-4" className="block text-xs font-medium text-slate-600 mb-1">Min Reorder Alert</label>
              <input id="inventory-field-4"
                type="number"
                min="0"
                required
                value={minThreshold}
                onChange={(e) => setMinThreshold(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div className="md:col-span-4 flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="ws-button ws-button-primary"
              >
                {submitting ? 'Saving...' : '+ Add Spare Part'}
              </button>
            </div>
          </form>
        </div>
        )}
        {/* Inventory List Table */}
        <div className="surface overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="font-semibold text-slate-800">Stock Catalog ({items.length})</h2>
          </div>
          {loading ? (
            <div className="ws-empty">Loading inventory...</div>
          ) : items.length === 0 ? (
            <div className="ws-empty">No spare parts logged yet. Add your first part above!</div>
          ) : (
            <div className="table-scroll" role="region" aria-label="Spare parts" tabIndex={0}>
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <th scope="col" className="px-6 py-3 font-medium">Part Name</th>
                    <th scope="col" className="px-6 py-3 font-medium">Part Number</th>
                    <th scope="col" className="px-6 py-3 font-medium">In Stock</th>
                    <th scope="col" className="px-6 py-3 font-medium">Status</th>
                    {!isReadOnly && (<th scope="col" className="px-6 py-3 font-medium text-right">Quick Restock</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-700">
                  {items.map((item) => {
                    const isLow = item.stock_quantity <= item.min_threshold
                    return (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="px-6 py-4 font-medium text-slate-900">{item.part_name}</td>
                        <td className="px-6 py-4 font-mono text-xs text-slate-600">{item.part_number}</td>
                        <td className="px-6 py-4 font-semibold text-slate-900">
                          {item.stock_quantity} <span className="text-xs font-normal text-slate-400">(min {item.min_threshold})</span>
                        </td>
                        <td className="px-6 py-4">
                          {isLow ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                              LOW STOCK
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              HEALTHY
                            </span>
                          )}
                        </td>
                        {!isReadOnly && (
                        <td className="px-6 py-4 text-right space-x-2">
                          <button
                            onClick={() => handleQuickRestock(item.id, item.stock_quantity, 1)}
                            className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-300"
                          >
                            +1
                          </button>
                          <button
                            onClick={() => handleQuickRestock(item.id, item.stock_quantity, 5)}
                            className="px-2.5 py-1 text-xs font-medium bg-blue-50 hover:bg-blue-100 text-blue-700 rounded border border-blue-200"
                          >
                            +5
                          </button>
                        </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
