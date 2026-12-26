import { buildCanvasIndex } from './canvasActivity'
import { agentReads } from './searchActivity'
import { useMemo, useState } from 'react'
import { useT } from '../../renderer/i18n'
import { PANEL_ICONS } from '../../renderer/panels/panelIcons'
import type { ReadRecord } from '../../shared/provenance'
import type { CodingMessage } from './codingStore'
import { goToCanvasTarget, openActivityFile, resolveActivityTargets, useActivityContext } from './activityNavigation'
import { ArtifactLinkCard } from './ArtifactLinkCard'
import { ExtensionItemLinkCard } from './ExtensionItemLinkCard'
import { ExtensionInstallCard } from './ExtensionInstallCard'
import { MadeCard } from './MadeCard'
import { SourcesFold, useChatReads } from './SourcesFold'
import { dropPaths, madeItems } from './answerItems'

export function useAnswerData(messages: CodingMessage[], rootPath: string, jumpChatId: string | undefined, running: boolean) {
  const reads = useMemo(() => agentReads(messages), [messages])
  const canvasIndex = useMemo(() => buildCanvasIndex(messages), [messages])
  const hasReads = messages.some(m => m.type === 'tool' && ['read', 'workspace_read', 'workspace_outline', 'pptx_outline',
    'media_transcript', 'browser_read', 'browser_search'].includes(m.name))
  const records = useChatReads(rootPath, jumpChatId, running, hasReads)
  return { reads, canvasIndex, records }
}

type Items = ReturnType<typeof madeItems>

function ResultCard({ item }: { item: Items[number] }) {
  const t = useT()
  const context = useActivityContext()
  const [gone, setGone] = useState(false)
  const { msg } = item
  if (item.kind === 'artifact') return <ArtifactLinkCard msg={msg} />
  if (item.kind === 'extension') return <ExtensionItemLinkCard msg={msg} />
  if (item.kind === 'install') return <ExtensionInstallCard msg={msg} made />
  const { kind } = item
  const Icon = PANEL_ICONS[kind === 'board' ? 'kanban' : kind]
  const open = async () => {
    if (!context) return
    try {
      if (item.kind === 'document') await openActivityFile(context, item.path)
      else {
        const target = resolveActivityTargets(msg, context.workspaceId).targets[0]
        const id = item.id ?? target?.id
        if (!id) { setGone(true); return }
        await goToCanvasTarget(context, { kind: item.kind, id })
      }
    } catch { setGone(true) }
  }
  return <MadeCard kind={kind} name={item.name} missing={gone} icon={<Icon size={18} />}
    sub={msg.name.endsWith('_create') ? t('agent:answer.created') : t('agent:answer.updated')} open={() => void open()} />
}

export function AnswerLinks({ messages, records, items = madeItems(messages) }: {
  messages: CodingMessage[]; records: ReadRecord[]; items?: Items
}) {
  if (!items.length && !records.length) return null
  return <div data-answer-links data-testid="answer-links" className="flex flex-col gap-4" style={{ marginTop: items.length ? 24 : 16 }}>
    {items.length > 0 && <div className="flex flex-col gap-2">
      {items.map(item => <ResultCard key={item.msg.id} item={item} />)}
    </div>}
    <SourcesFold records={records} />
  </div>
}

// Insert footers by transcript position, even if the next message is hidden.
 // A pending question comes after the answer.
export function answerLinks(messages: CodingMessage[], records: ReadRecord[], root: string, index: Parameters<typeof madeItems>[2]) {
  const footers: { before:number; node:React.ReactNode }[] = []
  const cleaned = new Map<string, string>()
  const byCall = new Map(records.map(record => [record.activity.toolCallId, record]))
  let start = 0
  for (let end = 0; end <= messages.length; end++) {
    if (end < messages.length && messages[end].type !== 'user') continue
    const turn = messages.slice(start, end)
    start = end
    const items = madeItems(turn, root, index)
    const sources: ReadRecord[] = []
    for (const msg of turn) {
      if (msg.type === 'assistant' && items.length) cleaned.set(msg.id, dropPaths(msg.text, items, root))
      if (msg.type !== 'tool') continue
      const record = byCall.get(msg.toolCallId)
      if (record && (!msg.entryId || msg.entryId === record.activity.entryId)) sources.push(record)
    }
    if (!items.length && !sources.length) continue
    const question = turn.findLast(m => m.type === 'tool' && m.name === 'ask_user' && (m.status === 'pending' || m.status === 'running'))
    const before = question ? messages.indexOf(question, end-turn.length) : end
    const node = <AnswerLinks key={'links-' + turn[0].id} messages={turn} items={items} records={sources} />
    footers.push({before,node})
  }
  return { footers, cleaned }
}
