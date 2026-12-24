// The document panel's shared failure layouts. The media viewer reuses them so
// a file that can't play looks exactly like any other file that failed to load
// (Video Support REQ-005, Build Spec C-7). Theme colours, so both read on
// light themes too (DGAP-006).
import { fileManagerLabel } from '../lib/fileManagerLabel'
import { useT } from '../i18n'

/** A load or render failure with Try again. */
export function DocumentErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useT()
  return (
    <div className="flex-1 flex flex-col items-center justify-center bg-surface-4 gap-2 p-4 text-center">
      <span className="text-status-failed text-sm">{message}</span>
      <button
        onClick={onRetry}
        className="text-xs text-secondary hover:text-primary underline"
      >
        {t('panels:document.tryAgain')}
      </button>
    </div>
  )
}

/** A file that can't be shown, with Show in Finder for a local file. */
export function DocumentFailedState({ message, onRevealInFileManager }: { message: string; onRevealInFileManager?: () => void }) {
  const t = useT()
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-2 p-4 text-center">
      <span className="text-status-failed text-sm max-w-[40ch]">{message}</span>
      {/* Finder is local-only; a remote file has nothing to show there. */}
      {onRevealInFileManager && (
        <button
          onClick={onRevealInFileManager}
          className="text-xs text-secondary hover:text-primary underline"
        >
          {fileManagerLabel(t)}
        </button>
      )}
    </div>
  )
}
