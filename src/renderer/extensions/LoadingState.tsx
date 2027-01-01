// What an extension panel shows while its page is on its way: how far it is. A joined server's page
// also has details to open, its steps and its files as they arrive.
import { useRef } from 'react'
import { Check, Circle, CircleNotch, X } from '@phosphor-icons/react'
import type { ExtensionLoadFile, ExtensionLoadProgress } from '../../shared/extensionLoadProgress'
import type { AppKey } from '../../shared/i18n'
import { useT } from '../i18n'
import { LoadingStatus } from '../shared/WindowStatus'
import { SLOW_AFTER_MS, STATUS_AFTER_MS } from '../shared/useLoadStatus'

const FILES_SHOWN = 4

/** Every file known is here. */
const filesHere = (progress: ExtensionLoadProgress): boolean => progress.total > 0 && progress.done === progress.total

type StepState = 'waiting' | 'active' | 'done' | 'failed'
type Step = 'reach' | 'open' | 'files' | 'data'
const STEPS: Array<[Step, AppKey]> = [
  ['reach', 'extensions:states.loading.steps.reach'], ['open', 'extensions:states.loading.steps.open'],
  ['files', 'extensions:states.loading.steps.files'], ['data', 'extensions:states.loading.steps.data'],
]

const stepState = (index: number, at: number): StepState => index < at ? 'done' : index === at ? 'active' : 'waiting'

function StepIcon({ state }: { state: StepState }) {
  if (state === 'active') return <CircleNotch size={12} aria-hidden className="shrink-0 motion-safe:animate-spin" />
  const Icon = state === 'done' ? Check : state === 'failed' ? X : Circle
  return <Icon size={12} aria-hidden className={`shrink-0 ${state === 'waiting' ? 'opacity-50' : ''}`} />
}

function useSize() {
  const t = useT()
  return (bytes: number) => bytes >= 1_000_000 ? t('extensions:states.loading.mb', { size: (bytes / 1_000_000).toFixed(1) })
    : t('extensions:states.loading.kb', { size: Math.ceil(bytes / 1_000) })
}

/** The files around the one now arriving, so the list moves on as they come. */
function shownFiles(files: ExtensionLoadFile[]): { shown: ExtensionLoadFile[]; more: number } {
  const next = files.findIndex(file => file.state !== 'done')
  const from = Math.max(0, Math.min(next < 0 ? files.length : next - 2, files.length - FILES_SHOWN))
  const shown = files.slice(from, from + FILES_SHOWN)
  return { shown, more: files.length - from - shown.length }
}

/** How far the bar is: it holds still while the total grows, and starts anew with each load of the page. */
function useShare(progress: ExtensionLoadProgress | null | undefined): number {
  const held = useRef({ load: 0, share: 0 })
  if (!progress?.total) return 0
  if (held.current.load !== progress.startedAt) held.current = { load: progress.startedAt, share: 0 }
  held.current.share = Math.max(held.current.share, progress.done / progress.total)
  return held.current.share
}

/** Whether the user opened the details. The frame keeps it: the status is drawn anew from step to step. */
export interface LoadingDetails { open: boolean; onToggle: () => void }

export function LoadingState({ name, server, step, elapsed, progress, again = false, details, reloading = false, onReload }: {
  name: string
  /** The joined server it comes from; none for a page of this computer. */
  server?: string
  step: 'reach' | 'open' | 'files'
  elapsed: number
  progress?: ExtensionLoadProgress | null
  /** It failed, and is loaded again by itself. */
  again?: boolean
  details: LoadingDetails
  reloading?: boolean
  onReload: () => void
}) {
  const t = useT()
  const size = useSize()
  const share = useShare(progress)
  if (elapsed < STATUS_AFTER_MS && !again) return null
  const current: Step = step === 'files' && progress && filesHere(progress) ? 'data' : step
  const at = STEPS.findIndex(([id]) => id === current)
  const quiet = current === 'files' && !!progress && progress.quietMs >= SLOW_AFTER_MS
  const { shown, more } = shownFiles(current === 'files' ? progress?.files ?? [] : [])
  const slow = elapsed >= SLOW_AFTER_MS
  const line = slow ? (quiet ? t('extensions:states.loading.quiet', { seconds: Math.floor(progress.quietMs / 1_000) }) : t('extensions:states.loading.slow'))
    : again ? t('extensions:states.loading.again') : undefined
  return <LoadingStatus data-testid="extension-loading" name={name} line={line} reloading={reloading}
    title={server ? t('extensions:states.loading.from', { name, server }) : t('extensions:states.loading.title', { name })}
    count={progress?.total ? { done: progress.done, total: progress.total, share } : undefined}
    onReload={slow ? onReload : undefined}
    details={server ? { ...details, content: <ol className="text-[12.5px] text-secondary">
      {STEPS.map(([id, label], index) => {
        const state = stepState(index, at)
        return <li key={id} className="py-[2px]">
          <div data-testid={`load-step-${state}`} data-load-step={id} data-state={state} aria-current={state === 'active' ? 'step' : undefined} className="flex items-center gap-2">
            <StepIcon state={state} />
            <span className={state === 'waiting' ? 'text-[var(--text-muted)]' : 'text-primary'}>{t(label, { server })}</span>
            {id === 'files' && !!progress?.total && <span className="ml-auto tabular-nums">
              {[size(progress.bytes), ...(current === 'files' && progress.bytesPerSecond ? [t('extensions:states.loading.perSecond', { size: size(progress.bytesPerSecond) })] : [])].join(' · ')}
            </span>}
          </div>
          {id === 'files' && shown.length > 0 && <ul className="mt-1 pl-5 text-[11.5px]">
            {shown.map((file, index) => <li key={index} data-load-file={file.name} data-state={file.state} className="flex items-center gap-2 py-[1px]">
              <StepIcon state={file.state === 'loading' ? 'active' : file.state} />
              <span className="min-w-0 truncate">{file.name}</span>
              {file.bytes > 0 && <span className="ml-auto shrink-0 tabular-nums">{size(file.bytes)}</span>}
            </li>)}
            {more > 0 && <li className="pl-5 text-[var(--text-muted)]">{t('extensions:states.loading.more', { count: more })}</li>}
          </ul>}
        </li>
      })}
    </ol> } : undefined} />
}
