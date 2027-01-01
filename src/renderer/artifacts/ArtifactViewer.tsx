// =============================================================================
// The artifact viewer (REQ-001, REQ-005, REQ-006, REQ-007): the frame edge to
// edge — or the writing, broken or not-found state. The viewer adds no header,
// toolbar, caption, padding or border of its own: its tab names the artifact
// and carries its ⋯ menu (panelMenu.ts). While the user has
// changed the artifact's data, the pending strip sits below the frame, which
// shrinks to make room (REQ-028 – REQ-030).
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ForwardRefExoticComponent, type RefAttributes } from 'react'
import type { ArtifactSendFailureCode, FrameToViewer } from '../../shared/artifacts'
import { changesDiscarded, changesSent, dataReported, hasChanges, versionRendered } from '../../shared/artifactDelta'
import type { AppKey } from '../../shared/i18n'
import type { Theme } from '../../shared/theme'
import { artifactFrameTheme } from './themeMapping'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'
import { adoptGuestFocus } from '../context/guestFocus'
import { useAppStore } from '../stores/appStore'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { placementBesideOrigin } from '../lib/workspace/besideOrigin'
import { useT } from '../i18n'
import PendingStrip from '../shared/PendingStrip'
import { usePanelMenu } from '../panels/panelMenu'
import { usePanelReload } from '../panels/panelReload'
import { ArtifactFrameHost, type FrameHostHandle, type FrameHostProps } from './ArtifactFrameHost'
import { LoadingStatus } from '../shared/WindowStatus'
import { SLOW_AFTER_MS, STATUS_AFTER_MS, useLoadStatus } from '../shared/useLoadStatus'
import { useReloadOnce } from '../shared/useReloadOnce'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { useWorkspaceServer } from '../lib/workspace/workspaceServer'
import { BrokenState, NotFoundState, WritingState, type BrokenError } from './ArtifactStates'
import { ARTIFACT_MENU_ACTIONS, artifactMenuItems, type ArtifactMenuAction, type ArtifactMenuState } from './artifactMenu'
import { fixMessage } from './askAgentToFix'
import { renameArtifact, runArtifactAction, showArtifactNotice, type ArtifactActionTarget } from './artifactActions'
import { creatorChatOf, deliverToCreatorChat, readyCreatorChat } from './creatorChat'
import { confirmUnsentChanges, setUnsentViewer } from './unsentChanges'
import { PanelUpdateNotice } from '../shared/PanelUpdateNotice'
import { RenameArtifactDialog } from './RenameArtifactDialog'
import { useDeleteConfirmation } from './DeleteArtifactDialog'
import { useChatsStore } from '../stores/chatsStore'
import { useArtifactView } from './useArtifactView'
import { useMissingArtifactPanels } from './missingPanels'
import { useRememberSize } from './useRememberSize'
import { holdViewerChanges, setViewerChanges, updateViewerChanges, useViewerChanges, viewerChanges } from './viewerChanges'
import { clearFixAsked, markFixAsked, markFixSending, useFixRequests } from './fixRequests'
import { keepOffered } from '../nav/WorkspaceFolderPicker'
import { downloadToThisComputer } from '../lib/download'
import { isLocalLocator } from '../../shared/runtimeLocator'

type FrameStatus = { kind: 'pending' } | { kind: 'ready' } | { kind: 'broken'; error: BrokenError; hash?: string }
/** Errors that mean the artifact never rendered (REQ-006.2); later runtime
 *  errors are only recorded (REQ-006.5). */
const BREAKING = new Set(['compile', 'module', 'render', 'data', 'load'])
/** What Ask the agent to fix remembers when there is no ready version to key on. */
const LOST_READY = 'ready-lost'
/** Why a Send did not go through, as the notice and the unsent-changes dialog say it. */
const SEND_REASONS: Record<ArtifactSendFailureCode, AppKey> = {
  'no-changes': 'panels:artifact.notice.sendNothing',
  'write-failed': 'panels:artifact.notice.sendWriteFailed',
  'no-chat': 'panels:artifact.notice.sendNoChat',
  'delivery-failed': 'panels:artifact.notice.sendNoChat',
}

function useFrameTheme() {
  const [theme, setTheme] = useState<Theme>(() => getActiveTheme())
  useEffect(() => subscribeTheme(setTheme), [])
  return useMemo(() => artifactFrameTheme(theme), [theme])
}

