'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { PHOTO_CATEGORIES, PHOTO_LIMIT, PHOTO_LONG_EDGE, PHOTO_ORIGINAL_BYTES, PHOTO_UPLOAD_BYTES, supportedPhotoSignature, type PhotoCategory, type WorkOrderPhoto } from '@/lib/work-order-photos'

type Draft = { id: string; file: File; preview: string; category: PhotoCategory; description: string; error?: string }
type Gallery = { photos: WorkOrderPhoto[]; permission: 'manage' | 'own' | 'locked' | 'denied' | 'paused'; viewer: string }
const categories = Object.entries(PHOTO_CATEGORIES)
const ACCEPT = 'image/jpeg,image/png,image/webp,.heic,.heif'

async function photoFileError(file: File) {
  if (file.size > PHOTO_ORIGINAL_BYTES) return 'Choose a photo of 15 MB or less.'
  if (/\.(heic|heif)$/i.test(file.name) || /^image\/(heic|heif)/i.test(file.type)) {
    return 'Convert HEIC or HEIF photos to JPEG before uploading.'
  }
  if (!supportedPhotoSignature(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
    return 'Choose a JPEG, PNG or WebP photo.'
  }
  return null
}

async function preparePhoto(file: File) {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const canvas = document.createElement('canvas')
  try {
    if (image.width * image.height > 20_000_000) throw new Error('Choose a photo with 20 megapixels or fewer.')
    const scale = Math.min(1, PHOTO_LONG_EDGE / Math.max(image.width, image.height))
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Photo preparation is unavailable in this browser.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.90, 0.82, 0.73, 0.62]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality))
      if (blob && blob.size <= PHOTO_UPLOAD_BYTES) return blob
    }
    throw new Error('The photo could not fit the upload limit.')
  } finally {
    image.close()
    canvas.width = canvas.height = 0
  }
}

function uploadPhoto(url: string, draft: Draft, blob: Blob, progress: (value: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.timeout = 120_000
    xhr.setRequestHeader('X-Photo-Category', draft.category)
    xhr.setRequestHeader('X-Photo-Description', encodeURIComponent(draft.description.trim()))
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)) }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve()
      try { reject(new Error(JSON.parse(xhr.responseText).error || 'Upload failed.')) }
      catch { reject(new Error('Upload failed. Retry this photo.')) }
    }
    xhr.onerror = xhr.ontimeout = () => reject(new Error('The upload could not be confirmed. Retry this photo.'))
    xhr.send(blob)
  })
}

