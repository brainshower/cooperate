// Video Support — one image thumbnail in the chat (Build Spec C-14, C-15):
// agent frames under their activity row and images under a sent message.
// Frames are content, so they show as pictures and open full size; a file
// that is gone or data that won't decode is simply not shown (REQ-025 AC3,
// REQ-028 AC4).
import { useEffect, useState } from 'react'

export interface FrameThumbnailProps {
  /** Where the picture comes from: a workspace file, or inline data. */
  source: { path: string; workspaceId: string } | { dataUrl: string }
  /** Content width in px (104 agent, 132 user); the border adds 2. */
  width: number
  /** The aspect box for frames (16:9); omit to keep the image's own aspect. */
  aspect?: string
  /** The time badge (frames only). */
  timeLabel?: string
  /** Opens the picture; without it the thumbnail is not clickable. */
  onOpen?: () => void
  label: string
}

/** The picture as a URL, or null when the file is missing or unreadable. */
export function usePictureUrl(source: FrameThumbnailProps['source']): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>('dataUrl' in source ? source.dataUrl : undefined)
  const path = 'path' in source ? source.path : null
  const workspaceId = 'path' in source ? source.workspaceId : null
  useEffect(() => {
    if (!path || !workspaceId) return
    let live = true
    let objectUrl: string | null = null
    window.electronAPI.fsReadBinary(path, workspaceId)
      .then((bytes) => {
        if (!live) return
        if (!bytes || bytes.byteLength === 0) { setUrl(null); return }
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
        setUrl(objectUrl)
      })
      .catch(() => { if (live) setUrl(null) })
    return () => {
      live = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, workspaceId])
  return url
}

export function FrameThumbnail({ source, width, aspect, timeLabel, onOpen, label }: FrameThumbnailProps) {
  const url = usePictureUrl(source)
  const [broken, setBroken] = useState(false)
  if (url === null || broken) return null
  const box = (
    <>
      {url && <img src={url} alt="" draggable={false} onError={() => setBroken(true)} className="block h-full w-full object-cover" />}
      {timeLabel && (
        <span
          data-frame-time
          className="absolute rounded-[4px] text-[10px] font-semibold leading-none tabular-nums text-white"
          style={{ right: 4, bottom: 4, padding: '3px 5px', background: 'rgba(0,0,0,.66)' }}
        >
          {timeLabel}
        </span>
      )}
    </>
  )
  // The picture is `width` wide inside a 1px border; the aspect applies to the picture,
  // not the border box (Build Spec C-15: 104 × 58.5 inside, 106 × 60.5 outside).
  const ratio = aspect ? aspect.split('/').map(Number) : null
  const height = ratio && ratio[0] > 0 && ratio[1] > 0 ? (width * ratio[1]) / ratio[0] + 2 : undefined
  const style = { width: width + 2, ...(height ? { height } : {}), background: '#000' }
  const shape = 'relative block shrink-0 overflow-hidden rounded-[8px] border border-[var(--border-strong)]'
  if (!onOpen) return <span data-frame-thumbnail className={shape} style={style} aria-label={label} role="img">{box}</span>
  return (
    <button
      type="button"
      data-frame-thumbnail
      aria-label={label}
      onClick={onOpen}
      className={`${shape} cursor-zoom-in p-0 outline-none hover:border-[rgb(var(--agent-rgb))] hover:shadow-[0_0_0_2px_rgb(var(--agent-rgb)/0.25)] focus-visible:border-[rgb(var(--agent-rgb))] focus-visible:shadow-[0_0_0_2px_rgb(var(--agent-rgb)/0.25)]`}
      style={style}
    >
      {box}
    </button>
  )
}
