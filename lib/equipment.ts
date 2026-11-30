export const UNNAMED_EQUIPMENT = 'Unnamed Equipment'

export type EquipmentIdentity = { name: string | null; asset_tag: string | null }

export function equipmentLabel(equipment: EquipmentIdentity) {
  return [equipment.asset_tag, equipment.name || UNNAMED_EQUIPMENT].filter(Boolean).join(' — ')
}
