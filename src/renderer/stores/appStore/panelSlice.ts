import { t } from '../../../shared/i18n'
import { PERF_ENABLED, perfCount } from '../../lib/perf/perfClient'
// =============================================================================
// App Store — panel creation + management slice.
// =============================================================================

import { clampScale } from '../../lib/scale'
import { terminalActorForPanel } from '../../lib/agent/terminalActor'
import log from '../../lib/logger'
import { renameAgentWindow } from '../../lib/agent/agentWindowTitle'
import { disambiguateTitle } from '../../lib/panelTitle'
import type { PanelState, PanelType } from '../../../shared/types'
import { BROWSER_NEW_TAB_URL } from '../../../shared/types'
import { DEFAULT_BROWSER_JAR } from '../../../shared/browserPartition'
import { resolvePanelSize } from '../../../shared/panels'
import { useSettingsStore } from '../settingsStore'
import { generateId } from '../canvas/helpers'
import type { AppSet, AppGet, AppStoreActions, PanelPlacement } from './types'
import {
  addAndPlacePanel,
  setPanelField,
  nextNumberedTitle,
  createCleanDockSnapshot,
} from './helpers'
import { releaseCanvasStoreForPanel } from '../canvasStore'
import { teardownPanelContent } from '../../lib/panels/panelTeardown'
import { teardownPanelFamily } from '../../lib/panels/panelLifecycle'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import { getOrCreateWorkspaceDockStore } from '../../lib/workspace/dockRegistry'
import {
  ensureCanvasOpsForPanel,
  getCanvasOpsById,
  getNodeDockLayout,
  resolvePanelLocation,
} from '../../lib/workspace/canvasAccess'
import { clearActivePanelIfMatches } from '../../lib/activePanel'
import { pathDisplayName } from '../../lib/fs/displayPath'
import { recordRecentFile } from '../../lib/fs/recentFiles'
import { releasePanelChatsToSidebar } from '../chatsStore'
import { closeAttachedChatsForPanels } from '../../../agent/renderer/attachedChatLifetime'
import { PANEL_CREATOR_SENTINEL } from '../../../shared/actorIds'
import { getNodeDockStore } from '../../panels/nodeDockRegistry'

type PanelSliceActions = Pick<
  AppStoreActions,
  | 'createTerminal'
  | 'createBrowser'
  | 'updatePanelJar'
  | 'createEditor'
  | 'setEditorOutline'
  | 'createDiffEditor'
  | 'createCanvas'
  | 'createCateAgent'
  | 'createDocument'
  | 'createSearch'
  | 'createContextReadout'
  | 'createKanban'
  | 'createMap'
  | 'createArtifact'
  | 'createExtensionPanel'
  | 'closePanel'
  | 'setPanelQuickChats'
  | 'setPanelAttachedChat'
  | 'setPanelAttachedChatRatio'
  | 'updatePanelTitle'
  | 'setPanelExtensionRecord'
  | 'updatePanelName'
  | 'updatePanelWorkerIdentity'
  | 'updatePanelRequestedActorName'
  | 'updatePanelOwner'
  | 'initializePanelCreatorActorId'
  | 'updatePanelTitleFromAgent'
  | 'renamePanelByUser'
  | 'updateBrowserActiveTabUrl'
  | 'updatePanelTabs'
  | 'updatePanelProxy'
  | 'updatePanelFilePath'
  | 'updatePanelSearch'
  | 'setPanelDirty'
  | 'setPanelZoom'
  | 'setPanelMedia'
  | 'setPanelPdfThumbnails'
  | 'setPanelMarkdownPreview'
  | 'setPanelUnsavedContent'
  | 'setPanelInitialChat'
  | 'setPanelReopenedReadOnly'
  | 'setPanelAgentSession'
  | 'setPanelCodingAgentLaunch'
  | 'setPanelCodingAgentRun'
  | 'addPanel'
  | 'removePanelRecord'
  | 'clearCanvas'
  | 'closeAllPanels'
  | 'bumpReloadEpoch'
>

