import { englishT } from '../../../shared/i18n'
// =============================================================================
// terminalDriver — renderer executor for the `cate.terminal.*` reverse API.
//
// The main process forwards a caller's `cate.terminal.*` call to the window that
// owns the target terminal panel; useCateHostActionResponder hands it here. We
// resolve WHICH terminal panel the call targets, then read its xterm buffer or
// write to its PTY through the terminalRegistry — the registry entry already
// carries the live Terminal (for reads) and its ptyId (for writes), decoupled
// from panel mount, so no extra per-panel registration is needed.
//
// Target resolution (see resolveTargetPanelId):
//   - explicit args.panelId — must be a terminal panel in THIS window's store
//   - `read` only: the focused panel, when it is a terminal. There is NO
//     first-terminal fallback (too ambiguous), and `type`/`press` never resolve
//     implicitly — a misresolved read is noise, a misresolved keystroke
//     executes in the wrong shell.
//
// SECURITY NOTE: `type` writes to the PTY exactly like user keystrokes
// (window.electronAPI.terminalWrite — the same path terminal.onData uses) but
// never appends a newline, so text lands in the input line without executing.
// Input additionally requires the cliTerminalInputEnabled setting, enforced
// main-side before the call ever reaches this driver.
// =============================================================================

import { useAppStore } from '../../stores/appStore'
import { getEntry } from './registryState'
import { readTerminalBuffer } from './terminalBuffer'
import { placementBesideTab, resolvePanelLocation } from '../workspace/canvasAccess'
import { useStatusStore } from '../../stores/statusStore'
import { matchAgentProcess } from '../../../shared/agents'
import type { PanelPlacement } from '../../stores/appStore'
import { sequenceForKey } from '../../../shared/terminalKeys'

export type TerminalOutcome = { ok: true; result?: unknown } | { ok: false; error: string }

/** Submit one complete prompt with xterm's bracketed-paste framing, then Enter.
 * Both writes go straight to the PTY, in order. `terminal.paste()` is the human
 * input path: it waits for a panel-control transfer before writing, so the
 * trailing Enter overtook the text and the prompt was never submitted. */
export async function submitTerminalText(panelId: string, text: string): Promise<boolean> {
  const entry = getEntry(panelId)
  if (!entry?.ptyId || entry.alive === false) return false
  try {
    // The framing xterm's own paste applies: newlines become CR, and the text is
    // bracketed only when the program in the terminal asked for bracketed paste.
    const body = text.replace(/\r?\n/g, '\r')
    const payload = entry.terminal.modes.bracketedPasteMode
      ? `\x1b[200~${body.replaceAll('\x1b[201~', '')}\x1b[201~`
      : body
    await window.electronAPI.terminalWrite(entry.ptyId, payload)
    await window.electronAPI.terminalWrite(entry.ptyId, '\r')
    return true
  } catch {
    return false
  }
}

/** Resolve which terminal panel a call targets. `allowFocused` is true only for
 *  `read` — input verbs must address their target explicitly. */
function resolveTargetPanelId(
  workspaceId: string,
  args: Record<string, unknown>,
  _allowFocused: boolean,
): { panelId: string } | { error: string } {
  const ws = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  const explicit = typeof args.panelId === 'string' ? args.panelId : undefined
  if (explicit) {
    const panel = ws?.panels?.[explicit]
    // Mirror browserDriver: a panel detached into another window is absent from
    // this store, so we can't drive it here. Reject rather than lie.
    if (!panel || panel.type !== 'terminal') return { error: 'terminal-not-found' }
    return { panelId: explicit }
  }
  return { error: englishT('panels:terminalDriver.noClaim') }
}

// --- press key map: shared with main, which types into a terminal with no
// window (src/shared/terminalKeys.ts).
export { sequenceForKey } from '../../../shared/terminalKeys'

// --- read --------------------------------------------------------------------

// --- Entry point -------------------------------------------------------------

/** Execute one `cate.terminal.*` method. `method` keeps its full
 *  `cate.terminal.` prefix (as it arrives at the responder). Always resolves
 *  (never throws). */
export async function handleTerminalMethod(
  workspaceId: string,
  method: string,
  args: Record<string, unknown>,
): Promise<TerminalOutcome> {
  const name = method.slice('cate.terminal.'.length)
  if (name === 'spawn') {
    const app = useAppStore.getState()
    const requestedActorName = typeof args.agentName === 'string' ? args.agentName.trim() : ''
    const placementGroupId = typeof args.placementGroupId === 'string' ? args.placementGroupId : undefined
    const panels = app.workspaces.find((workspace) => workspace.id === workspaceId)?.panels ?? {}
    const caller = placementGroupId
      ? panels[placementGroupId] ?? Object.values(panels).find((panel) => panel.placementGroupId === placementGroupId)
      : undefined
    const location = caller ? resolvePanelLocation(workspaceId, caller.id) : null
    const placement: PanelPlacement = location?.kind === 'canvas'
      ? { target: 'canvas', focus: false, placementBatch: args.placementBatch as { id: string; index: number } | undefined, placementGroupId, canvasPanelId: location.canvasPanelId }
      : location?.kind === 'dock' && caller
        ? placementBesideTab(workspaceId, caller.id, false) ?? { target: 'auto', focus: false }
        : { target: 'auto', focus: false }
    const panelId = app.createTerminal(
      workspaceId,
      undefined,
      undefined,
      placement,
      undefined,
      undefined,
      requestedActorName || undefined,
      true,
    )
    if (typeof args.creatorActorId === 'string') {
      app.initializePanelCreatorActorId(workspaceId, panelId, args.creatorActorId)
    }
    const requestedPanelName = typeof args.name === 'string' ? args.name.trim() : ''
    if (requestedPanelName) app.updatePanelName(workspaceId, panelId, requestedPanelName)
    return { ok: true, result: { panelId } }
  }
  if (name !== 'read' && name !== 'type' && name !== 'press') {
    return { ok: false, error: 'unsupported' }
  }

  const target = resolveTargetPanelId(workspaceId, args, name === 'read')
  if ('error' in target) return { ok: false, error: target.error }
  const entry = getEntry(target.panelId)
  if (!entry) return { ok: false, error: 'terminal-not-ready' }

  if (name === 'read') {
    const screen = readTerminalBuffer(entry.terminal)
    const status = entry.ptyId ? useStatusStore.getState().workspaces[workspaceId]?.terminals[entry.ptyId] : undefined
    const foregroundApp = status?.agentPresent && status.agentName
      ? status.agentName
      : status?.activity.type === 'running'
        ? matchAgentProcess(status.activity.processName ?? '') ?? status.activity.processName ?? null
        : null
    return { ok: true, result: { panelId: target.panelId, foregroundApp, ...screen } }
  }

  if (!entry.ptyId || entry.alive === false) return { ok: false, error: 'terminal-not-ready' }

  let data: string
  if (name === 'type') {
    if (typeof args.text !== 'string' || args.text === '') return { ok: false, error: 'text-required' }
    data = args.text
  } else {
    const seq = typeof args.key === 'string' ? sequenceForKey(args.key) : null
    if (seq === null) return { ok: false, error: 'unsupported-key' }
    data = seq
  }

  try {
    // The exact write path user keystrokes take (terminalLifecycle's onData).
    await window.electronAPI.terminalWrite(entry.ptyId, data)
    return { ok: true }
  } catch {
    return { ok: false, error: 'terminal-not-ready' }
  }
}
