import {placementForOpen} from '../../renderer/lib/workspace/openPlacement'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { openExtensionItemAsUser } from '../../renderer/extensions/openExtensionItem'
import { activityPath } from '../../shared/activityPath'
import { panelFilePath } from '../../shared/runtimeLocator'
import { activityResult, activityWorkers, describeToolActivity } from '../../shared/agentActivity'
import { useAppStore } from '../../renderer/stores/appStore'
import { useWindowPanelStore } from '../../renderer/stores/windowPanelStore'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { nativeActorId } from '../../shared/nativeActorId'
import { useAgentOverviewStore } from '../../renderer/stores/agentOverviewStore'
import { useBoardStore, subscribeToBoardState } from '../../renderer/kanban/boardStore'
import { useMapStore, subscribeToMapState } from '../../renderer/map/mapStore'
import { resolveAgentPanelOwnership } from '../../renderer/lib/agent/agentPanelOwnership'
async function revealPanel(...args: Parameters<typeof import('../../renderer/lib/workspace/panelReveal').revealPanel>) {
  return (await import('../../renderer/lib/workspace/panelReveal')).revealPanel(...args)
}
import { findFilePanel } from '../../renderer/lib/fs/filePanelLookup'
import { openFileAsPanel } from '../../renderer/lib/fs/fileRouting'
import { isPresentationFile } from '../../renderer/lib/fs/presentationFiles'
import { useUIStore } from '../../renderer/stores/uiStore'
import { showTargetPlacement } from '../../renderer/workspaceSearch/pinnedPlacement'
import type { ToolMessage } from './codingStore'
import { probeFile } from './fileProbe'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'

type Context = { workspaceId: string; rootPath: string; home?: string; sourcePanelId?: string }
const NavigationContext = createContext<Context | null>(null)
export function ActivityNavigationProvider({ workspaceId, rootPath, sourcePanelId, children }: Context & { children: ReactNode }) {
  const [home, setHome] = useState<string>()
  useEffect(() => {
    let active = true
    setHome(undefined)
    if (typeof window.electronAPI?.fsHomeDirectory === 'function') void window.electronAPI.fsHomeDirectory(rootPath).then(home => { if (active) setHome(home) }).catch(() => {})
    return () => { active = false }
  }, [rootPath])
  useEffect(() => {
    if (!workspaceId) return
    const offBoard = typeof window.electronAPI?.onBoardState === 'function' ? subscribeToBoardState(workspaceId) : undefined
    const offMap = typeof window.electronAPI?.onMapState === 'function' ? subscribeToMapState(workspaceId) : undefined
    return () => { offBoard?.(); offMap?.() }
  }, [workspaceId])
  const context = useMemo(() => ({ workspaceId, rootPath, sourcePanelId, home }), [workspaceId, rootPath, sourcePanelId, home])
  return <NavigationContext.Provider value={context}>{children}</NavigationContext.Provider>
}

export function useActivityContext() { return useContext(NavigationContext) }

export type ActivityTarget = { kind: 'panel'; id: string; chatId?: string } | { kind: 'map'; id: string; chatId?: string; nodeId?: string; attention?: boolean } | { kind: 'board'; id: string; cardId?: string; attention?: boolean }
type Resolution = { subject?: string; meta?: string; targets: ActivityTarget[]; namedTargets?: { label: string; target?: ActivityTarget }[]; unavailable?: string }
const record = (value: unknown): Record<string, unknown> => activityResult(value)
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const unique = <T,>(items: T[], predicate: (item: T) => boolean): T | undefined => { const matches = items.filter(predicate); return matches.length === 1 ? matches[0] : undefined }

