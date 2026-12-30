// What an extension panel shows while its page is on its way (Remote Window Loading). A joined
// server's page lists its steps and its files as they arrive; one of this computer is only named.
import { useEffect, useState } from 'react'
import { Check, Circle, CircleNotch, X } from '@phosphor-icons/react'
import { PANEL_READY_TIMEOUT_MS } from '../../shared/extensionData'
import type { ExtensionLoadFile, ExtensionLoadProgress } from '../../shared/extensionLoadProgress'
import type { AppKey } from '../../shared/i18n'
import { btn } from '../ui/Modal'
import { useT } from '../i18n'
import { stateBody, stateLine, stateTitle } from './ExtensionStates'

/** A page that is up sooner shows no status: it would only flash. */
export const STATUS_AFTER_MS = 1_000
/** Past this it says that it takes long, and offers Reload. */
export const SLOW_AFTER_MS = PANEL_READY_TIMEOUT_MS
const TICK_MS = 500
const FILES_SHOWN = 4
/** In a window too small for it, the status scrolls from its first line. */
const SCROLLS_FROM_TOP = { justifyContent: 'safe center' }

/** How long it has been loading since `since`, and what `ask` says has arrived, while `active`. */
export function useLoadStatus(active: boolean, since: number, ask?: () => Promise<ExtensionLoadProgress | null>) {
  const [elapsed, setElapsed] = useState(0)
  const [progress, setProgress] = useState<ExtensionLoadProgress | null>(null)
  useEffect(() => {
    setProgress(null)
    setElapsed(active ? Date.now() - since : 0)
    if (!active) return
    let live = true
    const tick = (): void => {
      setElapsed(Date.now() - since)
      ask?.().then(next => { if (live) setProgress(next) }).catch(() => { /* the next tick asks again */ })
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    return () => { live = false; clearInterval(timer) }
  }, [active, since, ask])
  return { elapsed, progress }
}

/** Every file known is here. */
export const filesHere = (progress: ExtensionLoadProgress): boolean => progress.total > 0 && progress.done === progress.total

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

export function LoadingState({ name, server, step, elapsed, progress, reloading = false, onReload }: {
  name: string
  /** The joined server it comes from; none for a page of this computer. */
  server?: string
  step: 'reach' | 'open' | 'files'
  elapsed: number
  progress?: ExtensionLoadProgress | null
  reloading?: boolean
  onReload: () => void
}) {
  const t = useT()
  const size = useSize()
  if (elapsed < STATUS_AFTER_MS) return null
  const current: Step = step === 'files' && progress && filesHere(progress) ? 'data' : step
  const at = STEPS.findIndex(([id]) => id === current)
  const quiet = current === 'files' && !!progress && progress.quietMs >= SLOW_AFTER_MS
  const { shown, more } = shownFiles(current === 'files' ? progress?.files ?? [] : [])
  const slow = !!server && elapsed >= SLOW_AFTER_MS
  return <div data-testid="extension-loading" className={`${stateBody} gap-[14px]`} style={SCROLLS_FROM_TOP}>
    <CircleNotch size={24} aria-hidden className="shrink-0 text-muted motion-safe:animate-spin" />
    <p role="status" className={stateTitle}>{server ? t('extensions:states.loading.from', { name, server }) : t('extensions:states.loading.title', { name })}</p>
    {slow && <p className={stateLine}>{quiet ? t('extensions:states.loading.quiet', { seconds: Math.floor(progress.quietMs / 1_000) }) : t('extensions:states.loading.slow')}</p>}
    {slow && <button type="button" className={btn.secondary} disabled={reloading} onClick={onReload}>{t('extensions:states.broken.reload')}</button>}
    {server && <ol className="w-[min(360px,100%)] text-left text-[12.5px] text-secondary">
      {STEPS.map(([id, label], index) => {
        const state = stepState(index, at)
        return <li key={id} className="py-[3px]">
          <div data-load-step={id} data-state={state} aria-current={state === 'active' ? 'step' : undefined} className="flex items-center gap-2">
            <StepIcon state={state} />
            <span className={state === 'waiting' ? 'text-[var(--text-muted)]' : 'text-primary'}>{t(label, { server })}</span>
            {id === 'files' && !!progress?.total && <span className="ml-auto tabular-nums">
              {[t('extensions:states.loading.count', { done: progress.done, total: progress.total }), size(progress.bytes),
                ...(current === 'files' && progress.bytesPerSecond ? [t('extensions:states.loading.perSecond', { size: size(progress.bytesPerSecond) })] : [])].join(' · ')}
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
    </ol>}
  </div>
}
