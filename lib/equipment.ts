export const UNNAMED_EQUIPMENT = 'Unnamed Equipment'

export type EquipmentIdentity = { name: string | null; asset_tag: string | null }
export type EquipmentOption = EquipmentIdentity & { id: string }

export function equipmentTextPattern(value: string) {
  return value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
}

export function postgrestLiteralPattern(value: string) {
  return '"' + equipmentTextPattern(value).replace(/["\\]/g, '\\$&') + '"'
}

export function equipmentLabel(equipment: EquipmentIdentity) {
  return [equipment.asset_tag, equipment.name || UNNAMED_EQUIPMENT].filter(Boolean).join(' — ')
}
