import { showResource } from '../shared/showResource'
import { englishT } from '../../shared/i18n'
// =============================================================================
// useCateHostActionResponder — renderer side of the extension "reverse API".
//
// Extensions ask Cate to do things (open a file, create a panel, retitle a
// panel) through their preload's cate.* bridge. Those calls are forwarded by
// the main process to the renderer over CATE_HOST_ACTION; this hook is the
// single subscriber that executes them against the app store and replies with
// the outcome over CATE_HOST_ACTION_REPLY.
//
// Mounted once from the top-level workspace shell (MainApp). Whatever workspace
// the extension targets is honored verbatim — the payload carries workspaceId.
// =============================================================================

import { useEffect } from 'react'
import log from '../lib/logger'
import { useAppStore } from '../stores/appStore'
import { getActivePanelId } from '../lib/activePanel'
import { PANEL_REGISTRY } from '../panels/registry'
import { getDocumentType, openFileAsPanel } from '../lib/fs/fileRouting'
import { findFilePanel } from '../lib/fs/filePanelLookup'
import { pulseResourcePanel, requestDocumentPage } from '../lib/workspace/resourceOpen'
import { getEditorSnapshotForPanel } from '../lib/editor/activeEditorRegistry'
import { requestPanelJump } from '../lib/editor/panelJump'
import { revealPanel } from '../lib/workspace/panelReveal'
import { placementForBackgroundPanel } from '../lib/workspace/canvasAccess'
import { setPendingReveal } from '../lib/editor/editorReveal'
import { toggleEditorOutline } from '../lib/editor/toggleEditorOutline'
import { closePanelWithConfirm } from '../lib/closePanelWithConfirm'
import { resolveWorkspacePath } from '../lib/workspace/workspacePath'
import { parseLocator } from '../../shared/runtimeLocator'
import { handleBrowserMethod } from '../lib/browser/browserDriver'
import { browserCreationPlacement } from '../lib/browser/browserCreationPlacement'
import { handleTerminalMethod } from '../lib/terminal/terminalDriver'
import { handleMediaMethod, chatIdForActor } from '../media/mediaHostMethods'
import { handleDocumentMethod } from '../document/documentHostMethods'
import { isPresentationFile } from '../lib/fs/presentationFiles'
import { PPTX_USE_PDF_MESSAGE } from '../../shared/presentationFiles'
import { terminalRegistry } from '../lib/terminal/terminalRegistry'
import { useStatusStore } from '../stores/statusStore'
import { matchAgentProcess } from '../../shared/agents'
import { createWorkerPanel, updateWorkerIdentity } from '../lib/agent/teamWorkerPanel'
import { handleCodingAgentMethod } from '../lib/agent/codingAgentDriver'
import { browserPanelUrl, isStartPageUrl, type ActorAttribution, type PanelType, type Point } from '../../shared/types'
import type { PanelPlacement } from '../stores/appStore'
import { capture as captureContext } from '../context/capture'
import { liveReads } from '../context/liveReads'
import { workerPanelIdentity } from '../../shared/workerPanelIdentity'
import { useTeamStore } from '../stores/teamStore'
import { useChatsStore } from '../stores/chatsStore'
import { openArtifact } from '../artifacts/openArtifact'
import { openPanelLink } from '../lib/editor/openPanelLink'
import { fitShownPanel } from '../lib/workspace/fitShownPanel'
import { FLUSH_WINDOW_PANEL_REPORT, OFFER_PANEL_ACTION } from '../../shared/ipc-channels'
import { flushWindowPanelReport } from '../lib/workspace/windowPanelSync'
import { interactingResourcePanel, offerPanelAction } from '../shared/PanelUpdateNotice'
import { drawAgentCommand } from '../lib/workspace/liveLayout'

