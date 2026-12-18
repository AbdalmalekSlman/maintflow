import sharp from 'sharp'
import { PHOTO_LONG_EDGE, PHOTO_UPLOAD_BYTES, supportedPhotoSignature } from './work-order-photos'

export async function optimizeWorkOrderPhoto(input: Buffer) {
  if (!supportedPhotoSignature(input)) {
    throw new Error('Unsupported photo signature.')
  }
  const image = sharp(input, { limitInputPixels: 20_000_000, failOn: 'warning' })
  const metadata = await image.metadata()
  if (!['jpeg', 'png', 'webp'].includes(metadata.format) || (metadata.pages ?? 1) > 1) {
    throw new Error('Choose a still JPEG, PNG or WebP photo.')
  }
  for (const quality of [84, 73, 62]) {
    const result = await image.clone().autoOrient()
      .resize({ width: PHOTO_LONG_EDGE, height: PHOTO_LONG_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality }).toBuffer({ resolveWithObject: true })
    if (result.data.length <= PHOTO_UPLOAD_BYTES) return result
  }
  throw new Error('The photo could not fit the attachment size limit.')
}
