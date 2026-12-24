import { CircleNotch, Globe } from '@phosphor-icons/react'

// -----------------------------------------------------------------------------
// Webview error/crash overlay
// -----------------------------------------------------------------------------

/** Full-bleed overlay shown when the webview fails to load or its process crashes. */
export function WebviewErrorOverlay({
  pending = false,
  title,
  description,
  buttonLabel,
  onRetry,
}: {
  pending?: boolean
  title: string
  description: React.ReactNode
  buttonLabel: string
  onRetry: () => void
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center bg-surface-4 text-secondary p-4 text-center z-10">
      {pending ? <CircleNotch size={22} className="mb-2 text-muted animate-spin" /> : <Globe size={32} className="mb-2 text-muted" />}
      <p role={pending ? 'status' : undefined} className="text-sm font-medium mb-1">{title}</p>
      {description && <p className="text-xs text-muted">{description}</p>}
      <button
        onClick={onRetry}
        className="mt-3 px-3 py-1 text-xs rounded bg-surface-6 hover:bg-hover text-primary"
      >
        {buttonLabel}
      </button>
    </div>
  )
}