/** Resolve current identities, never treating a remembered panel ID as proof of life. */
export function resolveActivityTargets(msg: ToolMessage, workspaceId: string): Resolution {
  const args = record(msg.args), result = record(msg.result)
  const desc = describeToolActivity(msg.name, args, result)
  const workspace = useAppStore.getState().workspaces.find(item => item.id === workspaceId)
  const local = Object.values(workspace?.panels ?? {})
  const remote = useWindowPanelStore.getState().panels.filter(panel => panel.workspaceId === workspaceId)
  const all = [...local.map(panel => ({ ...panel, panelId: panel.id })), ...remote.filter(panel => !local.some(item => item.id === panel.panelId))]
  const reference = str(result.panelId ?? args.panelId)
  if (desc.family === 'board') {
    const boards = useBoardStore.getState().workspaces[workspaceId]?.boards ?? []
    const boardRef = str(record(result.board).id ?? result.boardId ?? args.board)
    const cardRef = str(record(result.card).id ?? args.card)
    const cards = (board: typeof boards[number]) => [...board.columns.flatMap(col => col.cards), ...board.archived]
    const board = boards.find(item => item.board.id === boardRef) ?? (boardRef ? unique(boards, item => item.board.name === boardRef) : undefined)
      ?? (!boardRef && cardRef ? unique(boards, item => cards(item).some(card => card.id === cardRef)) : undefined)
    if (!board) return { targets: [], ...(boardRef || cardRef ? { unavailable: t('chat:activity.unavailable.noLongerExists') } : {}) }
    const card = cards(board).find(item => item.id === cardRef)
    if (cardRef && !card) return { targets: [], unavailable: t('chat:activity.unavailable.noLongerExists') }
    const column = board.board.columns?.find(item => item.id === args.column || item.name === args.column)
    return { subject: card ? t('chat:activity.subject.withDetail', { subject: board.board.name, detail: card.title }) : board.board.name, meta: column?.name ?? (str(args.column) || undefined),
      targets: [{ kind: 'board', id: board.board.id, ...(card ? { cardId: card.id } : {}) }] }
  }
  if (desc.family === 'map') {
    const maps = Object.values(useMapStore.getState().workspaces[workspaceId]?.maps ?? {})
    const ref = str(record(result.map).id ?? result.mapId ?? args.map)
    const map = maps.find(item => item.map.id === ref) ?? unique(maps, item => item.map.name === ref)
    return map ? { subject: map.map.name, targets: [{ kind: 'map', id: map.map.id }] } : { targets: [], ...(ref ? { unavailable: t('chat:activity.unavailable.noLongerExists') } : {}) }
  }
  if (desc.family === 'terminal' || desc.family === 'browser') {
    const matching = all.filter(item => item.type === (desc.family === 'terminal' ? 'terminal' : 'browser'))
    const panel = matching.find(item => item.panelId === reference) ?? unique(matching, item => item.title === reference)
    if (!panel) return { targets: [], ...(reference ? { unavailable: t('chat:activity.unavailable.windowClosed'), meta: t('chat:activity.unavailable.windowClosedMeta') } : {}) }
    const action = msg.name === 'terminal_type' ? str(args.text) : msg.name === 'terminal_press' ? str(args.key) : ''
    const name = desc.family === 'browser' && (result.title || result.pageTitle) ? str(result.title ?? result.pageTitle) : panel.title
    return { subject: action ? t('chat:activity.subject.withDetail', { subject: name, detail: action }) : name, targets: [{ kind: 'panel', id: panel.panelId }] }
  }
  if (desc.family === 'agents') {
    if (msg.name === 'set_goal' || msg.name === 'report_outcome') return { targets: [] }
    const overviews = useAgentOverviewStore.getState().workspaces[workspaceId] ?? []
    const workers = activityWorkers(msg.result)
    const refs = workers.length ? workers.map(worker => str(worker.actorId ?? worker.id ?? worker.panelId ?? worker.name ?? worker.displayName))
      : Array.isArray(args.workerIds) ? args.workerIds : Array.isArray(args.runIds) ? args.runIds : [str(result.actorId ?? record(result.actor).id ?? args.actorId ?? args.agentId ?? args.actor ?? args.runId ?? reference)]
    const references = refs.map(str)
    if (!references[0]) references[0] = str(args.name ?? args.runId)
    const targets: ActivityTarget[] = [], labels: string[] = []
    for (const ref of references.filter(Boolean)) {
      const actor = overviews.find(item => item.actor.id === ref) ?? unique(overviews, item => item.actor.name === ref)
      if (actor) {
        const owner = resolveAgentPanelOwnership(actor.actor.id, actor.actor.panelId, workspaceId, local.map(panel => panel.id), remote)
        labels.push(actor.actor.name)
        const chat = useChatsStore.getState().chatsByRoot[workspace?.rootPath ?? '']?.find(chat => nativeActorId(workspaceId, chat) === actor.actor.id)
        if (owner.location !== 'none') targets.push({ kind: 'panel', id: owner.panelId, ...(chat ? { chatId: chat.id } : {}) })
        // Keep one label per target; a closed actor is still represented below.
        else targets.push({ kind: 'panel', id: '' })
      } else {
        const panel = all.find(item => item.panelId === ref || ('codingAgentRunId' in item && item.codingAgentRunId === ref)) ?? unique(all, item => item.title === ref)
        const worker = workers.find(worker => [worker.actorId, worker.id, worker.panelId].includes(ref))
        const host = worker?.panelId ? all.find(item => item.panelId === worker.panelId) : undefined
        labels.push(str(worker?.displayName ?? worker?.agentName ?? worker?.name) || panel?.title || ref)
        targets.push({ kind: 'panel', id: panel?.panelId || host?.panelId || '', ...(str(result.chatId ?? args.chatId) ? { chatId: str(result.chatId ?? args.chatId) } : {}) })
      }
    }
    return { ...(labels.length ? { subject: labels.join(', ') } : {}), namedTargets: labels.map((label, i) => ({ label, target: targets[i].id ? targets[i] : undefined })), targets: targets.filter(target => target.id),
      ...(labels.length && targets.every(target => !target.id) ? { unavailable: t('chat:activity.unavailable.windowClosed'), meta: t('chat:activity.unavailable.windowClosedMeta') } : {}) }
  }
  if (desc.family === 'lock') {
    const ref = str(args.resource ?? args.target ?? args.key ?? record(result.lock).resource ?? result.resource).replace(/^panel:/, '')
    const panel = all.find(item => item.panelId === ref)
    if (panel) return { subject: panel.title, targets: [{ kind: 'panel', id: panel.panelId }] }
  }
  return { targets: [] }
}

