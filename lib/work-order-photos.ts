export const PHOTO_CATEGORIES = {
  before: 'Before Maintenance',
  fault: 'Fault / Damage',
  during: 'During Maintenance',
  after: 'After Maintenance',
  testing: 'Calibration / Testing',
  other: 'Other',
} as const

export type PhotoCategory = keyof typeof PHOTO_CATEGORIES
export type WorkOrderPhoto = {
  id: string
  uploaded_by: string | null
  uploader_name: string
  created_at: string
  category: PhotoCategory
  description: string
}

export const PHOTO_LIMIT = 20
export const PHOTO_ORIGINAL_BYTES = 15_000_000
export const PHOTO_UPLOAD_BYTES = 1_000_000
export const PHOTO_LONG_EDGE = 1920

export function supportedPhotoSignature(bytes: Uint8Array) {
  const matches = (offset: number, pattern: number[]) => pattern.every((byte, index) => bytes[offset + index] === byte)
  return matches(0, [255, 216]) || matches(0, [137, 80, 78, 71, 13, 10, 26, 10])
    || (matches(0, [82, 73, 70, 70]) && matches(8, [87, 69, 66, 80]))
}
