import { requiresAttention } from '../../shared/attention'
import { useEffect, useState } from 'react'
import { hasSharedAnswer, interruptConcernedPanel, isTerminalOwnershipRequest } from '../../shared/interruptPresentation'
import { quickChatCanAnswer, useQuickChatAnswerReveal } from '../../agent/renderer/quickChat/quickChatInterrupt'
import { answerSurface, chatFor, presentationPanels, visibleAnswerRect } from './interruptSurface'
import { presentAnswer } from './answerSessions'
import type { Interrupt } from '../../shared/types'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { openChat } from '../lib/agent/openChat'
import { useAppStore } from '../stores/appStore'
import { panelFilePath } from '../../shared/runtimeLocator'
import { useChatsStore } from '../stores/chatsStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { resolvePanelLocation, revealPanel } from '../lib/workspace/panelReveal'
import { useInterruptStore } from './interruptStore'
import { isHandoffArrival } from './isHandoffArrival'
import { useT } from '../i18n'
import { InstallApprovalRow, ItemControlRequestRow, installApprovalRequest, itemControlRequest } from './ExtensionRequestRows'
import { t as translate } from '../../shared/i18n'

function firstQuestion(record: Interrupt): string {
  if (record.reason === 'escalate') return translate('context:interrupts.needsInput.summary.escalate', { name: record.actor.displayName, detail: record.narrative?.split(/\r?\n/)[0] ?? '' })
  if (record.reason === 'join-request' && 'mapName' in record.payload) return translate('context:interrupts.needsInput.summary.joinMap', { name: record.actor.displayName, map: record.payload.mapName })
  if (record.reason === 'join-request' && 'boardName' in record.payload) return translate('context:interrupts.needsInput.summary.joinBoard', { name: record.actor.displayName, board: record.payload.boardName })
  if ('site' in record.payload) return translate('context:interrupts.needsInput.summary.login', { site: record.payload.site })
  if (record.source === 'terminal-hook') return translate('context:interrupts.needsInput.summary.terminalPermission')
  if ('toolApproval' in record.payload) {
    const approval = record.payload.toolApproval
    const action = approval.variant === 'journal' ? translate('externalTools:journal.action') : approval.action.replace(/[_-]/g, ' ')
    if (approval.callerKind === 'terminal') {
      const gmail = (approval.galleryId === 'gmail' || approval.toolId === 'gmail') && /\bsend\b/i.test(action)
      const count = approval.items.length
      return translate(count > 1
        ? gmail ? 'externalTools:review.batchGmail' : 'externalTools:review.batchRequest'
        : gmail ? 'externalTools:review.wantsGmail' : 'externalTools:review.wantsAction', {
        name: record.actor.displayName, count, action,
      })
    }
    return translate('externalTools:chat.serviceAction', { service: approval.service, action })
  }
  if ('toolQuestion' in record.payload) return translate('externalTools:question.asking', { service: record.payload.toolQuestion.service })
  if ('questions' in record.payload) return record.payload.questions[0]?.text.split('\n')[0] ?? translate('context:interrupts.needsInput.summary.fallback')
  if ('message' in record.payload) return record.payload.message.split(/\r?\n/, 1)[0]
  return translate('context:interrupts.needsInput.summary.fallback')
}