let humanPanelCreatorActorId = PANEL_CREATOR_SENTINEL

export function setHumanPanelCreatorActorId(actorId: string): void {
  if (actorId.startsWith('human:')) humanPanelCreatorActorId = actorId
}

function newPanelIdentity(): Pick<PanelState, 'owner' | 'creatorActorId'> {
  return { owner: null, creatorActorId: humanPanelCreatorActorId }
}

// Stamp a canvas-bound create with the panel type's fixed default size (from
// resolvePanelSize) so the new node opens at that size — there is no user
// setting involved. Dock/none placements ignore size, and a placement that
// already pins a size (layout restore) is left as-is.
function withDefaultSize(type: PanelType, placement: PanelPlacement | undefined): PanelPlacement {
  if (placement?.target === 'dock' || placement?.target === 'none') return placement
  if (placement?.target === 'canvas' && placement.size) return placement
  const size = resolvePanelSize(type, useSettingsStore.getState())
  // Spread the placement itself (size is absent — the early return above caught
  // it) so new canvas-placement fields aren't silently dropped here.
  return { ...placement, target: 'canvas', size }
}

export function createPanelSlice(rawSet: AppSet, get: AppGet): PanelSliceActions {
  // The write helpers share this setter. Observe actual identity replacements,
  // including no-op suppression, without a global subscription in normal runs.
  const set: AppSet = PERF_ENABLED ? ((...args: Parameters<AppSet>) => {
    const before = get().workspaces
    rawSet(...args)
    for (const ws of get().workspaces) {
      if (before.find(old => old.id === ws.id)?.panels !== ws.panels) perfCount('panelsRecordIdentityChange')
    }
  }) as AppSet : rawSet
  return {
    // --- Panel creation ---

    createTerminal(workspaceId, initialInput?, position?, placement?, cwd?, codingAgentLaunch?, requestedActorName?, spawnedAgent?) {
      const panelId = generateId()
      const missionTitle = codingAgentLaunch?.title?.trim()
      const siblingPanels = get().workspaces.find((workspace) => workspace.id === workspaceId)?.panels ?? {}
      // Auto-number terminal titles so `cate ask "Terminal 2"` and similar
      // inter-panel calls address each one unambiguously — unique across ALL
      // windows, including terminals detached into other windows.
      const panel: PanelState = {
        id: panelId,
        type: 'terminal',
        title: missionTitle
          ? disambiguateTitle(missionTitle, panelId, siblingPanels)
          : nextNumberedTitle(get, workspaceId, 'terminal', t('common:defaults.panelTitle.terminal')),
        isDirty: false, ...newPanelIdentity(),
        ...(cwd ? { cwd } : {}),
        ...(requestedActorName?.trim() ? { requestedActorName: requestedActorName.trim() } : {}),
        ...(spawnedAgent ? { spawnedAgent: true } : {}),
        ...(codingAgentLaunch ? {
          codingAgentLaunch,
          codingAgentRun: {
            id: codingAgentLaunch.runId,
            agentId: codingAgentLaunch.agentId,
            panelId,
            title: codingAgentLaunch.title,
            ownerPanelId: codingAgentLaunch.ownerPanelId,
            prompt: codingAgentLaunch.prompt,
            ownsWorktree: codingAgentLaunch.ownsWorktree,
            background: codingAgentLaunch.background !== false,
            ...(codingAgentLaunch.worktreeId ? { worktreeId: codingAgentLaunch.worktreeId } : {}),
            createdAt: Date.now(),
          },
        } : {}),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('terminal', placement), position)
    },

    // `jar` is the caller's declaration of who is creating the panel: agent
    // callers pass 'research', UI callers leave it and get the authenticated
    // jar (REQ-027). Recorded on the panel rather than inferred later, because
    // nothing downstream can tell the two origins apart.
    createBrowser(workspaceId, url?, position?, placement?, proxyUrl?, jar?) {
      const panelId = generateId()
      const tabId = generateId()
      const initialUrl = url ?? BROWSER_NEW_TAB_URL
      const panel: PanelState = {
        id: panelId,
        type: 'browser',
        title: url ?? t('common:defaults.panelTitle.browser'),
        isDirty: false, ...newPanelIdentity(),
        tabs: [{ id: tabId, url: initialUrl, title: '' }],
        activeTabId: tabId,
        browserJar: jar ?? DEFAULT_BROWSER_JAR,
        ...(proxyUrl ? { proxyUrl } : {}),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('browser', placement), position)
    },

    createEditor(workspaceId, filePath?, position?, placement?, initial?) {
      const panelId = generateId()
      if (filePath) recordRecentFile(workspaceId, filePath)
      // No file: the title is the default, generated once and marked so nothing
      // has to recognise it by its wording later.
      const namedTitle = filePath && pathDisplayName(filePath)
      const fileName = namedTitle || t('common:defaults.panelTitle.untitled')
      const panel: PanelState = {
        id: panelId,
        type: 'editor',
        title: fileName,
        ...(namedTitle ? {} : { titleIsDefault: true }),
        isDirty: false, ...newPanelIdentity(),
        filePath,
        ...(initial?.markdownPreview !== undefined ? { markdownPreview: initial.markdownPreview } : {}),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('editor', placement), position)
    },

    setEditorOutline(workspaceId, panelId, changes) {
      setPanelField(set, workspaceId, panelId, panel =>
        panel.type === 'editor' ? { ...panel, ...changes } : panel)
    },

    createDocument(workspaceId, filePath?, documentType?, position?, placement?, page?) {
      const panelId = generateId()
      if (filePath) recordRecentFile(workspaceId, filePath)
      const fileName = (filePath && pathDisplayName(filePath)) || t('common:defaults.panelTitle.document')
      const panel: PanelState = {
        id: panelId,
        type: 'document',
        title: fileName,
        isDirty: false, ...newPanelIdentity(),
        filePath,
        documentType,
        ...(documentType === 'pdf' && page !== undefined ? { initialPage: page } : {}),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('document', placement), position)
    },

    createSearch(workspaceId, initial, position?, placement?) {
      const panel: PanelState = {
        id: generateId(),
        type: 'search',
        title: initial.query.trim() ? t('common:defaults.panelTitle.searchQuery', { query: initial.query.trim() }) : t('common:defaults.panelTitle.search'),
        isDirty: false,
        ...newPanelIdentity(),
        search: {
          ...initial,
          includes: [...(initial.includes ?? [])],
          excludes: [...(initial.excludes ?? [])],
        },
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('search', placement), position)
    },

    createContextReadout(workspaceId, position?, placement?) {
      const panel: PanelState = {
        id: generateId(),
        type: 'contextReadout',
        title: t('common:defaults.panelTitle.contextCapture'),
        isDirty: false,
        ...newPanelIdentity(),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('contextReadout', placement), position)
    },

    createDiffEditor(workspaceId, filePath, diffMode, position?, placement?) {
      const panelId = generateId()
      const fileName = pathDisplayName(filePath) || t('common:defaults.panelTitle.untitled')
      const panel: PanelState = {
        id: panelId,
        type: 'editor',
        title: diffMode === 'staged' ? t('common:defaults.panelTitle.stagedDiff', { fileName }) : t('common:defaults.panelTitle.workingDiff', { fileName }),
        isDirty: false, ...newPanelIdentity(),
        filePath,
        diffMode,
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('editor', placement), position)
    },

    createCanvas(workspaceId, position?, placement?) {
      const panel: PanelState = {
        id: generateId(),
        type: 'canvas',
        title: t('common:defaults.panelTitle.canvas'),
        isDirty: false, ...newPanelIdentity(),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, placement, position)
    },

    createCateAgent(workspaceId, position?, placement?) {
      // Auto-number agent panels (same scheme as terminals) so multiple agents are
      // addressable and distinct — unique across ALL windows, not just this one.
      const panel: PanelState = {
        id: generateId(),
        type: 'cateAgent',
        title: nextNumberedTitle(get, workspaceId, 'cateAgent', t('agent:name')),
        titleIsDefault: true,
        isDirty: false, ...newPanelIdentity(),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('cateAgent', placement), position)
    },

    createKanban(workspaceId, boardId?, position?, placement?) {
      const panel: PanelState = { id: generateId(), type: 'kanban', title: t('common:defaults.panelTitle.board'), isDirty: false, ...newPanelIdentity(), boardId }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('kanban', placement), position)
    },

    createMap(workspaceId, mapId?, position?, placement?) {
      const panel: PanelState = { id: generateId(), type: 'map', title: t('common:defaults.panelTitle.map'), isDirty: false, ...newPanelIdentity(), mapId }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('map', placement), position)
    },

    createArtifact(workspaceId, artifactId, position?, placement?) {
      const panel: PanelState = { id: generateId(), type: 'artifact', title: t('common:panels.artifact.label'), isDirty: false, ...newPanelIdentity(), artifactId }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('artifact', placement), position)
    },

    createExtensionPanel(workspaceId, extensionId, extensionPanelId, position?, placement?, title?, item?) {
      const panel: PanelState = {
        id: generateId(),
        type: 'extension',
        // Default to the manifest panel id; a title-resolver / setTitle reverse
        // call can replace it with the manifest's display label.
        title: title ?? extensionPanelId,
        isDirty: false, ...newPanelIdentity(),
        extensionId,
        extensionPanelId,
        ...(item?.itemId ? { extensionItemId: item.itemId } : {}),
        ...(item?.recordId ? { extensionRecordId: item.recordId } : {}),
      }
      return addAndPlacePanel(set, get, workspaceId, panel, withDefaultSize('extension', placement), position)
    },

    // --- Panel management ---

    closePanel(workspaceId, panelId) {
      const ws = get().workspaces.find((w) => w.id === workspaceId)
      const panel = ws?.panels[panelId]

      const childIds = teardownPanelFamily(
        panelId,
        panel?.type,
        'close',
        ws?.panels ?? {},
      )
      for (const id of childIds) clearActivePanelIfMatches(id)
      closeAttachedChatsForPanels(ws, [panelId, ...childIds])
      const closingAgentIds = [
        ...(panel?.type === 'cateAgent' ? [panelId] : []),
        ...[...childIds].filter((id) => ws?.panels[id]?.type === 'cateAgent'),
      ]
      releasePanelChatsToSidebar(ws?.rootPath ?? '', closingAgentIds)

      // Remove from dock/canvas first (less critical — log errors but continue).
      // resolvePanelLocation is the canonical probe (dock tree, then every canvas
      // of the workspace) shared with panelReveal — so close removes the panel from
      // exactly where reveal/focus would have found it, no parallel probe to drift.
      const dockStore = getOrCreateWorkspaceDockStore(workspaceId)
      try {
        for (const childId of childIds) {
          if (ws?.panels[childId]?.type !== 'outline') continue
          const childLocation = resolvePanelLocation(workspaceId, childId)
          if (childLocation?.kind === 'dock') {
            dockStore.getState().undockPanel(childId)
          } else if (childLocation?.kind === 'canvas') {
            const nodeId = getCanvasOpsById(childLocation.canvasPanelId)?.storeApi.getState().nodeForPanel(childId)
            if (nodeId) getNodeDockStore(childLocation.canvasPanelId, nodeId)?.getState().undockPanel(childId)
          }
        }
        const location = resolvePanelLocation(workspaceId, panelId)
        if (location?.kind === 'dock') {
          dockStore.getState().undockPanel(panelId)
        } else if (location?.kind === 'canvas') {
          getCanvasOpsById(location.canvasPanelId)?.removeNodeForPanel(panelId)
        }
      } catch (error) {
        log.error('Failed to remove panel from dock/canvas during close:', error)
      }

      // Drop the canonical active-panel pointer if it was this panel, so a closed
      // panel can't keep attracting newly-created panels or read as focused.
      clearActivePanelIfMatches(panelId)

      // Remove from workspace panels (always do this to ensure cleanup)
      set((state) => ({
        workspaces: state.workspaces.map((ws) => {
          if (ws.id !== workspaceId) return ws
          const remainingPanels = { ...ws.panels }
          delete remainingPanels[panelId]
          for (const id of childIds) delete remainingPanels[id]
          return { ...ws, panels: remainingPanels }
        }),
      }))
    },

    setPanelQuickChats(workspaceId, panelId, quickChats) {
      setPanelField(set, workspaceId, panelId, panel => ({
        ...panel, attachedChat: quickChats.length ? true : undefined, quickChats: quickChats.length ? quickChats : undefined,
      }))
    },

    setPanelAttachedChat(workspaceId, panelId) {
      setPanelField(set, workspaceId, panelId, panel => panel.attachedChat ? panel : { ...panel, attachedChat: true })
    },

    setPanelAttachedChatRatio(workspaceId, panelId, ratio) {
      setPanelField(set, workspaceId, panelId, panel =>
        panel.attachedChatRatio === ratio ? panel : { ...panel, attachedChatRatio: ratio })
    },

    updatePanelTitle(workspaceId, panelId, title) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, title, ...(panel.titleIsDefault ? { titleIsDefault: false } : {}) }))
    },

    setPanelExtensionRecord(workspaceId, panelId, recordId) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, extensionRecordId: recordId ?? undefined }))
    },

    updatePanelName(workspaceId, panelId, name) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, name }))
    },

    updatePanelWorkerIdentity(workspaceId, panelId, workerIdentity) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, workerIdentity }))
    },

    updatePanelRequestedActorName(workspaceId, panelId, name) {
      const requestedActorName = name.trim()
      setPanelField(set, workspaceId, panelId, (panel) => ({
        ...panel,
        requestedActorName: requestedActorName || undefined,
      }))
    },

    updatePanelOwner(workspaceId, panelId, owner) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, owner }))
    },

    initializePanelCreatorActorId(workspaceId, panelId, creatorActorId) {
      setPanelField(set, workspaceId, panelId, (panel) => (
        panel.creatorActorId === PANEL_CREATOR_SENTINEL
        || panel.creatorActorId === humanPanelCreatorActorId
      )
        ? { ...panel, creatorActorId }
        : panel)
    },

    updatePanelTitleFromAgent(workspaceId, panelId, title) {
      // Disambiguation needs every sibling panel's current title, so resolve the
      // final (numbered) title against the whole workspace rather than via
      // setPanelField's single-panel updater.
      set((state) => ({
        workspaces: state.workspaces.map((ws) => {
          if (ws.id !== workspaceId) return ws
          const panel = ws.panels[panelId]
          if (!panel || panel.titleUserOverridden || panel.codingAgentRun) return ws
          const final = disambiguateTitle(title, panelId, ws.panels)
          if (panel.title === final) return ws
          return { ...ws, panels: { ...ws.panels, [panelId]: { ...panel, title: final } } }
        }),
      }))
    },

    renamePanelByUser(workspaceId, panelId, title) {
      const panel = get().workspaces.find(ws => ws.id === workspaceId)?.panels[panelId]
      if (panel?.type === 'terminal') {
        const actorId = terminalActorForPanel(workspaceId, panelId)
        const next = title.trim().slice(0, 80)
        if (!next) return
        if (actorId) return window.electronAPI.actorRename(actorId, next).then(() => {
          setPanelField(set, workspaceId, panelId, panel => ({ ...panel, title: next, titleUserOverridden: true }))
        })
      }
      if (panel?.type === 'cateAgent') return renameAgentWindow(workspaceId, panelId, title)
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, title, titleUserOverridden: true, ...(panel.titleIsDefault ? { titleIsDefault: false } : {}) }))
    },

    updateBrowserActiveTabUrl(workspaceId, panelId, url) {
      setPanelField(set, workspaceId, panelId, (panel) => {
        // tabs is the sole navigation authority for browser panels — a missing
        // array here is an invariant violation. Fail loud at the cause instead
        // of writing `tabs: undefined` and crashing BrowserPanel later.
        if (!panel.tabs) {
          log.error('[panelSlice] updateBrowserActiveTabUrl: panel %s has no tabs array', panelId)
          return panel
        }
        return {
          ...panel,
          tabs: panel.tabs.map((tab) =>
            tab.id === panel.activeTabId ? { ...tab, url } : tab,
          ),
        }
      })
    },

    updatePanelTabs(workspaceId, panelId, tabs, activeTabId) {
      setPanelField(set, workspaceId, panelId, (panel) => ({
        ...panel,
        tabs,
        activeTabId,
      }))
    },

    updatePanelJar(workspaceId, panelId, jar) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, browserJar: jar }))
    },

    updatePanelProxy(workspaceId, panelId, proxyUrl) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, proxyUrl: proxyUrl || undefined }))
    },

    updatePanelFilePath(workspaceId, panelId, filePath) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, filePath }))
    },

    updatePanelSearch(workspaceId, panelId, search) {
      setPanelField(set, workspaceId, panelId, (panel) => ({
        ...panel,
        title: search.query.trim() ? t('common:defaults.panelTitle.searchQuery', { query: search.query.trim() }) : t('common:defaults.panelTitle.search'),
        search: {
          ...search,
          includes: [...(search.includes ?? [])],
          excludes: [...(search.excludes ?? [])],
        },
      }))
    },

    setPanelDirty(workspaceId, panelId, dirty) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, isDirty: dirty }))
    },

    setPanelMedia(workspaceId, panelId, patch) {
      setPanelField(set, workspaceId, panelId, panel => ({ ...panel, ...patch }))
    },

    setPanelPdfThumbnails(workspaceId, panelId, patch) {
      setPanelField(set, workspaceId, panelId, panel => ({ ...panel, ...patch }))
    },

    setPanelZoom(workspaceId, panelId, zoom) {
      const clamped = clampScale(zoom)
      setPanelField(set, workspaceId, panelId, panel => ({ ...panel, zoom: clamped === 1 ? undefined : clamped }))
    },

    setPanelMarkdownPreview(workspaceId, panelId, preview) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, markdownPreview: preview }))
    },

    setPanelUnsavedContent(workspaceId, panelId, content) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, unsavedContent: content }))
    },

    setPanelInitialChat(workspaceId, panelId, chatId) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, initialChatId: chatId }))
    },

    setPanelReopenedReadOnly(workspaceId, panelId, readOnly) {
      setPanelField(set, workspaceId, panelId, (panel) => ({ ...panel, reopenedReadOnly: readOnly || undefined }))
    },

    setPanelAgentSession(workspaceId, panelId, session) {
      setPanelField(set, workspaceId, panelId, (panel) => {
        // Stamps are re-sent on repeat hook events / fallback probes — skip the
        // no-op write so panel state (and its session.json persistence) isn't churned.
        const prev = panel.agentSession
        if (!session && !prev) return panel
        if (
          session && prev &&
          prev.agentId === session.agentId &&
          prev.sessionId === session.sessionId &&
          prev.cwd === session.cwd
        ) return panel
        return { ...panel, agentSession: session ?? undefined }
      })
    },

    setPanelCodingAgentLaunch(workspaceId, panelId, launch) {
      setPanelField(set, workspaceId, panelId, (panel) => ({
        ...panel,
        codingAgentLaunch: launch,
      }))
    },

    setPanelCodingAgentRun(workspaceId, panelId, run) {
      setPanelField(set, workspaceId, panelId, (panel) => ({
        ...panel,
        codingAgentRun: run,
      }))
    },

    addPanel(workspaceId, panel) {
      set((state) => ({
        workspaces: state.workspaces.map((ws) =>
          ws.id === workspaceId
            ? { ...ws, panels: { ...ws.panels, [panel.id]: panel } }
            : ws,
        ),
      }))
    },

    // Remove ONLY the panels[panelId] record from a workspace (mirror of
    // addPanel). Unlike removePanel, this does NOT touch dock/canvas stores or
    // active-panel tracking — detached shells own their own dock store and undock
    // there directly, so the full removePanel would target the wrong (workspace)
    // dock registry and log spurious failures.
    removePanelRecord(workspaceId, panelId) {
      set((state) => ({
        workspaces: state.workspaces.map((ws) => {
          if (ws.id !== workspaceId) return ws
          if (!(panelId in ws.panels)) return ws
          const { [panelId]: _removed, ...remainingPanels } = ws.panels
          return { ...ws, panels: remainingPanels }
        }),
      }))
    },

    closeAllPanels(wsId, restoredPanelIds, reason) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!ws) return

      // Tear down every panel's content (PTY kill, xterm disposal, listener
      // cleanup, pi sessions), and release the workspace's canvas stores since
      // their panels are about to be wiped.
      const canvasPanelIds: string[] = []
      closeAttachedChatsForPanels(ws, Object.keys(ws.panels).filter(id => !restoredPanelIds?.has(id)))
      for (const panel of Object.values(ws.panels)) {
        // A panel the rebuild shows again keeps its running terminal: a second
        // restore must never stop a joined server's terminal (Always-On Server REQ-006).
        teardownPanelContent(panel.id, panel.type, restoredPanelIds?.has(panel.id) ? 'restore' : 'close')
        if (panel.type === 'canvas') canvasPanelIds.push(panel.id)
      }
      const releasedAgents = Object.values(ws.panels)
        .filter(panel => panel.type === 'cateAgent' && !restoredPanelIds?.has(panel.id))
        .map(panel => panel.id)
      if (reason !== 'workspace' && releasedAgents.length) releasePanelChatsToSidebar(ws.rootPath, releasedAgents)

      set((state) => ({
        workspaces: state.workspaces.map((w) =>
          w.id === wsId ? { ...w, panels: {} } : w,
        ),
      }))

      for (const id of canvasPanelIds) {
        try { releaseCanvasStoreForPanel(id) } catch { /* ignore */ }
      }

      // Reset the workspace's OWN dock store so the just-cleared panel IDs don't
      // linger as orphan tabs (which render as a generic "Panel" tab), then mint a
      // fresh canvas panel for the center zone.
      getOrCreateWorkspaceDockStore(wsId).getState().restoreSnapshot(createCleanDockSnapshot())
      get().ensureCenterCanvas(wsId)
    },

    bumpReloadEpoch(wsId) {
      set((state) => ({
        reloadEpochs: { ...state.reloadEpochs, [wsId]: (state.reloadEpochs[wsId] ?? 0) + 1 },
      }))
    },

    clearCanvas(wsId, canvasPanelId) {
      const ops = ensureCanvasOpsForPanel(canvasPanelId)
      const storeApi = ops.storeApi
      const state = storeApi.getState()
      const panelIds = new Set<string>()
      for (const node of Object.values(state.nodes)) {
        collectPanelIds(getNodeDockLayout(canvasPanelId, node.id), panelIds)
      }
      if (panelIds.size === 0) return

      // Empty the canvas store in one synchronous step (no per-node exit
      // animation, which would otherwise leave the old nodes mid-transition).
      storeApi.getState().loadWorkspaceCanvas({}, state.viewportOffset, state.zoomLevel)

      // Tear down each node panel's content and drop the now-orphaned records.
      const ws = get().workspaces.find((w) => w.id === wsId)
      closeAttachedChatsForPanels(ws, panelIds)
      for (const pid of panelIds) {
        teardownPanelContent(pid, ws?.panels[pid]?.type, 'close')
      }
      releasePanelChatsToSidebar(
        ws?.rootPath ?? '',
        [...panelIds].filter((pid) => ws?.panels[pid]?.type === 'cateAgent'),
      )
      set((s) => ({
        workspaces: s.workspaces.map((w) => {
          if (w.id !== wsId) return w
          const panels = { ...w.panels }
          for (const pid of panelIds) delete panels[pid]
          return { ...w, panels }
        }),
      }))
    },
  }
}