function Fields({ category, description, onChange }: {
  category: PhotoCategory
  description: string
  onChange: (category: PhotoCategory, description: string) => void
}) {
  return <>
    <label className="block text-sm">Category
      <select className="block w-full rounded border border-slate-300 p-2" value={category}
        onChange={(event) => onChange(event.target.value as PhotoCategory, description)}>
        {categories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <label className="block text-sm">Description (optional)
      <textarea className="block w-full rounded border border-slate-300 p-2" rows={2} maxLength={500} value={description}
        onChange={(event) => onChange(category, event.target.value)} />
    </label>
  </>
}

function PhotoImage({ url, label, thumbnail = false }: { url: string; label: string; thumbnail?: boolean }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  return <div className={thumbnail ? 'grid aspect-video place-items-center rounded bg-slate-100' : 'grid min-h-24 place-items-center bg-slate-100'}>
    {state === 'failed' ? <span className="px-2 text-sm text-slate-600">Photo unavailable</span> : <>
      {state === 'loading' && !thumbnail && <span className="px-2 text-sm text-slate-600" role="status">Loading photo…</span>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt={label} loading={thumbnail ? 'lazy' : 'eager'}
        className={thumbnail ? 'aspect-video w-full rounded object-contain' : 'max-h-[82dvh] w-full object-contain'}
        onLoad={() => setState('ready')} onError={() => setState('failed')} />
    </>}
  </div>
}

export default function WorkOrderPhotos({ orderId, locked }: { orderId: string; locked: boolean }) {
  const base = '/api/work-orders/' + orderId + '/photos'
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [showUpload, setShowUpload] = useState(false)
  const [progress, setProgress] = useState<{ index: number; total: number; percent: number } | null>(null)
  const [editing, setEditing] = useState<WorkOrderPhoto | null>(null)
  const [viewing, setViewing] = useState(0)
  const [viewerOpen, setViewerOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const uploadLock = useRef(false)
  const selectionLock = useRef(false)
  const editLock = useRef(false)
  const previews = useRef(new Set<string>())
  const camera = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)

  const reload = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(base, { signal, cache: 'no-store' })
      if (response.status === 404) { setHidden(true); return }
      if (!response.ok) throw new Error()
      setGallery(await response.json())
    } catch {
      if (!signal?.aborted) setError('Unable to load work order photos.')
    }
  }, [base])

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => void reload(controller.signal), 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [reload, locked])

  useEffect(() => {
    const current = previews.current
    return () => { for (const preview of current) URL.revokeObjectURL(preview) }
  }, [])

  async function addFiles(files: File[]) {
    if (uploadLock.current || selectionLock.current || !files.length || !gallery) return
    selectionLock.current = true
    const available = Math.max(0, PHOTO_LIMIT - gallery.photos.length - drafts.length)
    const chosen = files.slice(0, available)
    let message = chosen.length < files.length ? 'This work order can hold up to 20 photos.' : ''
    const added: Draft[] = []
    try {
      for (const file of chosen) {
        const invalid = await photoFileError(file).catch(() => 'One selected file could not be read.')
        if (invalid) { message ||= invalid; continue }
        const preview = URL.createObjectURL(file)
        previews.current.add(preview)
        added.push({ id: crypto.randomUUID(), file, preview, category: 'other', description: '' })
      }
      setError(message)
      setDrafts((old) => [...old, ...added])
    } finally {
      selectionLock.current = false
    }
  }

  function discard(item: Draft) {
    URL.revokeObjectURL(item.preview)
    previews.current.delete(item.preview)
    setDrafts((old) => old.filter(({ id }) => id !== item.id))
  }

  async function upload() {
    if (uploadLock.current || selectionLock.current || !drafts.length) return
    uploadLock.current = true
    setError('')
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    const warnLink = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.('a[href]') &&
        !window.confirm('Photos are still uploading. Leave this work order?')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('click', warnLink, true)
    try {
      for (const [index, item] of drafts.entries()) {
        setProgress({ index: index + 1, total: drafts.length, percent: 0 })
        try {
          const content = await preparePhoto(item.file)
          await uploadPhoto(base + '?photo=' + item.id, item, content,
            (percent) => setProgress({ index: index + 1, total: drafts.length, percent }))
          discard(item)
        } catch (cause) {
          const error = cause instanceof Error ? cause.message : 'Upload failed. Retry this photo.'
          setDrafts((old) => old.map((draft) => draft.id === item.id ? { ...draft, error } : draft))
        }
      }
      await reload()
    } finally {
      uploadLock.current = false
      setProgress(null)
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('click', warnLink, true)
    }
  }

  async function change(photo: WorkOrderPhoto, method: 'PATCH' | 'DELETE') {
    if (editLock.current) return
    if (method === 'DELETE' && !window.confirm('Remove this photo from the work order?')) return
    editLock.current = true
    setError('')
    try {
      const response = await fetch(base + '?photo=' + photo.id, {
        method, headers: { 'Content-Type': 'application/json' },
        body: method === 'PATCH' ? JSON.stringify({ category: photo.category, description: photo.description }) : undefined,
      })
      if (!response.ok) throw new Error((await response.json()).error)
      setEditing(null)
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to change the photo.')
    } finally { editLock.current = false }
  }

  if (hidden) return null
  const photos = gallery?.photos ?? []
  const canWrite = !locked && (gallery?.permission === 'manage' || gallery?.permission === 'own')
  const current = photos[viewing]
  const imageUrl = (id: string) => base + '?photo=' + id
  return <section className="surface surface-pad space-y-4" aria-labelledby="work-order-photos-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="work-order-photos-title" className="font-semibold">Work Order Photos{gallery ? ' (' + photos.length + ')' : ''}</h2>
      {canWrite && photos.length < PHOTO_LIMIT && <button type="button" className="ws-button ws-button-secondary"
        aria-expanded={showUpload} onClick={() => setShowUpload(!showUpload)}>Add Photos</button>}
    </div>
    {error && <div role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => { setError(''); void reload() }}>Refresh</button></div>}
    {!gallery && !error && <p role="status">Loading work order photos…</p>}
    {gallery && photos.length === 0 && <p className="text-sm text-slate-600">No photos have been added to this work order.</p>}
    {canWrite && showUpload && <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <input ref={camera} type="file" className="hidden" accept={ACCEPT} capture="environment"
        onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
      <input ref={picker} type="file" className="hidden" accept={ACCEPT} multiple
        onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = '' }} />
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!progress} className="ws-button ws-button-secondary" onClick={() => camera.current?.click()}>Take Photo</button>
        <button type="button" disabled={!!progress} className="ws-button ws-button-secondary" onClick={() => picker.current?.click()}>Choose Photos</button>
      </div>
      <p className="text-xs text-slate-600">JPEG, PNG or WebP. Up to 15 MB per original. Convert HEIC photos to JPEG first.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {drafts.map((draft) => <fieldset className="min-w-0 space-y-2 rounded border border-slate-200 p-2" key={draft.id} disabled={!!progress}>
          {/* Local file previews and private photo URLs bypass the public image optimizer. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={draft.preview} alt="Selected photo preview" className="h-28 w-full rounded object-contain" />
          <Fields category={draft.category} description={draft.description} onChange={(category, description) => {
            setDrafts((items) => items.map((item) => item.id === draft.id ? { ...item, category, description } : item))
          }} />
          {draft.error && <p role="alert" className="text-sm text-red-700">{draft.error}</p>}
          <button type="button" className="ws-button ws-button-secondary" onClick={() => discard(draft)}>Remove from upload</button>
        </fieldset>)}
      </div>
      {progress && <p role="status">Photo {progress.index} of {progress.total} · {progress.percent === 100 ? 'Saving' : progress.percent + '%'}</p>}
      {drafts.length > 0 && <button type="button" className="ws-button ws-button-primary" disabled={!!progress}
        onClick={() => void upload()}>{drafts.some((draft) => draft.error) ? 'Retry remaining photos' : 'Upload Photos'}</button>}
    </div>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {photos.map((photo, index) => <article key={photo.id} className="min-w-0 space-y-2 rounded-lg border border-slate-200 p-3">
        <button type="button" className="block w-full" aria-label={'Open photo · ' + PHOTO_CATEGORIES[photo.category]}
          onClick={() => { setViewing(index); setViewerOpen(true); dialog.current?.showModal() }}>
          <PhotoImage url={imageUrl(photo.id) + '&thumbnail=1'} label="" thumbnail />
        </button>
        <p className="text-sm font-medium">{PHOTO_CATEGORIES[photo.category]}</p>
        {photo.description && <p className="break-words text-sm">{photo.description}</p>}
        <p className="text-xs text-slate-600">{photo.uploader_name} · <time dateTime={photo.created_at}>{new Date(photo.created_at).toLocaleString()}</time></p>
        {canWrite && (gallery?.permission === 'manage' || photo.uploaded_by === gallery?.viewer) && (
          editing?.id === photo.id ? <div className="space-y-2">
            <Fields category={editing.category} description={editing.description}
              onChange={(category, description) => setEditing({ ...editing, category, description })} />
            <button type="button" className="ws-button ws-button-primary" onClick={() => void change(editing, 'PATCH')}>Save details</button>
            <button type="button" className="ws-button ws-button-secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div> : <div className="flex flex-wrap gap-2">
            <button type="button" className="ws-button ws-button-secondary" onClick={() => setEditing(photo)}>Edit details</button>
            <button type="button" className="ws-button ws-button-secondary" onClick={() => void change(photo, 'DELETE')}>Remove photo</button>
          </div>
        )}
      </article>)}
    </div>
    <dialog ref={dialog} aria-label="Work order photo viewer" className="m-auto w-[96vw] max-w-none rounded-lg p-3 backdrop:bg-black/85"
      onClose={() => setViewerOpen(false)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') setViewing(Math.max(0, viewing - 1))
        if (event.key === 'ArrowRight') setViewing(Math.min(photos.length - 1, viewing + 1))
      }}>
      {current && <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="ws-button ws-button-secondary" onClick={() => dialog.current?.close()}>Close</button>
          <button type="button" className="ws-button ws-button-secondary" disabled={viewing === 0} onClick={() => setViewing(viewing - 1)}>Previous</button>
          <button type="button" className="ws-button ws-button-secondary" disabled={viewing >= photos.length - 1} onClick={() => setViewing(viewing + 1)}>Next</button>
          <a className="ws-button ws-button-secondary" href={imageUrl(current.id)} download="work-order-photo.webp">Download</a>
        </div>
        {viewerOpen && <PhotoImage key={current.id} url={imageUrl(current.id)} label={current.description || PHOTO_CATEGORIES[current.category]} />}
      </div>}
    </dialog>
  </section>
}