function waited(createdAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - createdAt) / 1_000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h`
}

export function showChat(record: Interrupt): void {
  const match = chatFor(record)
  if (!match) return
  if (match.chat.attachedToPanelId && quickChatCanAnswer(record)) {
    useQuickChatAnswerReveal.setState({ workspaceId: record.workspaceId, panelId: match.chat.attachedToPanelId, chatId: match.chat.id })
    return
  }
  // A voice conversation has no window, whatever its record says: it is shown in the Voice view.
  if (match.chat.voice) { void openChat(record.workspaceId, match.workspace.rootPath, match.chat.id); return }
  if (match.chat.hostPanelId && !resolvePanelLocation(record.workspaceId, match.chat.hostPanelId) && !useWindowPanelStore.getState().panels.some(p => p.panelId === match.chat.hostPanelId)) {
    const panelId = useAppStore.getState().createCateAgent(record.workspaceId, undefined, { target: 'canvas', focus: true })
    useChatsStore.getState().moveChat(match.workspace.rootPath, match.chat.id, panelId)
    useCateAgentStore.getState().setPanelActiveChat(panelId, match.chat.id)
    return
  }
  if (match.chat.hostPanelId) {
    useCateAgentStore.getState().setPanelActiveChat(match.chat.hostPanelId, match.chat.id)
    return
  }
  // A typed chat with no window gets one: it never becomes the Voice view's conversation.
  void openChat(record.workspaceId, match.workspace.rootPath, match.chat.id)
}

export async function revealInterruptResource(record: Interrupt): Promise<void> {
  if (!record.sourceBoardId && !('mapId' in record.payload) && !('boardId' in record.payload)) {
    const target = record.concernedWindow
    if (record.surfaceId && (resolvePanelLocation(record.workspaceId, record.surfaceId) || useWindowPanelStore.getState().panels.some(panel=>panel.workspaceId===record.workspaceId && panel.panelId===record.surfaceId))) await revealPanel(record.workspaceId, record.surfaceId)
    else if (target) {
      const app = useAppStore.getState(); await app.selectWorkspace(record.workspaceId)
      const placement = { target: 'canvas' as const, focus: true }
      if (target.type === 'browser') app.createBrowser(record.workspaceId, target.url, undefined, placement, undefined, target.browserJar)
      // The record names the file by its path on the server, in a joined workspace (REQ-009).
      else if (target.type === 'editor' || target.type === 'document') {
        const rootPath = app.workspaces.find(w => w.id === record.workspaceId)?.rootPath
        const file = target.filePath && panelFilePath(rootPath, target.filePath)
        if (target.type === 'editor') app.createEditor(record.workspaceId, file, undefined, placement)
        else app.createDocument(record.workspaceId, file, undefined, undefined, placement)
      }
    }
    return
  }
  const mapId = 'mapId' in record.payload ? record.payload.mapId : undefined
  const boardId = record.sourceBoardId ?? ('boardId' in record.payload ? record.payload.boardId : undefined)
  const app = useAppStore.getState()
  const workspace = app.workspaces.find(item => item.id === record.workspaceId)
  const matches = (panel: { mapId?: string; boardId?: string }) => mapId ? panel.mapId === mapId : !!boardId && panel.boardId === boardId
  const local = Object.values(workspace?.panels ?? {}).find(matches)
  const remote = useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === record.workspaceId && matches(panel))
  const target = local?.id ?? remote?.panelId
  if (target) await revealPanel(record.workspaceId, target)
  else {
    await app.selectWorkspace(record.workspaceId)
    if (mapId) app.createMap(record.workspaceId, mapId, undefined, { target: 'canvas', focus: true })
    else if (boardId) app.createKanban(record.workspaceId, boardId, undefined, { target: 'canvas', focus: true })
  }
}

/** Shared by list rows and notification actions. */
export async function revealInterrupt(interruptId: string, suppliedRecord?: Interrupt, openConcerned = false): Promise<void> {
  const record = useInterruptStore.getState().pending.find(candidate => candidate.id === interruptId) ?? suppliedRecord
  if (!record) return
  if (record.reason === 'comment-reply' && 'message' in record.payload) {
    await revealInterruptResource(record)
    const panelId = interruptConcernedPanel(record, presentationPanels(record.workspaceId))
    if (panelId) await revealPanel(record.workspaceId, panelId, { target: { cardId: record.payload.cardId, nodeId: record.payload.nodeId } })
    return
  }
  if (isHandoffArrival(record) && 'message' in record.payload) {
    await revealInterruptResource(record)
    return
  }
  if (!hasSharedAnswer(record)) {
    const panelId = record.surfaceId ?? record.askerPanelId
    if (panelId) await revealPanel(record.workspaceId, panelId, { interruptId })
    return
  }
  let surface = answerSurface(record)
  const quick = chatFor(record)?.chat
  const inQuickChat = !!quick?.attachedToPanelId && quickChatCanAnswer(record)
  const agentTerminal = record.actor.id.startsWith('cate-agent:') && isTerminalOwnershipRequest(record, presentationPanels(record.workspaceId))
  if (openConcerned && !inQuickChat && !agentTerminal && (!surface.exists || surface.about)) {
    await revealInterruptResource(record)
    surface = answerSurface(record)
  }
  if (inQuickChat && quick?.attachedToPanelId) {
    const panelId = quick.attachedToPanelId
    if (await revealPanel(record.workspaceId, panelId, { interruptId })) showChat(record)
    return
  }
  if (!surface.exists) return
  const terminalReviewInView = 'toolApproval' in record.payload && record.payload.toolApproval.callerKind === 'terminal'
    && visibleAnswerRect(surface.element)
  if (surface.panelId && !terminalReviewInView) {
    await revealPanel(record.workspaceId, surface.panelId, { interruptId })
    // Only the owning renderer presents the form after cross-window routing.
    if (!resolvePanelLocation(record.workspaceId, surface.panelId) && !surface.element) return
  } else if (!surface.panelId) {
    const app = useAppStore.getState()
    if (app.selectedWorkspaceId !== record.workspaceId) await app.selectWorkspace(record.workspaceId)
  }
  if (surface.match) showChat(record)
  presentAnswer(record, surface.host, true)
}

export function NeedsInputSection() {
  const t = useT()
  const pending = useInterruptStore(state => state.pending)
  const workspaces = useAppStore(state => state.workspaces)
  const selectedWorkspaceId = useAppStore(state => state.selectedWorkspaceId)
  const windowPanels = useWindowPanelStore(state => state.panels)
  const [now, setNow] = useState(() => Date.now())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const actorGroup = (record: Interrupt) => JSON.stringify([record.workspaceId, record.actor.id])
  useEffect(() => {
    const counts = new Map<string, number>()
    for (const record of pending) if (record.state === 'pending' && !record.mergedInto && requiresAttention(record)
      && (record.source === 'terminal-hook' || Object.values(record.affordances).some(Boolean))) counts.set(actorGroup(record), (counts.get(actorGroup(record)) ?? 0) + 1)
    setExpanded(previous => {
      const next = new Set([...previous].filter(key => (counts.get(key) ?? 0) > 3))
      return next.size === previous.size ? previous : next
    })
  }, [pending])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const eligible = pending.filter(record => record.state === 'pending' && !record.mergedInto && requiresAttention(record)
    && (record.source === 'terminal-hook' || Object.values(record.affordances).some(Boolean)))
  if (eligible.length === 0) return null

  const workspaceName = new Map(workspaces.map(workspace => [workspace.id, workspace.name]))
  const groups = new Map<string, Interrupt[]>()
  for (const record of eligible) {
    const group = groups.get(record.workspaceId) ?? []
    group.push(record)
    groups.set(record.workspaceId, group)
  }
  const orderedGroups = [...groups.entries()].sort(([left], [right]) => {
    if (left === selectedWorkspaceId) return -1
    if (right === selectedWorkspaceId) return 1
    return (workspaceName.get(left) ?? left).localeCompare(workspaceName.get(right) ?? right)
  })

  const panelName = (record: Interrupt): string | undefined => {
    if (!record.surfaceId) return undefined
    const local = workspaces.find(workspace => workspace.id === record.workspaceId)?.panels[record.surfaceId]
    const remote = windowPanels.find(panel => panel.workspaceId === record.workspaceId && panel.panelId === record.surfaceId)
    return local?.name ?? local?.title ?? remote?.name ?? remote?.title
  }

  return (
    <section role="region" aria-label={t('context:interrupts.needsInput.title')} className="flex-shrink-0 border-b border-subtle py-2">
      <div className="flex items-center px-3 pb-1 text-[12px] font-medium text-primary">
        <span className="flex-1">{t('context:interrupts.needsInput.title')}</span>
        <span aria-label={t('context:interrupts.needsInput.pendingCount', { count: eligible.length })}>{eligible.length}</span>
      </div>
      {orderedGroups.map(([workspaceId, records]) => (
        <div key={workspaceId} data-workspace-group={workspaceId} className="px-2 pt-1">
          <div className="truncate px-1 pb-1 text-[10px] uppercase tracking-wide text-muted">
            {workspaceName.get(workspaceId) ?? workspaceId}
          </div>
          {records.sort((left, right) => left.createdAt - right.createdAt).map(record => {
            const peers = records.filter(peer => peer.actor.id === record.actor.id)
            const key = actorGroup(record)
            const collapsed = peers.length > 3
            if (collapsed && !expanded.has(key) && peers[0].id !== record.id) return null
            const groupRow = collapsed && peers[0].id === record.id ? <button type="button" data-pending-actor-group={record.actor.id}
              aria-expanded={expanded.has(key)} className="mb-1 w-full rounded-md bg-surface-2 px-2 py-1.5 text-left text-[11px]"
              style={{ color: record.actor.color }} onClick={() => setExpanded(previous => {
                const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next
              })}>{t('context:interrupts.needsInput.actorPending', { name: record.actor.displayName, count: peers.length })}</button> : null
            if (collapsed && !expanded.has(key)) return <div key={record.id}>{groupRow}</div>
            // Extension requests carry their own content and answers (Build Spec C-14).
            const itemControl = itemControlRequest(record)
            if (itemControl) return <div key={record.id}>{groupRow}<ItemControlRequestRow record={record} request={itemControl} /></div>
            const installApproval = installApprovalRequest(record)
            if (installApproval) return <div key={record.id}>{groupRow}<InstallApprovalRow record={record} approval={installApproval} /></div>
            const mergedActors = record.mergedActors ?? pending.filter(peer => record.mergedFrom?.includes(peer.id)).map(peer => peer.actor)
            const summary = firstQuestion(record)
            const concernedPanel = panelName(record)
            return (
              <div key={record.id}>{groupRow}<div data-testid="needs-input-request" data-interrupt-id={record.id} className="mb-1 rounded-md bg-surface-2 px-2 py-1.5 text-[11px] text-primary">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span data-actor-dot className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: record.actor.color }} />
                  {mergedActors.map((actor, index) => <span key={`${actor.id}:${index}`} data-actor-dot title={actor.displayName} className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: actor.color }} />)}
                  <span className="truncate font-medium">{record.actor.displayName}</span>
                  <span data-reason-chip className="rounded border border-subtle px-1 text-[10px] text-muted">{record.reason === 'comment-reply' ? t('context:interrupts.needsInput.commentReply') : record.reason}</span>
                  <span className="ml-auto flex-shrink-0 text-muted">{waited(record.createdAt, now)}</span>
                </div>
                {(!record.narrative || record.reason === 'join-request' || record.reason === 'escalate') && <div className="mt-1 truncate">{mergedActors.length > 0 ? t('context:interrupts.needsInput.alsoAskedBy', { text: summary, names: mergedActors.map(actor => actor.displayName) }) : summary}</div>}
                {record.narrative && <div data-interrupt-narrative className="mt-1 line-clamp-2 text-secondary">{mergedActors.length > 0 ? t('context:interrupts.needsInput.alsoAskedBy', { text: record.narrative, names: mergedActors.map(actor => actor.displayName) }) : record.narrative}</div>}
                {concernedPanel && <div className="truncate text-muted">{concernedPanel}</div>}
                {record.source === 'terminal-hook' && <div className="text-muted">{t('context:interrupts.needsInput.answerInTerminal')}</div>}
                <div className="mt-1 flex justify-end gap-1">
                  {record.reason === 'join-request' && <button type="button" className="rounded px-1.5 py-0.5 text-secondary hover:bg-hover" onClick={() => { void revealInterruptResource(record) }}>{'mapId' in record.payload ? t('context:interrupts.needsInput.openMap') : t('context:interrupts.needsInput.openBoard')}</button>}
                  <button type="button" data-testid="needs-input-reveal" aria-label={t('context:interrupts.needsInput.revealLabel', { summary })} className="rounded px-1.5 py-0.5 text-secondary hover:bg-hover" onClick={() => { void revealInterrupt(record.id, undefined, true) }}>{t('context:interrupts.needsInput.reveal')}</button>
                  <button type="button" aria-label={t('context:interrupts.needsInput.skip')} disabled={record.joinApproval?.applied === true} className="rounded px-1.5 py-0.5 text-secondary hover:bg-hover" onClick={() => { void window.electronAPI.interruptClear({ id: record.id }) }}>{t('context:interrupts.needsInput.skip')}</button>
                </div>
              </div></div>
            )
          })}
        </div>
      ))}
    </section>
  )
}