const openingFiles = new Map<string, Promise<void>>()
export async function openActivityFile(context: Context, given: string, line?: number): Promise<void> {
  // The agent names the file by its path where it runs: the server's, in a joined workspace (REQ-009).
  const path = panelFilePath(useAppStore.getState().workspaces.find(w => w.id === context.workspaceId)?.rootPath ?? context.rootPath, given)
  const key = `${context.workspaceId}:${path}`
  const pending = openingFiles.get(key)
  if (pending) return pending
  const open = (async () => {
    if (!(await window.electronAPI.fsStat(path, context.workspaceId)).isFile) throw new Error(t('chat:activity.unavailable.fileNotFound'))
    // PPTX Presentations REQ-017 AC2: a deck is revealed in the file tree, not opened (it would lock it).
    if (isPresentationFile(path)) { useUIStore.getState().revealInFileTree(path); return }
    const existing = findFilePanel(context.workspaceId, path)
    if (existing) { await revealPanel(context.workspaceId, existing, { retry: true, ...(line ? { target: { line } } : {}) }); return }
    openFileAsPanel(context.workspaceId, path, undefined, undefined, undefined, { markdownPreview: /\.(?:md|markdown|mdx)$/i.test(path), line })
  })().finally(() => openingFiles.delete(key))
  openingFiles.set(key, open)
  return open
}

/** Show a board, map, card or map card on the canvas. */
export function goToCanvasTarget(context: Context, target: Extract<ActivityTarget, { kind: 'board' | 'map' }>): Promise<unknown> { return goToTarget(context, target) }