export interface ArtifactViewerProps {
  workspaceId: string
  panelId: string
  nodeId?: string
  artifactId?: string
  /** Tests swap the real webview for a stand-in. */
  FrameHost?: ForwardRefExoticComponent<FrameHostProps & RefAttributes<FrameHostHandle>> | ComponentType<FrameHostProps>
}

export function ArtifactViewer({ workspaceId, panelId, nodeId, artifactId, FrameHost = ArtifactFrameHost }: ArtifactViewerProps) {
  const t = useT()
  const { view, reread, hasPendingUpdate, applyPending } = useArtifactView(workspaceId, artifactId, panelId)
  const theme = useFrameTheme()
  const frame = useRef<FrameHostHandle>(null)
  const onGuestFocus = useCallback(() => adoptGuestFocus(workspaceId, panelId, nodeId), [workspaceId, panelId, nodeId])
  const [status, setStatus] = useState<FrameStatus>({ kind: 'pending' })
  // While the fix message is on its way the button is disabled, not deaf (REQ-006.3).
  const [fixing, setFixing] = useState(false)
  const fixingNow = useRef(false)
  // The artifact's data against its baseline (REQ-028). Null until the frame
  // reports a version's data block, and always for an artifact without one.
  // Kept outside the component, so a viewer that is unmounted without being
  // closed keeps its unsent changes (REQ-030; viewerChanges.ts).
  const held = useViewerChanges(state => state.panels[panelId])
  const changes = held?.state ?? null
  const sending = useRef<Promise<AppKey | null> | null>(null)
  const [isSending, setIsSending] = useState(false)
  // Why the last Send from the strip failed. It stays until the next Send, so there is time to read it.
  const [sendError, setSendError] = useState<AppKey | null>(null)
  const [renaming, setRenaming] = useState(false)
  const { dialog: deleteDialog, confirmDelete } = useDeleteConfirmation()
  const artifact = view.status === 'ok' ? view.artifact : null
  const ready = artifact?.ready ?? null
  // A deleted artifact keeps the name its viewer last showed (the panel's title,
  // restored with the workspace), so the header says which one is gone (C-2, C-6).
  const panelTitle = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId]?.title)
  const lastLabel = view.status === 'not-found' ? view.label : undefined
  const label = artifact?.label ?? lastLabel ?? (panelTitle?.trim() || t('panels:artifact.label'))
  // Open its chat shows only while the creator chat exists (REQ-022.2); the
  // chats load with the workspace, and a deleted chat drops the item at once.
  const creatorChat = artifact?.creatorChat ?? (view.status === 'not-found' ? view.creatorChat ?? null : null)
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? '')
  useEffect(() => { if (rootPath && creatorChat && !useChatsStore.getState().loadedRoots[rootPath]) void useChatsStore.getState().loadChats(rootPath).catch(() => undefined) }, [rootPath, creatorChat])
  const hasCreatorChat = useChatsStore(() => !!creatorChatOf(workspaceId, creatorChat))
  const missing = view.status === 'not-found'
  // Marked ready once, but the saved copy is gone: broken, not "still writing" (REQ-006.2).
  const lost = !!artifact && !ready && artifact.readyLost === true
  // What an earlier version failed with says nothing about this one.
  const broken: BrokenError | null = lost ? { message: t('panels:artifact.broken.readyLost') } : status.kind === 'broken' && status.hash === ready?.hash ? status.error : null
  const unfetched = view.status === 'failed' ? view.error : null
  // A reload by itself keeps unsent changes: the frame starts from them again (`restore`).
  const { hidden, again } = useReloadOnce({ failure: unfetched ?? broken?.message ?? null, working: status.kind === 'ready', subject: ready?.hash, reload: async () => {
    if (!ready) return reread()
    setStatus({ kind: 'pending' })
    frame.current?.reload()
  } })
  /** The frame has shown this artifact: a newer version replaces it in place, with no status over it. */
  const [rendered, setRendered] = useState(false)
  useEffect(() => { if (status.kind !== 'pending') setRendered(status.kind === 'ready') }, [status.kind])
  const server = useWorkspaceServer(workspaceId)
  // The connection card covers a workspace whose server is away.
  const usable = useAppStore(state => workspaceRuntime(state.workspaces.find(workspace => workspace.id === workspaceId)).editable)
  const waiting = usable && (view.status === 'loading' || hidden || (!!ready && !broken && !rendered))
  const waitingSince = useRef<number | null>(null)
  if (waiting) waitingSince.current ??= Date.now()
  else waitingSince.current = null
  const { elapsed } = useLoadStatus(waiting, waitingSince.current ?? 0)
  const slow = elapsed >= SLOW_AFTER_MS
  const shownHash = useRef(ready?.hash)
  shownHash.current = ready?.hash
  const fixKey = ready?.hash ?? LOST_READY
  const fixSentFor = useFixRequests(state => artifactId ? state.asked[`${workspaceId}:${artifactId}`] : undefined)
  // A fix message already on its way for this version, sent from a viewer since closed, holds the button too.
  const fixSendingFor = useFixRequests(state => artifactId ? state.sending[`${workspaceId}:${artifactId}`] : undefined)
  const fixDisabled = fixing || fixSentFor === fixKey || fixSendingFor === fixKey
  // A fix asked for an earlier version no longer holds the button (REQ-006.3: until the next ready version).
  useEffect(() => { if (artifact && fixSentFor !== undefined && fixSentFor !== fixKey) clearFixAsked(workspaceId, artifact.id) }, [artifact, fixSentFor, fixKey, workspaceId])
  // Whenever the frame starts on the version the unsent changes were made on, it
  // starts from them: the viewer came back, or the frame's page reloaded by itself.
  const restore = held && ready && held.hash === ready.hash && hasChanges(held.state) ? { value: held.state.current } : undefined

  // A new ready version replaces what is on screen: changes the user had not
  // sent go with it, without asking (REQ-030.3), and its data block is the new
  // baseline once the frame reports it. Changes held for this same version (the
  // viewer went away and came back) stay.
  useEffect(() => { setStatus({ kind: 'pending' }) }, [ready?.hash])
  useEffect(() => {
    if (!ready) return
    const entry = viewerChanges(panelId)
    if (entry?.restore && entry.hash === ready.hash && hasChanges(entry.state)) return
    setViewerChanges(panelId, { hash: ready.hash, state: null })
  }, [ready?.hash, panelId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (artifact?.label) useAppStore.getState().updatePanelTitle(workspaceId, panelId, artifact.label) }, [artifact?.label, workspaceId, panelId])
  useEffect(() => {
    useMissingArtifactPanels.getState().set(panelId, missing)
    return () => useMissingArtifactPanels.getState().set(panelId, false)
  }, [panelId, missing])
  useRememberSize(workspaceId, panelId, artifact ? artifact.id : undefined)

  const onMessage = useCallback((message: FrameToViewer) => {
    if (message.type === 'ready') setStatus({ kind: 'ready' })
    else if (message.type === 'data') {
      const entry = viewerChanges(panelId)
      // A frame started from unsent changes reports its data block as usual; the
      // baseline and the changes stand. Only Send, Discard or a new version end them (REQ-030).
      if (message.initial && entry && hasChanges(entry.state)) setViewerChanges(panelId, { hash: entry.hash, state: entry.state })
      else updateViewerChanges(panelId, current => message.initial ? versionRendered(message.value) : dataReported(current, message.value))
    } else if (message.type === 'error') {
      // A frame that failed to load or died, or a render error that blanked the
      // artifact, leaves nothing to show, whenever it happens; any other error
      // after the first render is only recorded (REQ-006.5).
      setStatus(current => !BREAKING.has(message.kind) || (current.kind === 'ready' && message.kind !== 'load' && !message.blank) ? current
        : { kind: 'broken', error: { message: message.message, ...(message.line !== undefined ? { line: message.line } : {}) }, hash: shownHash.current })
    } else if (message.type === 'copy') {
      void window.electronAPI.artifactCopyText(message.text)
    } else if (message.type === 'link') {
      // REQ-002.4: links open in a browser panel beside the viewer.
      useAppStore.getState().createBrowser(workspaceId, message.url, undefined, placementBesideOrigin(workspaceId, panelId, 'browser'))
    }
  }, [workspaceId, panelId])

  const changed = !!ready && hasChanges(changes)
  const applyUpdate = useCallback(async () => {
    if (hasChanges(viewerChanges(panelId)?.state ?? null) && !await confirmUnsentChanges([panelId])) return false
    applyPending()
    return true
  }, [panelId, applyPending])
  const sendTarget = artifact ? { workspaceId, artifactId: artifact.id, label: artifact.label, creatorChat: artifact.creatorChat } : null
  const latestTarget = useRef(sendTarget)
  latestTarget.current = sendTarget

  /** Send (REQ-029.4): the creator chat is opened and started as REQ-024 says,
   *  then main writes `changes.json` and delivers the brief. What was sent
   *  becomes the baseline. A second press while one send is on its way joins
   *  it. Resolves why it failed, or null once sent. */
  const sendChanges = useCallback((note?: string): Promise<AppKey | null> => {
    if (sending.current) return sending.current
    const entry = viewerChanges(panelId), target = latestTarget.current
    const state = entry?.state ?? null
    if (!target || !hasChanges(state)) return Promise.resolve(null)
    const run = (async (): Promise<AppKey | null> => {
      // Whether the chat could be readied or not, main is asked: it saves the
      // changes first, and says so when the brief then has no chat to reach.
      await readyCreatorChat(target).catch(() => null)
      const result = await window.electronAPI.artifactSendChanges({ workspaceId: target.workspaceId, artifactId: target.artifactId, baseline: state.baseline, data: state.current, note: note ?? null })
        .catch(() => ({ ok: false as const, code: 'delivery-failed' as const }))
      if (!result.ok) return SEND_REASONS[result.code] ?? SEND_REASONS['delivery-failed']
      // Only for the version it was sent from: a new one shown meanwhile has its own baseline (REQ-028.5).
      updateViewerChanges(panelId, current => changesSent(current, state.current), entry!.hash)
      return null
    })().finally(() => { sending.current = null; setIsSending(false) })
    sending.current = run
    setIsSending(true)
    return run
  }, [panelId])

  useEffect(() => { if (!changed) setSendError(null) }, [changed])

  // Closing, reloading or quitting with unsent changes asks first (REQ-030).
  // Until the artifact has loaded the viewer cannot tell, so it leaves the question as it was.
  const loading = view.status === 'loading' || view.status === 'failed'
  useEffect(() => {
    if (loading) return
    setUnsentViewer(panelId, changed ? {
      panelId, label,
      send: async () => { const failed = await sendChanges(); return failed ? t(failed) : null },
      discard: () => updateViewerChanges(panelId, changesDiscarded),
    } : null)
  }, [panelId, changed, label, sendChanges, t, loading])
  // Gone without a close (another workspace shown, its canvas tab hidden): unsent
  // changes stay, still asked about, and come back with the viewer.
  useEffect(() => () => { if (!holdViewerChanges(panelId, artifactId ? { workspaceId, id: artifactId } : undefined)) setUnsentViewer(panelId, null) }, [panelId, workspaceId, artifactId])

  const menuState: ArtifactMenuState = missing ? 'not-found' : broken ? 'broken' : !ready ? 'writing' : 'ready'
  const target: ArtifactActionTarget | null = artifactId && (artifact || missing)
    ? { workspaceId, id: artifactId, label, folder: artifact?.folder ?? '', kept: artifact?.kept ?? false, creatorChat } : null
  // The ⋯ menu sits on the viewer's tab (panelMenu.ts). A deleted artifact
  // keeps one only for Open its chat (REQ-006.4).
  usePanelMenu(panelId, target && (!missing || hasCreatorChat) ? {
    items: () => artifactMenuItems({ state: menuState, kept: target.kept, hasCreatorChat, relocate: keepOffered(workspaceId), download: !!artifact && !isLocalLocator(artifact.filePath) }),
    run: async id => {
      if ((ARTIFACT_MENU_ACTIONS as readonly string[]).includes(id)) await runMenuAction(id as ArtifactMenuAction, target)
    },
  } : null)
  usePanelReload(view.status === 'loading' ? undefined : panelId, unfetched !== null ? reread : target && !missing ? () => runMenuAction('reload', target) : null)
  async function runMenuAction(action: ArtifactMenuAction, target: ArtifactActionTarget) {
    if (action === 'reload') {
      if (hasPendingUpdate) { await applyUpdate(); return }
      if (changed && !await confirmUnsentChanges([panelId])) return
      setStatus({ kind: 'pending' }); setRendered(false); setViewerChanges(panelId, { hash: ready?.hash ?? null, state: null }); frame.current?.reload()
      // Without its ready copy there is no frame to reload, but the copy may be back.
      if (lost) void reread()
    }
    else if (action === 'download') { if (artifact && !isLocalLocator(artifact.filePath)) await downloadToThisComputer(artifact.filePath, workspaceId) }
    else if (action === 'open-source') { if (artifact) openFileAsPanel(workspaceId, artifact.filePath, undefined, placementBesideOrigin(workspaceId, panelId, 'editor')) }
    else await runArtifactAction(action, target, { confirmDelete, beginRename: () => setRenaming(true) })
  }

  const onReload = () => { if (target) void runMenuAction('reload', target); else void reread() }

  const onFix = async () => {
    if (!artifact || !broken || fixingNow.current || fixDisabled) return
    fixingNow.current = true
    setFixing(true)
    // The button stays off once the message was really sent (REQ-024); a closed
    // creator chat is reopened and a deleted one replaced on the way.
    const version = fixKey
    markFixSending(workspaceId, artifact.id, version)
    const sent = await deliverToCreatorChat({ workspaceId, artifactId: artifact.id, label: artifact.label, creatorChat: artifact.creatorChat }, fixMessage(artifact.label, broken))
      .catch(() => false)
    fixingNow.current = false
    setFixing(false)
    if (sent) markFixAsked(workspaceId, artifact.id, version)
    markFixSending(workspaceId, artifact.id, version, false)
    if (sent) return
    showArtifactNotice('panels:artifact.notice.fixLead', 'panels:artifact.notice.fixFailed')
  }

  // Focusable, so the pending strip can hand the keyboard back when its note field closes.
  return <section tabIndex={-1} aria-label={label} data-artifact-viewer={panelId} data-artifact-status={loading && !unfetched ? 'loading' : missing ? 'not-found' : lost || unfetched ? 'broken' : !ready ? 'writing' : status.kind}
    className="flex h-full min-h-0 flex-col bg-surface-0 outline-none">
    <div className="relative min-h-0 flex-1">
      {view.status === 'loading' ? null
        : unfetched !== null ? !hidden && <BrokenState error={{ message: unfetched }} lost={server ? t('extensions:states.loading.lost', { name: label, server }) : undefined} onReload={onReload} />
        : missing ? <NotFoundState />
          : lost && broken ? !hidden && <BrokenState error={broken} fixDisabled={fixDisabled} onFix={onFix} onReload={onReload} />
            : !ready ? <WritingState />
              : <>
                <FrameHost ref={frame} kind={artifact!.kind} text={ready.text} hash={ready.hash} theme={theme} restore={restore} onMessage={onMessage} onGuestFocus={onGuestFocus} nodeId={nodeId} workspaceId={workspaceId} panelId={panelId} />
                {broken && !hidden && <div className="absolute inset-0"><BrokenState error={broken} fixDisabled={fixDisabled} onFix={onFix} onReload={onReload} /></div>}
              </>}
      {waiting && (elapsed >= STATUS_AFTER_MS || again) && <div className="absolute inset-0">
        <LoadingStatus data-testid="artifact-loading" name={label} title={server ? t('extensions:states.loading.from', { name: label, server }) : t('extensions:states.loading.title', { name: label })}
          line={slow ? t('extensions:states.loading.slow') : again ? t('extensions:states.loading.again') : undefined} reloading={false} onReload={slow ? onReload : undefined} />
      </div>}
    </div>
    <PanelUpdateNotice panelId={panelId} accent="var(--panel-artifact)" applyUpdate={hasPendingUpdate ? applyUpdate : undefined} />
    {changed && <PendingStrip accent="var(--panel-artifact)" summary={t('panels:artifact.changes.summary')} sending={isSending}
      error={sendError ? `${t('panels:artifact.notice.sendLead')}. ${t(sendError)}` : undefined}
      onRelease={note => { setSendError(null); void sendChanges(note).then(setSendError) }} />}
    {renaming && target && <RenameArtifactDialog label={target.label} onCancel={() => setRenaming(false)}
      onRename={next => { setRenaming(false); void renameArtifact(target, next) }} />}
    {deleteDialog}
  </section>
}
