import { useEffect, useState } from 'react'
import { ArrowSquareOut, CaretDown, CaretUp, Globe } from '@phosphor-icons/react'
import { useT } from '../../renderer/i18n'
import { getDocumentType } from '../../renderer/lib/fs/fileRouting'
import { documentIconFor } from '../../renderer/panels/panelIcons'
import { activityPath } from '../../shared/activityPath'
import type { ReadRecord, ReadSource } from '../../shared/provenance'
import { openActivityFile, useActivityContext } from './activityNavigation'
import { FOCUS_RING } from './header/focusRing'

type Source = Extract<ReadSource, { kind: 'web' | 'file' }>

const empty: ReadRecord[] = []

// The runtime appends asynchronously, after the tool has returned. Read once
// on open / turn end and refresh after the recorder's session-tail retries.
export function useChatReads(root: string, chat: string | undefined, running: boolean, hasReads: boolean) {
  const [loaded, setLoaded] = useState<{ root: string; chat: string; records: ReadRecord[] }>()
  useEffect(() => {
    if (!chat || !root || !hasReads || !window.electronAPI?.projectChatReads) return
    let active = true
    const read = async () => {
      try {
        const records = await window.electronAPI.projectChatReads(root, chat)
        if (active) setLoaded({ root, chat, records })
      } catch { /* Reads need not be supported on an older server. */ }
    }
    void read()
    const timer = !running ? setTimeout(() => { void read() }, 2500) : undefined
    return () => { active = false; clearTimeout(timer) }
  }, [root, chat, running, hasReads])
  return loaded?.root === root && loaded.chat === chat ? loaded.records : empty
}

function SourceRow({ source }: { source: Source }) {
  const t = useT()
  const context = useActivityContext()
  const [failed, setFailed] = useState(false)
  const file = source.kind === 'file' ? activityPath(source.path, context?.rootPath) : undefined
  const Icon = source.kind === 'web' ? Globe : documentIconFor(getDocumentType(source.path) ?? undefined)
  const title = source.kind === 'web' ? source.title || source.url : file?.filename
  const site = source.kind === 'web' ? new URL(source.url).host : file?.folder || t('agent:answer.workspace')
  const open = async () => {
    try {
      if (source.kind === 'web') await window.electronAPI.openExternalUrl(source.url)
      else if (context) await openActivityFile(context, file!.fullPath)
      setFailed(false)
    } catch { setFailed(true) }
  }
  return <button type="button" data-source-row onClick={() => void open()}
    className={`flex w-full items-center gap-3 px-3 py-[10px] text-muted text-left rounded-lg hover:bg-[var(--surface-hover)] ${FOCUS_RING}`}>
    <Icon size={16} />
    <span className="min-w-0 flex-1">
      <span className="block truncate text-primary text-[14px]">{title}</span>
      <span className="block truncate text-[12.5px]">{failed ? t('agent:answer.unavailable') : site}</span>
    </span>
    <ArrowSquareOut size={14} />
  </button>
}

export function SourcesFold({ records }: { records: ReadRecord[] }) {
  const [open, setOpen] = useState(false)
  const t = useT()
  const sources = new Map<string, Source>()
  for (const { source } of records) {
    if (source.kind === 'web' && /^https?:\/\//i.test(source.url) && URL.canParse(source.url)) sources.set(source.url, source)
    if (source.kind === 'file' && source.path) sources.set(source.path, source)
  }
  if (!sources.size) return null
  const Caret = open ? CaretUp : CaretDown
  return <div data-testid="answer-sources" className="flex flex-col items-start gap-2 mb-9">
    <button type="button" data-sources data-testid="answer-sources-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
      className={`inline-flex gap-[10px] items-center px-3 py-[5px] rounded-full text-[13.5px] text-muted border border-subtle bg-surface-1 ${FOCUS_RING}`}>
      {t('agent:answer.sources', { amount: sources.size })}<Caret size={13} aria-hidden />
    </button>
    {open && <div className="w-full rounded-xl border border-subtle bg-surface-1 p-1">
      {[...sources].map(([key, source]) => <SourceRow key={key} source={source} />)}
    </div>}
  </div>
}