async function goToTarget(context: Context, target: ActivityTarget) {
  if (target.kind === 'panel') return revealPanel(context.workspaceId, target.id, { retry: true, chatId: target.chatId })
  const app = useAppStore.getState(), field = target.kind === 'board' ? 'boardId' : 'mapId'
  const ws = app.workspaces.find(item => item.id === context.workspaceId)
  const panelId = Object.values(ws?.panels ?? {}).find(panel => panel[field] === target.id)?.id
    ?? useWindowPanelStore.getState().panels.find(panel => panel.workspaceId === context.workspaceId && panel[field] === target.id)?.panelId
  const reveal = target.kind === 'board' && target.cardId ? { cardId: target.cardId, ...(target.attention ? { attention: true } : {}) } : target.kind === 'map' && target.nodeId ? { nodeId: target.nodeId, ...(target.attention ? { attention: true } : {}) } : undefined
  if (panelId && await revealPanel(context.workspaceId, panelId, { retry: true, target: reveal })) return true
  const placement = target.attention ? showTargetPlacement(context.workspaceId, target.kind === 'board' ? 'kanban' : 'map') : placementForOpen(context.workspaceId,'auto')
  const id = target.kind === 'board' ? app.createKanban(context.workspaceId, target.id, undefined, placement) : app.createMap(context.workspaceId, target.id, undefined, placement)
  if (target.attention) return revealPanel(context.workspaceId, id, { retry: true, target: reveal })
  const item = reveal && ('cardId' in reveal ? reveal.cardId : reveal.nodeId)
  if (item) {
    const { requestBoardReveal } = await import('../../renderer/kanban/boardReveal')
    requestBoardReveal(id, item)
  }
}

/** Shared by file headers, grouped children, and expanded search results. */
export function useActivityNavigation(msg: ToolMessage) {
  const context = useContext(NavigationContext)
  const description = describeToolActivity(msg.name, record(msg.args), msg.result)
  const panels = ['board', 'map', 'agents', 'browser', 'terminal', 'lock'].includes(description.family)
  useAppStore(state => panels ? state.workspaces : null)
  useWindowPanelStore(state => panels ? state.panels : null)
  useBoardStore(state => description.family === 'board' ? state.workspaces : null)
  useMapStore(state => description.family === 'map' ? state.workspaces : null)
  useAgentOverviewStore(state => description.family === 'agents' ? state.workspaces : null)
  const info = description.path ? activityPath(description.path, context?.rootPath, context?.home) : undefined
  const [exists, setExists] = useState<{ path: string; exists: boolean; unavailable?: string }>()
  const [error, setError] = useState<string>()
  const fullPath = info?.fullPath
  const workspaceId = context?.workspaceId
  useEffect(() => {
    let active = true
    if (!fullPath || !workspaceId || !window.electronAPI?.fsProbe) return
    void probeFile(fullPath, workspaceId).then(result => {
      if (!active) return
      setExists(result.status === 'ok'
        ? { path: fullPath, exists: result.isFile }
        : { path: fullPath, exists: false, unavailable: result.status === 'denied' ? t('chat:activity.unavailable.fileAccess') : t('chat:activity.unavailable.fileNotFound') })
    }).catch(() => { if (active) setExists({ path: fullPath, exists: false, unavailable: t('chat:activity.unavailable.fileAccess') }) })
    return () => { active = false }
  }, [fullPath, workspaceId, msg.status])
  const resolution = context ? resolveActivityTargets(msg, context.workspaceId) : { targets: [] }
  const navigate = (action: () => Promise<unknown>) => () => { setError(undefined); void action().catch(reason => setError(shownText(reason instanceof Error ? reason.message : String(reason)))) }
  const envelope = msg.name === 'extension_call' ? record(msg.result || msg.error) : {}
  const activity = record(envelope.activity)
  const recordId = str(activity.record)
  const itemId = str(activity.item)
  const goToRecord = context && itemId && recordId && envelope.ok === true
    ? navigate(() => openExtensionItemAsUser(context.workspaceId,itemId,{record:recordId,originPanelId:context.sourcePanelId})) : undefined
  return {
    ...description, ...resolution, error, sourceAction: activity,
    path: info?.fullPath, folder: info?.folder,
    unavailable: info && exists?.path === info.fullPath && !exists.exists ? exists.unavailable ?? t('chat:activity.unavailable.fileNotFound') : resolution.unavailable,
    onNavigate: goToRecord ?? (context && info && exists?.path === info.fullPath && exists.exists ? navigate(() => openActivityFile(context, info.fullPath, description.line))
      : context && resolution.targets.length === 1 && (resolution.namedTargets?.length ?? 1) === 1 ? navigate(() => goToTarget(context, resolution.targets[0])) : undefined),
    links: context && (resolution.namedTargets?.length ?? 0) > 1 ? resolution.namedTargets!.map(({ label, target }) => ({ label, onNavigate: target ? navigate(() => goToTarget(context, target)) : undefined })) : undefined,
  }
}