// Host-API panel creation (CLI + extensions) is always non-interactive: callers
// may add panels but must not open the placement picker, switch tabs, change
// selection/focus, or move the user's camera. An explicitly sized browser
// can frame its new node without focusing it. An explicit { position } still
// chooses the canvas point while preserving those background semantics.
function placementFromArgs(workspaceId: string, args: Record<string, unknown>): PanelPlacement | undefined {
  const placementGroupId = typeof args.placementGroupId === 'string' && args.placementGroupId
    ? args.placementGroupId
    : undefined
  const p = args.position
  if (p && typeof p === 'object' && typeof (p as Point).x === 'number' && typeof (p as Point).y === 'number') {
    const placement = placementForBackgroundPanel(workspaceId, placementGroupId)
    // A canvas point only means something on a canvas.
    return placement.target === 'canvas' ? { ...placement, position: p as Point } : placement
  }
  return placementForBackgroundPanel(workspaceId, placementGroupId)
}

interface HostActionPayload {
  requestId: string
  workspaceId: string
  panelId: string
  extensionId: string
  method: string
  args: unknown
  actor?: ActorAttribution
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export function useCateHostActionResponder(
  panelInWindow?: (panelId: string) => boolean,
): void {
  useEffect(() => {
  async function answerHostAction(payload: HostActionPayload): Promise<void> {
      const { requestId, workspaceId, method } = payload
      const args = asRecord(payload.args)
      const reply = (ok: boolean, extra?: { result?: unknown; error?: string }) =>
        window.electronAPI.cateHostActionReply({ requestId, ok, ...extra })

      try {
        const addressedPanelId = typeof args.panelId === 'string' ? args.panelId : undefined
        const createsPanel = (method === 'cate.browser.open' && args.newPanel === true)
          || method === 'cate.terminal.spawn'
          || method === 'cate.canvas.createPanel'
          || method === 'cate.team.createWorkerPanel'
        if (panelInWindow && addressedPanelId && !createsPanel && !panelInWindow(addressedPanelId)) {
          return reply(false, { error: 'panel-not-in-window' })
        }
        // Browser-control surface (cate.browser.*) is executed by the browser
        // driver, which resolves the target browser panel and drives its live
        // <webview>. Delegating here keeps this switch focused on store mutations.
        if (method.startsWith('cate.browser.')) {
          const outcome = payload.actor
            ? await handleBrowserMethod(workspaceId, method, args, payload.actor)
            : await handleBrowserMethod(workspaceId, method, args)
          return outcome.ok
            ? reply(true, outcome.result !== undefined ? { result: outcome.result } : undefined)
            : reply(false, { error: outcome.error })
        }

        // Terminal-control surface (cate.terminal.*): the terminal driver
        // resolves the target terminal panel and reads its xterm buffer /
        // writes to its PTY via the terminalRegistry.
        if (method.startsWith('cate.terminal.')) {
          const outcome = await handleTerminalMethod(workspaceId, method, args)
          return outcome.ok
            ? reply(true, outcome.result !== undefined ? { result: outcome.result } : undefined)
            : reply(false, { error: outcome.error })
        }

        // Media (Video Support REQ-017): open, control, range playback and
        // state of the document panel's player.
        if (method.startsWith('cate.media.')) {
          const outcome = await handleMediaMethod(workspaceId, method, args)
          return outcome.ok
            ? reply(true, { result: outcome.result })
            : reply(false, { error: outcome.error })
        }

        // PPTX Presentations REQ-016 (reload) and REQ-008 AC4 (the calling chat).
        if (method.startsWith('cate.document.') || method === 'cate.pptx.chatOf') {
          const outcome = await handleDocumentMethod(workspaceId, method, args, { chatIdForActor })
          return outcome.ok ? reply(true, { result: outcome.result }) : reply(false, { error: outcome.error })
        }

        if (method.startsWith('cate.codingAgent.')) {
          const outcome = await handleCodingAgentMethod(workspaceId, payload.panelId, method, args)
          return outcome.ok
            ? reply(true, { result: outcome.result })
            : reply(false, { error: outcome.error })
        }

        switch (method) {
          case OFFER_PANEL_ACTION: {
            const { token, kind } = args
            const panelId = addressedPanelId ?? interactingResourcePanel(payload.extensionId || undefined, true, typeof args.itemId === 'string' ? args.itemId : undefined)
            if (panelId && typeof token === 'string' && (kind === 'update' || kind === 'reveal')) {
              offerPanelAction(panelId, kind, async () => {
                if (!await window.electronAPI.applyPanelAction(token, panelId)) throw new Error()
                return true
              })
              return reply(true, { result: { panelId } })
            }
            return reply(true, { result: { panelId: null } })
          }
          case FLUSH_WINDOW_PANEL_REPORT:
            await flushWindowPanelReport()
            return reply(true, { result: { ok: true } })

          case 'cate.show': {
            if ((args.kind === 'panel' || args.kind === 'terminal' || args.kind === 'browser') && typeof args.panelId === 'string') {
              const shown = await revealPanel(workspaceId, args.panelId, { retry: true })
              if (shown) fitShownPanel(workspaceId, args.panelId)
              const targetShown = shown && (args.kind === 'terminal' && typeof args.itemId === 'string' ? terminalRegistry.findNext(args.panelId, args.itemId) : args.kind === 'browser' || !args.itemId)
              return reply(true, { result: { ok: shown, panelId: args.panelId, panelShown: shown, targetShown,
                ...(args.itemId && !targetShown ? { note: englishT('panels:hostPanelActions.itemNotRevealed') } : {}) } })
            }
            if (args.kind === 'artifact' && typeof args.id === 'string') {
              const targetPanelId = await openArtifact(workspaceId, args.id, payload.panelId)
              const shown = targetPanelId ? await revealPanel(workspaceId, targetPanelId, { retry: true }) : false
              if (shown && targetPanelId) fitShownPanel(workspaceId, targetPanelId)
              return reply(true, { result: { ok: shown, panelId: targetPanelId, panelShown: shown, targetShown: shown } })
            }
            const kind = args.kind === 'board' || args.kind === 'map' ? args.kind : undefined
            const id = typeof args.id === 'string' ? args.id : ''
            const itemId = typeof args.itemId === 'string' ? args.itemId : undefined
            if (!kind || !id) return reply(false, { error: englishT('panels:hostPanelActions.invalidShowTarget') })
            const result = await showResource(workspaceId, kind, id, itemId, typeof args.panelId === 'string' ? args.panelId : undefined)
            return result ? reply(true, { result }) : reply(false, { error: 'target-not-found' })
          }
          case 'cate.context.get': {
            // Context Service REQ-030 AC3: `cate context --live` runs the same
            // pipeline as the hotkey (same contributors, same assembler) in this
            // window and returns the envelope; nothing is held or shown.
            const record = await captureContext('live', liveReads())
            return reply(true, { result: record.envelope })
          }
          // A link the user clicked in an extension panel (main has already
          // shown in-app `cooperate:` links and put the home folder into `~`).
          case 'cate.links.open': {
            const opened = await openPanelLink(workspaceId, args.href, payload.panelId)
            return reply(true, { result: opened })
          }

          case 'cate.editor.openFile': {
            const filePath = typeof args.path === 'string' ? args.path : undefined
            if (!filePath) return reply(false, { error: englishT('panels:hostPanelActions.pathRequired') })
            // PPTX Presentations REQ-014: the agent never opens a deck in an app (it would lock the deck).
            if (isPresentationFile(filePath)) return reply(false, { error: englishT('panels:hostPanelActions.pptxUsePdf', { detail: String(PPTX_USE_PDF_MESSAGE) }) })
            // Confine the target to the workspace root — reject any path that
            // escapes it (absolute or traversal).
            const resolved = resolveWorkspacePath(workspaceId, filePath)
            if (!resolved) return reply(false, { error: englishT('panels:hostPanelActions.pathOutsideWorkspace') })
            // Reject a nonexistent target instead of opening a healthy-looking
            // panel on it — that silence hides typos from agent callers. (This
            // verb opens existing files; it has no new-file semantics.)
            try {
              const stat = await window.electronAPI.fsStat(resolved, workspaceId)
              if (stat.isDirectory) return reply(false, { error: englishT('panels:hostPanelActions.pathIsDirectory') })
            } catch {
              return reply(false, { error: 'file-not-found' })
            }
            // --preview renders Markdown instead of showing its source.
            const preview = args.preview === true && /\.mdx?$/i.test(resolved)
            const existingId = findFilePanel(workspaceId, resolved)
            const workspace = useAppStore.getState().workspaces.find(w => w.id === workspaceId)
            const existing = existingId ? workspace?.panels[existingId] : undefined
            // Ask main to forward to the owning window before touching its state.
            if (existingId && !existing) return reply(true, { result: { redirectPanelId: existingId } })
            const newPanelId = existingId ?? openFileAsPanel(
              workspaceId,
              resolved,
              undefined,
              placementFromArgs(workspaceId, args),
              ...(typeof args.page === 'number' ? [args.page] : preview ? [undefined] : []),
              ...(preview ? [{ markdownPreview: true }] : []),
            )
            if (!newPanelId) return reply(false, { error: englishT('panels:hostPanelActions.openFailed') })
            // A new panel records the opening agent as its creator (as
            // canvas.createPanel does); a revealed existing panel keeps its own.
            const creatorActorId = typeof args.creatorActorId === 'string' ? args.creatorActorId : undefined
            if (!existing && creatorActorId) {
              useAppStore.getState().initializePanelCreatorActorId(workspaceId, newPanelId, creatorActorId)
            }
            if (existing) {
              pulseResourcePanel(newPanelId)
              if (preview) useAppStore.getState().setPanelMarkdownPreview(workspaceId, newPanelId, true)
              // Like a fresh open, a PDF with no page goes to page 1.
              if (getDocumentType(resolved) === 'pdf') requestDocumentPage(newPanelId, typeof args.page === 'number' ? args.page : 1)
            }
            // Ensure the outline exists; opening twice must not close it.
            const hasOutline = workspace?.panels[newPanelId]?.outlineOpen
            if (args.outline === true && !getDocumentType(resolved) && !hasOutline) toggleEditorOutline(workspaceId, newPanelId)
            // Honor an optional { line } (and column) by stashing a one-shot
            // editor reveal — the SAME path search results and terminal file
            // links use, consumed by EditorPanel once Monaco mounts.
            const line = typeof args.line === 'number' ? args.line : undefined
            if (line !== undefined) {
              const column = typeof args.column === 'number' ? args.column : undefined
              const editor = existing && !preview && !existing.markdownPreview ? getEditorSnapshotForPanel(workspaceId, newPanelId).editor : null
              if (editor) {
                editor.revealLineInCenter(line)
                editor.setPosition({ lineNumber: line, column: column ?? 1 })
              } else if (existing && (preview || existing.markdownPreview)) requestPanelJump(newPanelId, { line })
              else setPendingReveal(newPanelId, { line, ...(column !== undefined ? { column } : {}), ...(existing ? { focus: false } : {}) })
            }
            // `created` tells main this open made a new panel (claimed for the
            // calling agent); a revealed existing panel is never marked.
            return reply(true, { result: { panelId: newPanelId, filePath: resolved, type: getDocumentType(resolved) ? 'document' : 'editor', ...(existing ? {} : { created: true }) } })
          }

          case 'cate.team.updateWorkerIdentity': {
            updateWorkerIdentity(workspaceId, args)
            return reply(true)
          }

          case 'cate.team.createWorkerPanel': {
            return reply(true, { result: await createWorkerPanel(workspaceId, args) })
          }

          case 'cate.canvas.createPanel': {
            const type = typeof args.type === 'string' ? (args.type as PanelType) : undefined
            if (!type || !PANEL_REGISTRY[type]) return reply(false, { error: englishT('panels:hostPanelActions.unknownPanel') })
            let placement = placementFromArgs(workspaceId, args)
            if (type === 'browser' && args.size !== undefined) {
              const creation = browserCreationPlacement(workspaceId, placement, args.size)
              if ('error' in creation) return reply(false, { error: creation.error })
              placement = creation.placement
            }
            let newPanelId: string | null
            if (type === 'extension') {
              const extId = typeof args.extensionId === 'string' ? args.extensionId : payload.extensionId
              const extPanelId = typeof args.extensionPanelId === 'string' ? args.extensionPanelId : undefined
              if (!extPanelId) return reply(false, { error: englishT('panels:hostPanelActions.extensionPanelId') })
              newPanelId = useAppStore.getState().createExtensionPanel(workspaceId, extId, extPanelId, undefined, placement)
            } else {
              let filePath: string | undefined
              if (typeof args.filePath === 'string') {
                const resolved = resolveWorkspacePath(workspaceId, args.filePath)
                if (!resolved) return reply(false, { error: englishT('panels:hostPanelActions.pathOutsideWorkspace') })
                filePath = resolved
              }
              newPanelId = PANEL_REGISTRY[type].create({
                workspaceId,
                placement,
                filePath,
                url: typeof args.url === 'string' ? args.url : undefined,
                // Every route into this responder is a cate.* call, so a
                // browser panel created here is agent-opened and belongs in
                // the research jar (REQ-027). Hard-coded, never read from
                // `args`: an agent must not be able to pick its own jar
                // (REQ-028).
                jar: 'research',
              })
            }
            if (!newPanelId) return reply(false, { error: englishT('panels:hostPanelActions.createFailed') })
            const creatorActorId = typeof args.creatorActorId === 'string' ? args.creatorActorId : undefined
            if (creatorActorId) {
              useAppStore.getState().initializePanelCreatorActorId(workspaceId, newPanelId, creatorActorId)
            }
            // `panel create --name`: the registered name main checked and holds for it.
            const name = typeof args.name === 'string' ? args.name.trim() : ''
            if (name) useAppStore.getState().updatePanelName(workspaceId, newPanelId, name)
            return reply(true, { result: { panelId: newPanelId, ...(name ? { panelName: name } : {}) } })
          }

          case 'cate.panel.list': {
            // THE enumeration surface — there is no per-type list (no
            // browser.list); browser panels carry their url here instead.
            // Same single-window scope as setTitle: panels detached into other
            // windows are absent from this store and thus from this list.
            const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
            const active = getActivePanelId()
            const panels = Object.values(ws?.panels ?? {})
              .filter((panel) => !panelInWindow || panelInWindow(panel.id))
              .map((p) => ({
              panelId: p.id,
              type: p.type,
              title: p.title,
              name: p.name,
              ...(p.type === 'terminal' ? { foregroundApp: (() => {
                const ptyId = terminalRegistry.ptyIdForPanel(p.id)
                const status = ptyId ? useStatusStore.getState().workspaces[workspaceId]?.terminals[ptyId] : undefined
                return status?.agentPresent && status.agentName ? status.agentName
                  : status?.activity.type === 'running' ? matchAgentProcess(status.activity.processName ?? '') ?? status.activity.processName ?? null : null
              })() } : {}),
              workerIdentity: workerPanelIdentity(p, workspaceId, ws ? useChatsStore.getState().getChats(ws.rootPath) : [], useTeamStore.getState().workspaces[workspaceId]?.roots ?? []),
              owner: p.owner,
              creatorActorId: p.creatorActorId,
              browserJar: p.browserJar,
              focused: p.id === active,
              // Hand back the bare runtime path, matching workspace.get.
              ...(p.filePath ? { filePath: parseLocator(p.filePath).path } : {}),
              ...(p.type === 'browser'
                ? { url: isStartPageUrl(browserPanelUrl(p)) ? '' : (browserPanelUrl(p) ?? '') }
                : {}),
              // Main turns the item id into `item: { id, name, kind }` (or null).
              ...(p.type === 'extension' ? { extensionId: p.extensionId ?? null, extensionItemId: p.extensionItemId ?? null } : {}),
            }))
            return reply(true, { result: panels })
          }

          case 'cate.panel.focus': {
            const targetPanelId = typeof args.panelId === 'string' ? args.panelId : undefined
            if (!targetPanelId) return reply(false, { error: englishT('panels:hostPanelActions.panelIdRequired') })
            const panel = useAppStore
              .getState()
              .workspaces.find((w) => w.id === workspaceId)?.panels?.[targetPanelId]
            if (!panel) return reply(false, { error: 'panel-not-in-window' })
            const revealed = await revealPanel(workspaceId, targetPanelId)
            if (!revealed) return reply(false, { error: 'panel-not-revealable' })
            return reply(true)
          }

          case 'cate.panel.close': {
            const targetPanelId = typeof args.panelId === 'string' ? args.panelId : payload.panelId
            if (!targetPanelId) return reply(false, { error: englishT('panels:hostPanelActions.panelIdRequired') })
            const panel = useAppStore
              .getState()
              .workspaces.find((w) => w.id === workspaceId)?.panels?.[targetPanelId]
            if (!panel) return reply(false, { error: 'panel-not-in-window' })
            let closeError = 'close-cancelled'
            const validateClose = args.validateClose === true ? async (panelIds: string[]) => {
              const result = await window.electronAPI.cateValidatePanelClose(requestId, panelIds)
              if (!result.ok) closeError = result.error ?? 'close-denied'
              return result.ok
            } : undefined
            const closed = await closePanelWithConfirm(workspaceId, targetPanelId, { actor: 'agent', validateClose })
            return closed ? reply(true) : reply(false, { error: closeError })
          }

          case 'cate.panel.setTitle': {
            const title = typeof args.title === 'string' ? args.title : undefined
            const targetPanelId = typeof args.panelId === 'string' ? args.panelId : payload.panelId
            if (!title) return reply(false, { error: englishT('panels:hostPanelActions.titleRequired') })
            // This responder mutates ONLY this window's app store. A panel that was
            // detached into a separate dock/panel window is no longer in this store,
            // so updatePanelTitle would silently no-op — don't tell the extension the
            // (non-)op succeeded. Reject instead of reporting a lie. (Full
            // cross-window routing is a larger change.)
            const panelInWindow = useAppStore
              .getState()
              .workspaces.find((w) => w.id === workspaceId)?.panels?.[targetPanelId]
            if (!panelInWindow) return reply(false, { error: 'panel-not-in-window' })
            useAppStore.getState().updatePanelTitle(workspaceId, targetPanelId, title)
            return reply(true)
          }

          case 'cate.panel.rename': {
            const name = typeof args.name === 'string' ? args.name.trim() : ''
            const targetPanelId = typeof args.panelId === 'string' ? args.panelId : undefined
            if (!name || !targetPanelId) return reply(false, { result: { ok: false, code: 'bad-args', message: englishT('panels:hostPanelActions.renameArgs') } })
            const panelInWindow = useAppStore.getState().workspaces
              .find((w) => w.id === workspaceId)?.panels?.[targetPanelId]
            if (!panelInWindow) return reply(false, { result: { ok: false, code: 'no-such-panel', message: englishT('panels:hostPanelActions.panelMissing') } })
            useAppStore.getState().updatePanelName(workspaceId, targetPanelId, name)
            return reply(true, { result: { ok: true, panelId: targetPanelId, panelName: name } })
          }

          case 'cate.panel.updateOwner': {
            const targetPanelId = typeof args.panelId === 'string' ? args.panelId : undefined
            const owner = typeof args.owner === 'string' ? args.owner : args.owner === null ? null : undefined
            if (!targetPanelId || owner === undefined) return reply(false, { result: { ok: false, code: 'bad-args', message: englishT('panels:hostPanelActions.ownerArgs') } })
            const panelInWindow = useAppStore.getState().workspaces
              .find((w) => w.id === workspaceId)?.panels?.[targetPanelId]
            if (!panelInWindow) return reply(false, { result: { ok: false, code: 'no-such-panel', message: englishT('panels:hostPanelActions.panelMissing') } })
            useAppStore.getState().updatePanelOwner(workspaceId, targetPanelId, owner)
            return reply(true, { result: { ok: true } })
          }

          default:
            return reply(false, { error: 'unsupported' })
        }
      } catch (err) {
        log.warn('[cateHost] action failed:', method, err)
        return reply(false, { error: err instanceof Error ? err.message : 'error' })
      }
  }

    return window.electronAPI.onCateHostAction(async (payload: HostActionPayload) => {
      // What this command draws is the agent's work, sent as such even while another
      // screen is in control (Always-On Server REQ-020 AC4).
      const drawn = drawAgentCommand(payload.workspaceId)
      try { await answerHostAction(payload) } finally { drawn() }
    })
  }, [panelInWindow])
}
