// =============================================================================
// terminalLifecycle — terminal creation, reconnect, disposal, and the shared
// xterm construction + listener wiring. Operates on the registryState maps;
// setPtyForPanel stays the single bimap writer (release/dispose delete from
// ptyToPanel directly, as before).
// =============================================================================

import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { WebglAddon } from '@xterm/addon-webgl'
import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { WebLinksAddon } from '@xterm/addon-web-links'
import log from '../logger'
import { errorMessage } from '../errorMessage'
import { t } from '../../../shared/i18n'
import {
  registry,
  ptyToPanel,
  pendingTerminalStarts,
  releasedForRestore,
  failures,
  setPtyForPanel,
  notifyFailure,
  notifyEnded,
  type RegistryEntry,
} from './registryState'
import {
  getTerminalFontFamily,
  getTerminalBaseFontSize,
  getScrollback,
  getScrollSensitivity,
  getContrastRatio,
  getOptionIsMeta,
  effectiveCursorBlink,
} from './terminalSettings'
import { createTerminalLinkHandler, makeTerminalKeyEventHandler } from './terminalInput'
import { copyTerminalClipboard, pasteTerminalClipboard } from './terminalClipboard'
import { registerOsc52ClipboardHandler } from './terminalOsc52Clipboard'
import { createFileLinkProvider, resolveLinkRoot } from './terminalFileLinkProvider'
import { clearWebglDisabled, releaseWebglGrant } from './terminalDom'
import { getActiveTheme } from '../themeManager'
import { mergeThemeApp } from '../../../shared/themeResolution'
import { useStatusStore } from '../../stores/statusStore'
import { awaitWorkspaceSync, useAppStore } from '../../stores/appStore'
import { flushWindowPanelReport } from '../workspace/windowPanelReport'
import { replayTerminalLog } from '../workspace/session'
import type { CodingAgentLaunch } from '../../../shared/codingAgentRuns'
import { takeOverPanel } from '../takeOver'
import { wireHumanTerminalInput } from './terminalHumanInput'
import { noteAgentInputSubmitted } from '../agent/agentScreenDetector'
import { isRemoteRuntimeConnection, runtimeConnectionLabel } from '../../../shared/runtimeConnection'

interface CreateOpts {
  workspaceId: string
  cwd?: string
  initialInput?: string
  codingAgentLaunch?: CodingAgentLaunch
  placementGroupId?: string
  callerActorId?: string
  requestedActorName?: string
  spawnedAgent?: boolean
  /** Terminal session-restore: a full agent resume command (e.g.
   *  `claude --resume <id>`) typed into the fresh shell right after spawn, via
   *  the real PTY input path. One-shot per fresh PTY; the persisted stamp is
   *  retained until agent evidence replaces or clears it. */
  resumeCommand?: string
}

// A freshly-spawned shell that exits cleanly (code 0) within this window WITHOUT
// ever producing output never became an interactive session — almost always the
// user's shell startup files exiting, or a PTY that couldn't be allocated. A bare
// "[Process exited with code 0]" leaves the user with nothing to act on (see #401),
// so we print a hint pointing at the usual causes. Generous threshold: a real
// interactive shell prints its prompt within a few ms, so anything sub-second with
// zero bytes is the failure mode, not a session the user closed.
const INSTANT_EXIT_THRESHOLD_MS = 1000
const instantExitHint = (): string => `\x1b[33m${t('panels:terminal.notice.instantExit')}\x1b[0m\r\n`

// ---------------------------------------------------------------------------
// Shared terminal construction + listener wiring
//
// getOrCreate() (fresh spawn) and reconnectTerminal() (cross-window transfer)
// build a byte-identical xterm Terminal + addon stack and register the same six
// listeners. These helpers are the single source of that, so the two paths
// can't drift. Path-specific differences (ptyId timing, entry shape, scrollback
// replay vs deferred finalizeReconnect) stay in each caller.
// ---------------------------------------------------------------------------

/** What a freshly-built terminal exposes to its caller. The file-link
 *  disposable has already been pushed onto `cleanupListeners`. */
interface ConfiguredTerminal {
  terminal: Terminal
  fitAddon: FitAddon
  searchAddon: SearchAddon
  serializeAddon: SerializeAddon
  webglAddon: WebglAddon | null
  cleanupListeners: Array<() => void>
}

/**
 * Create an xterm Terminal with the canonical config, load the Fit/Search/
 * WebLinks addons + the file-path link provider, and return the live handles.
 *
 * terminal.open() is intentionally NOT called here — attach() opens the
 * terminal directly into its real container the first time it runs. Opening
 * into a temp div and reparenting worked on Electron 33 but breaks on Electron
 * 41 (the WebGL2 context created against the detached canvas never paints,
 * leaving an all-white terminal). terminal.write() before open() is fine: xterm
 * buffers writes until the renderer is initialized. So webglAddon starts null.
 */
export function createAndConfigureXtermTerminal(opts: CreateOpts): ConfiguredTerminal {
  const cleanupListeners: Array<() => void> = []

  const terminal = new Terminal({
    theme: getActiveTheme().terminal,
    fontFamily: getTerminalFontFamily(),
    fontSize: getTerminalBaseFontSize(),
    cursorBlink: effectiveCursorBlink(),
    allowProposedApi: true,
    scrollback: getScrollback(),
    scrollSensitivity: getScrollSensitivity(),
    macOptionIsMeta: getOptionIsMeta(),
    altClickMovesCursor: true,
    minimumContrastRatio: getContrastRatio(),
  })
  cleanupListeners.push(registerOsc52ClipboardHandler(terminal))

  // FitAddon — load before opening so fit() is available immediately
  const fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)

  // SearchAddon — enables find-in-terminal-scrollback
  const searchAddon = new SearchAddon()
  terminal.loadAddon(searchAddon)

  // SerializeAddon — snapshots the buffer (text + styling + cursor + modes) as a
  // replayable string for cross-window transfer (see serializeTerminalState).
  const serializeAddon = new SerializeAddon()
  terminal.loadAddon(serializeAddon)

  // WebLinksAddon — underline URLs on hover; Cmd/Ctrl+Click opens them
  // (see createTerminalLinkHandler). Disposed with the terminal.
  terminal.loadAddon(new WebLinksAddon(createTerminalLinkHandler(opts.workspaceId)))

  // File-path links — Cmd/Ctrl+Click opens the file in an editor at the parsed
  // line. (http/https URLs are handled by WebLinksAddon above.)
  const fileLinkDisposable = terminal.registerLinkProvider(
    createFileLinkProvider({
      terminal,
      workspaceId: opts.workspaceId,
      rootPath: resolveLinkRoot(opts.workspaceId, opts.cwd),
    }),
  )
  cleanupListeners.push(() => fileLinkDisposable.dispose())

  const webglAddon: WebglAddon | null = null

  return { terminal, fitAddon, searchAddon, serializeAddon, webglAddon, cleanupListeners }
}

/**
 * Register the six PTY<->xterm listeners (incoming data, exit, OSC title,
 * custom key handler, outgoing data, resize) plus the shell/process-monitor
 * registration. The disposables are held per pty id; one function that
 * releases them all is pushed onto `cleanupListeners`, stored on the entry
 * and returned. Must be called only after ptyId is known and setPtyForPanel()
 * has run, matching the ordering every caller relies on.
 */
export function wireTerminalListeners(args: {
  panelId: string
  ptyId: string
  opts: CreateOpts
  terminal: Terminal
  cleanupListeners: Array<() => void>
  /** True only for a fresh spawn (getOrCreate). Reconnects (cross-window
   *  transfer) adopt an already-running PTY that has produced output, so the
   *  instant-exit diagnostic below must not fire for them. */
  freshSpawn?: boolean
}): () => void {
  const { panelId, ptyId, opts, terminal, freshSpawn = false } = args
  const { electronAPI } = window
  listenForPlacedTerminals()
  // Everything bound to THIS pty id goes in its own set, so a dropped
  // connection can let go of it (typing then reaches nothing) and a new session
  // can wire a new id into the same xterm (phase 23 REQ-011, REQ-012).
  const cleanupListeners: Array<() => void> = []
  let released = false
  const releasePtyListeners = (): void => {
    if (released) return
    released = true
    for (const cleanup of cleanupListeners.splice(0)) {
      try { cleanup() } catch { /* ignore */ }
    }
  }
  args.cleanupListeners.push(releasePtyListeners)

  // Instant-exit diagnostic state — see INSTANT_EXIT_HINT. Wired roughly at
  // spawn time; `sawOutput` flips on the first byte the PTY ever emits.
  const spawnedAt = Date.now()
  let sawOutput = false

  // PTY -> xterm: incoming data
  const removeDataListener = electronAPI.onTerminalData((id: string, data: string) => {
    if (id === ptyId) {
      sawOutput = true
      terminal.write(data)
    }
  })
  cleanupListeners.push(removeDataListener)

  // PTY exit notification — mark the entry dead so registry membership no
  // longer implies a live PTY (the entry lingers so its buffer stays readable
  // and the exit line is visible until the panel is disposed).
  const removeExitListener = electronAPI.onTerminalExit((id: string, exitCode: number, reason?: 'connectionClosed') => {
    if (id === ptyId) {
      const e = registry.get(panelId)
      if (e) e.alive = false
      // A coding agent's run end is recorded by main and shown here through its copy (codingAgentRuns.ts).
      if (reason === 'connectionClosed') {
        releasePtyListeners()
        if (e?.terminal === terminal) markSessionEnded(panelId, e, opts.workspaceId)
        return
      }
      terminal.write(
        `\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m\r\n`,
      )
      if (freshSpawn && exitCode === 0 && !sawOutput && Date.now() - spawnedAt < INSTANT_EXIT_THRESHOLD_MS) {
        terminal.write(instantExitHint())
      }
      if (e?.terminal === terminal && e.ptyId === ptyId && workspaceOnServer(opts.workspaceId)) {
        followAfterRejoin(panelId, e, opts.workspaceId, { code: exitCode, at: Date.now() })
      }
    }
  })
  cleanupListeners.push(removeExitListener)

  const input = wireHumanTerminalInput({
    terminal,
    transfer: () => takeOverPanel(opts.workspaceId, panelId),
    write: data => {
      if (data.includes('\r')) noteAgentInputSubmitted(ptyId)
      return electronAPI.terminalWrite(ptyId, data, true)
    },
    reportError: error => {
      log.warn('[terminal] Human input failed:', error)
      // Keep the live terminal usable so the next input can retry takeover.
      terminal.write(`\r\n\x1b[31m${t('panels:terminal.notice.inputFailed')}\x1b[0m\r\n`)
    },
  })
  cleanupListeners.push(() => input.dispose())
  terminal.attachCustomKeyEventHandler(makeTerminalKeyEventHandler(terminal, input.writeHuman, {
    copy: () => void copyTerminalClipboard(terminal.getSelection()),
    paste: () => void pasteTerminalClipboard(terminal, () => {
      const entry = registry.get(panelId)
      return entry?.terminal === terminal && entry.ptyId === ptyId && entry.alive &&
        terminal.element?.contains(terminal.element.ownerDocument.activeElement) === true
    }),
  }))

  // xterm resize -> PTY resize
  const resizeDisposable = terminal.onResize(({ cols, rows }) => {
    electronAPI.terminalResize(ptyId, cols, rows)
  })
  cleanupListeners.push(() => resizeDisposable.dispose())

  useStatusStore.getState().registerTerminal(ptyId, opts.workspaceId)
  const entry = registry.get(panelId)
  if (entry?.terminal === terminal) entry.releasePtyListeners = releasePtyListeners
  return releasePtyListeners
}

// ---------------------------------------------------------------------------
// A session ended by a dropped connection (phase 23 REQ-011; Build Spec C-6)
// ---------------------------------------------------------------------------

/** "8:06 PM": the time format the connection card uses. */
function shortTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at)
}

/** `── text ──`, the rules filling the terminal's width around the text. */
function ruledLine(text: string, cols: number): string {
  const body = ` ${text} `
  const rules = Math.max(4, cols - body.length)
  const left = Math.floor(rules / 2)
  return '─'.repeat(left) + body + '─'.repeat(rules - left)
}

/** In the theme's muted text colour (`--text-muted`, Build Spec C-6), resolved
 *  now as a truecolour escape, then back to the default colour. A line already
 *  written keeps it through a later theme switch. Falls back to dim (SGR 2)
 *  for a theme whose muted colour isn't a plain hex value. */
function muted(line: string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(mergeThemeApp(getActiveTheme())['text-muted']?.trim() ?? '')?.[1]
  if (!hex) return `\x1b[2m${line}\x1b[22m`
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `\x1b[38;2;${r};${g};${b}m${line}\x1b[39m`
}

/** Leave a full-screen program's state so the separator lands in the main
 *  buffer, below the scrollback: back to the normal screen (only when on the
 *  alternate one, since leaving it restores the saved cursor), plain text,
 *  visible cursor, mouse reporting off. */
function resetModes(terminal: RegistryEntry['terminal']): string {
  const leaveAlt = terminal.buffer?.active?.type === 'alternate' ? '\x1b[?1049l' : ''
  return `${leaveAlt}\x1b[0m\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l`
}

/** Show a running terminal in this entry's xterm: its recent output, then live
 *  output and input (Always-On Server REQ-008). */
function adoptRunningTerminal(panelId: string, entry: RegistryEntry, running: { ptyId: string; replay: string }, opts: CreateOpts): void {
  const { terminal } = entry
  setPtyForPanel(panelId, running.ptyId)
  entry.alive = true
  if (running.replay) terminal.write(running.replay)
  wireTerminalListeners({ panelId, ptyId: running.ptyId, opts, terminal, cleanupListeners: entry.cleanupListeners })
  // The size this screen shows it at.
  window.electronAPI.terminalResize(running.ptyId, terminal.cols, terminal.rows)
}

/**
 * When the workspace's connection is back, a terminal that ended with it shows
 * the same terminal again if it still runs on the server (a joined server app
 * keeps it): the xterm is cleared and filled with the server's recent output,
 * then carries on live. Otherwise it stays ended, with its New session.
 */
function reattachWhenConnected(panelId: string, entry: RegistryEntry, workspaceId: string): void {
  let trying = false
  const phaseOf = () => useAppStore.getState().workspaces.find((w) => w.id === workspaceId)?.runtime?.phase
  const stop = useAppStore.subscribe(() => {
    if (registry.get(panelId) !== entry || !entry.ended) { stop(); return }
    if (trying || phaseOf() !== 'connected') return
    trying = true
    stop()
    askingServer.add(entry)
    void window.electronAPI.terminalAttach(workspaceId, panelId).catch(() => null).then((running) => {
      askingServer.delete(entry)
      if (!running || registry.get(panelId) !== entry || !entry.ended || entry.restarting) return
      entry.terminal.reset()
      entry.ended = undefined
      adoptRunningTerminal(panelId, entry, running, { workspaceId, cwd: entry.startCwd })
      notifyEnded(panelId)
    })
  })
}

/** True when a workspace's terminals run on a server (a joined or remote workspace). */
function workspaceOnServer(workspaceId: string): boolean {
  const workspace = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  return isRemoteRuntimeConnection(workspace?.connection)
}

/** A connection drop this soon after a shell was ended (-1) is what ended it:
 *  the server quitting ends its shells, then its connection closes. */
const DROP_ENDS_SHELL_MS = 10_000

/**
 * A terminal of a server's workspace whose shell exited while the connection
 * was up. The server quitting does that: it ends the shells this screen
 * started there before its connection closes, so they arrive here as plain
 * exits (code -1), not as a dropped connection. Started again with its last
 * session, the server runs a new terminal for the same panel. So once the
 * connection has dropped and is back, the panel asks the server for the
 * terminal it runs for it, as on a first join (Always-On Server REQ-006 AC2,
 * REQ-008 AC2; Fixes INV-02: no reload). One there: the xterm is cleared and
 * shows it, replay then live. None, and the drop is what ended the shell (it
 * was ended, -1, and the connection dropped right after): the ended state,
 * with its New session, as for a dropped connection. Otherwise (it exited on
 * its own, or was stopped long before the drop) the exit line stays.
 */
function followAfterRejoin(panelId: string, entry: RegistryEntry, workspaceId: string, exit: { code: number; at: number }): void {
  const phaseOf = () => useAppStore.getState().workspaces.find((w) => w.id === workspaceId)?.runtime?.phase
  const stillExited = () => registry.get(panelId) === entry && !entry.alive && !entry.ended && !entry.restarting
  let droppedAt = phaseOf() !== 'connected' ? exit.at : null
  let trying = false
  const stop = useAppStore.subscribe(() => {
    if (!stillExited()) { stop(); return }
    if (phaseOf() !== 'connected') { droppedAt ??= Date.now(); return }
    if (droppedAt === null || trying) return
    trying = true
    stop()
    const endedByDrop = exit.code === -1 && droppedAt - exit.at <= DROP_ENDS_SHELL_MS
    askingServer.add(entry)
    void window.electronAPI.terminalAttach(workspaceId, panelId).catch(() => null).then((running) => {
      askingServer.delete(entry)
      if (!stillExited()) return
      if (!running && !endedByDrop) return
      // The exited shell's input and listeners go: typing reaches the new one, or nothing.
      entry.releasePtyListeners?.()
      if (!running) { markSessionEnded(panelId, entry, workspaceId, exit.at); return }
      if (entry.ptyId && entry.ptyId !== running.ptyId) useStatusStore.getState().unregisterTerminal(entry.ptyId, workspaceId)
      entry.terminal.reset()
      adoptRunningTerminal(panelId, entry, running, { workspaceId, cwd: entry.startCwd })
      notifyEnded(panelId)
    })
  })
}

/** Entries asking the server for their panel's terminal now: one ask at a time. */
const askingServer = new WeakSet<RegistryEntry>()
/** The API the notice listener was added to (one per window). */
let placedListeningOn: unknown = null

/**
 * A joined server placed a terminal in a panel (Always-On Server Fixes
 * REQ-022): the server restoring its session after a restart, the agent, or
 * another screen. A panel of this window showing no terminal there (it ended
 * with the connection, or exited) follows it: cleared, its replay, then live,
 * as after a rejoin. So a screen that rejoined before the server had restored
 * its terminals picks them up as they start. A null panel id (the notices
 * starting again after a rejoin) has every such panel of the workspace ask once.
 * A panel with a live terminal, or starting a New session, is left alone.
 */
function listenForPlacedTerminals(): void {
  if (placedListeningOn === window.electronAPI || !window.electronAPI?.onTerminalPlaced) return
  placedListeningOn = window.electronAPI
  window.electronAPI.onTerminalPlaced((workspaceId, panelId) => {
    for (const [id, entry] of registry) {
      if (entry.workspaceId === workspaceId && (panelId === null || id === panelId)) followPlacedTerminal(id, entry)
    }
  })
}

function followPlacedTerminal(panelId: string, entry: RegistryEntry): void {
  const showsNone = () => registry.get(panelId) === entry && !entry.alive && !entry.restarting
  const { workspaceId } = entry
  const connected = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)?.runtime?.phase === 'connected'
  if (!showsNone() || askingServer.has(entry) || !connected || !workspaceOnServer(workspaceId)) return
  askingServer.add(entry)
  void window.electronAPI.terminalAttach(workspaceId, panelId).catch(() => null).then((running) => {
    askingServer.delete(entry)
    if (!running || !showsNone()) return
    // The old shell's input and listeners go: typing reaches the one shown now.
    entry.releasePtyListeners?.()
    if (entry.ptyId && entry.ptyId !== running.ptyId) useStatusStore.getState().unregisterTerminal(entry.ptyId, workspaceId)
    entry.terminal.reset()
    entry.ended = undefined
    adoptRunningTerminal(panelId, entry, running, { workspaceId, cwd: entry.startCwd })
    notifyEnded(panelId)
  })
}

function markSessionEnded(panelId: string, entry: RegistryEntry, workspaceId: string, endedAt?: number): void {
  const workspace = useAppStore.getState().workspaces.find((w) => w.id === workspaceId)
  const connection = workspace?.connection
  const server = isRemoteRuntimeConnection(connection) ? runtimeConnectionLabel(connection) : (workspace?.name ?? '')
  // When it ended if known, else the drop time main recorded, else now: the end
  // arrives as the connection closes.
  const at = endedAt ?? workspace?.runtime?.droppedAt ?? Date.now()
  entry.alive = false
  entry.ended = { at }
  const { terminal } = entry
  // A blank line, then the separator centred to the current width. Where the
  // cursor is is known only once the mode reset has been parsed.
  terminal.write(resetModes(terminal), () => {
    const atLineStart = (terminal.buffer?.active?.cursorX ?? 1) === 0
    const line = ruledLine(t('panels:terminal.ended.separator', { server, time: shortTime(at) }), terminal.cols)
    // No cursor while nothing can be typed.
    terminal.write(`${atLineStart ? '\r\n' : '\r\n\r\n'}${muted(line)}\r\n\x1b[?25l`)
  })
  notifyEnded(panelId)
  reattachWhenConnected(panelId, entry, workspaceId)
}

/**
 * Start a new shell in a terminal whose session ended because the connection
 * dropped (phase 23 REQ-011 AC4): the SAME xterm, so its old text stays above;
 * a "New session · <time>" line; a new pty in the folder the first one started
 * in, at the terminal's current columns and rows; registered and alive. Only a
 * click starts it, never a reconnect. A plain shell: a start-up command (an
 * agent, a script) is not run again. Resolves false, leaving the terminal
 * ended, if it isn't ended, is already restarting, or the shell can't start.
 */
export async function restartEnded(panelId: string): Promise<boolean> {
  const entry = registry.get(panelId)
  if (!entry?.ended || entry.restarting) return false
  entry.restarting = true
  const { electronAPI } = window
  const { terminal, workspaceId } = entry
  try {
    const cols = terminal.cols
    const rows = terminal.rows
    const shell = await electronAPI.settingsGet('defaultShellPath')
    const ptyId = await electronAPI.terminalCreate({
      cols,
      rows,
      cwd: entry.startCwd,
      shell: (shell as string) || undefined,
      workspaceId,
      panelId,
    })
    // Disposed while the shell was starting: don't leave it running.
    if (registry.get(panelId) !== entry) {
      electronAPI.terminalKill(ptyId).catch((err) => log.warn('[terminal] Kill failed:', err))
      return false
    }
    const oldPtyId = entry.ptyId
    if (oldPtyId) useStatusStore.getState().unregisterTerminal(oldPtyId, workspaceId)
    terminal.write(`\x1b[?25h\r\n${muted(ruledLine(t('panels:terminal.ended.newSession', { time: shortTime(Date.now()) }), terminal.cols))}\r\n\r\n`)
    setPtyForPanel(panelId, ptyId)
    entry.ended = undefined
    entry.alive = true
    wireTerminalListeners({ panelId, ptyId, opts: { workspaceId, cwd: entry.startCwd }, terminal, cleanupListeners: entry.cleanupListeners, freshSpawn: true })
    // The grid may have changed while the shell started (the ended bar going
    // away gives the rows back): the new shell gets the size it has now.
    if (terminal.cols !== cols || terminal.rows !== rows) {
      electronAPI.terminalResize(ptyId, terminal.cols, terminal.rows)
    }
    notifyEnded(panelId)
    return true
  } catch (err) {
    log.warn('[terminal] New session failed:', err)
    return false
  } finally {
    entry.restarting = false
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Returns an existing RegistryEntry for panelId, or creates a new one.
 *
 * Terminal creation is async (PTY spawned via IPC). The returned entry is
 * immediately usable for attachment, but PTY wiring completes asynchronously.
 */
export async function getOrCreate(panelId: string, opts: CreateOpts): Promise<RegistryEntry> {
  const existing = registry.get(panelId)
  if (existing) {
    if (existing.workspaceId !== opts.workspaceId) {
      // The same panel id is being mounted under a DIFFERENT workspace. A PTY
      // must never be shared across workspaces, so tear the stale one down and
      // build a fresh terminal for the requesting workspace below.
      dispose(panelId)
    } else {
      if (pendingTerminalStarts.get(panelId)?.kind === 'transfer') pendingTerminalStarts.delete(panelId)
      return existing
    }
  }
  // A retry starts here — clear any prior failure so observers re-render
  // back into the live terminal view.
  if (failures.delete(panelId)) notifyFailure(panelId)

  // Check for a pending cross-window transfer — reconnect to existing PTY
  const transfer = pendingTerminalStarts.get(panelId)
  if (transfer?.kind === 'transfer') {
    pendingTerminalStarts.delete(panelId)
    return reconnectTerminal(panelId, transfer.ptyId, transfer.scrollback, opts)
  }

  const { electronAPI } = window

  // 1-2. Create the xterm Terminal + addon stack (config/addons shared with
  //       reconnectTerminal via createAndConfigureXtermTerminal). The file-link
  //       disposable is already pushed onto cleanupListeners. terminal.open()
  //       is deferred to attach(); webglAddon starts null.
  const { terminal, fitAddon, searchAddon, serializeAddon, webglAddon, cleanupListeners } =
    createAndConfigureXtermTerminal(opts)

  // Skip fitting against the temp div — its arbitrary 800×600 size produces
  // wrong cols/rows that desync the PTY until the real container attach().
  // Use standard 80×24 defaults; attach() will fit to the real container.

  // Build the entry with a placeholder ptyId; we'll fill it in once the PTY
  // is ready. Any code that reads ptyId should await getOrCreate() to finish.
  const entry: RegistryEntry = {
    terminal,
    fitAddon,
    webglAddon,
    searchAddon,
    serializeAddon,
    ptyId: '', // filled below
    cleanupListeners,
    lastScrollTop: 0,
    hasScrollListener: false,
    hasVisibilityListener: false,
    workspaceId: opts.workspaceId,
    alive: true,
  }

  // Register entry immediately so concurrent calls return the same object
  registry.set(panelId, entry)

  // 5. Spawn PTY via IPC (async — wires up listeners once ptyId is known)
  try {
    // Use standard defaults — the real fit happens in attach() once the
    // terminal is placed in its actual container.
    const cols = 80
    const rows = 24

    // Resolve cwd: prefer explicit opt, then fall back to restore data
    const pendingRestore = pendingTerminalStarts.get(panelId)

    // A restored panel whose terminal still runs (started by a window since
    // closed, by another screen, or by the agent with no window) shows that
    // terminal, its recent output first, instead of starting a new shell
    // (Always-On Server REQ-008 AC2).
    if (pendingRestore?.kind === 'restore' && !opts.codingAgentLaunch) {
      const running = await electronAPI.terminalAttach(opts.workspaceId, panelId).catch(() => null)
      if (running) {
        // Disposed while asking: the terminal isn't this panel's to stop.
        if (registry.get(panelId) !== entry) return entry
        // A terminal this panel let go of for a rebuild, other than the one it shows now.
        if (releasedForRestore.get(panelId)?.ptyId !== running.ptyId) stopReleased(panelId)
        else releasedForRestore.delete(panelId)
        pendingTerminalStarts.delete(panelId)
        entry.startCwd = pendingRestore.cwd
        adoptRunningTerminal(panelId, entry, running, opts)
        return entry
      }
    }
    // A new shell for this panel: one it let go of for a rebuild can't come back.
    stopReleased(panelId)
    const resolvedCwd = opts.cwd ?? (pendingRestore?.kind === 'restore' ? pendingRestore.cwd : undefined)

    // If cwd points at a workspace rootPath that was just picked, the main
    // process may not have registered it as an allowed root yet (workspace
    // create/update is async). Wait for any pending sync so validateCwd in
    // main sees the up-to-date allowedRoots set.
    if (resolvedCwd) {
      await awaitWorkspaceSync()
    }

    // A shell can immediately open a board or map. Until main has the panel
    // report it would route that command as if no window showed the workspace.
    await flushWindowPanelReport()
    entry.startCwd = resolvedCwd
    const shell = await electronAPI.settingsGet('defaultShellPath')
    const ptyId = await electronAPI.terminalCreate({
      cols,
      rows,
      cwd: resolvedCwd,
      shell: (shell as string) || undefined,
      workspaceId: opts.workspaceId,
      panelId,
      placementGroupId: opts.placementGroupId,
      callerActorId: opts.callerActorId,
      requestedActorName: opts.requestedActorName,
      spawnedAgent: opts.spawnedAgent,
      codingAgentLaunch: opts.codingAgentLaunch,
    })

    // If the entry was disposed OR terminated while we were waiting, neither
    // operation could kill the PTY (ptyId was still '') — kill the freshly
    // created one here so a mission deleted during startup cannot leak a live
    // worker. A terminated entry stays registered to retain its xterm panel.
    if (!registry.has(panelId) || entry.alive === false) {
      electronAPI.terminalKill(ptyId).catch((err) => log.warn('[terminal] Kill failed:', err))
      if (!registry.has(panelId)) terminal.dispose()
      return entry
    }

    setPtyForPanel(panelId, ptyId)
    if (opts.codingAgentLaunch) {
      useAppStore.getState().setPanelCodingAgentLaunch(opts.workspaceId, panelId, undefined)
    }

    // 6. Wire PTY<->xterm listeners + shell registration (shared with
    //    reconnectTerminal via wireTerminalListeners). freshSpawn: this is a
    //    brand-new PTY, so the instant-exit diagnostic applies.
    wireTerminalListeners({ panelId, ptyId, opts, terminal, cleanupListeners, freshSpawn: true })

    // 6b. Push the terminal's ACTUAL size to the freshly spawned PTY.
    //
    // The entry is registered before the awaits above so concurrent callers
    // share one object — which also means attach() can, and normally does, fit
    // the xterm to its real container while we are still waiting for the spawn.
    // Those fits call terminal.resize(), which fires onResize with no listener
    // attached yet, so the new size never reaches the PTY: the grid is correct
    // on screen while the PTY stays at the 80x24 it was created with. Nothing
    // corrects it afterwards either, because fit() only resizes when the size
    // CHANGES — so a terminal the user never happens to resize by hand keeps a
    // shell wrapping at 80 columns for the rest of its life, and any TUI
    // started in it draws its frame to 80.
    if (terminal.cols !== cols || terminal.rows !== rows) {
      electronAPI.terminalResize(ptyId, terminal.cols, terminal.rows)
    }

    // 11. Write initialInput immediately — the PTY buffers writes until the
    //     shell is ready to consume them, so a fixed setTimeout was both
    //     fragile (slow systems) and unnecessary.
    if (opts.initialInput) {
      terminal.write(opts.initialInput)
    }

    // 11b. Resume a persisted agent session: type the resume command into the
    //      PTY (kernel type-ahead — the shell reads it at its first prompt and
    //      echoes it like user input). Keep the stamp until observed agent
    //      evidence replaces or clears it: writing input only proves IPC
    //      accepted the bytes, not that the shell consumed them or the CLI
    //      resumed. Clearing here made a second restart restore a plain shell
    //      whenever the first resumed CLI had not emitted a hook yet
    //      (codex/cursor are silent until the next prompt). Only fresh spawns
    //      reach this line, so a remount that reuses a live registry entry never
    //      re-injects.
    if (opts.resumeCommand) {
      void electronAPI.terminalWrite(ptyId, opts.resumeCommand + '\r')
    }

    // 12. Replay scrollback log if this terminal was restored from a session
    if (pendingTerminalStarts.get(panelId)?.kind === 'restore') {
      replayTerminalLog(panelId).catch((err) => log.warn('[terminal] Replay log failed:', err))
    }
  } catch (err) {
    // Tear down the half-built entry so retry() can rebuild from scratch
    // instead of leaving a permanent tombstone with the red error frozen in it.
    failures.set(panelId, errorMessage(err, t('panels:terminal.startFailed')))
    if (registry.get(panelId) === entry) {
      registry.delete(panelId)
      try { terminal.dispose() } catch { /* ignore */ }
    }
    notifyFailure(panelId)
  }

  return entry
}

/**
 * Reconnect to an existing PTY in a new renderer process (cross-window transfer).
 * Creates a fresh xterm Terminal (objects can't cross process boundaries) and wires
 * it to the existing PTY ID.  Calls panelTransferAck AFTER listeners are registered
 * so no buffered data is lost.
 */
export async function reconnectTerminal(
  panelId: string,
  ptyId: string,
  scrollback: string | undefined,
  opts: CreateOpts,
): Promise<RegistryEntry> {
  // 1. Create a fresh xterm Terminal + addon stack (config/addons shared with
  //    getOrCreate via createAndConfigureXtermTerminal). The file-link
  //    disposable is already pushed onto cleanupListeners; terminal.open() is
  //    deferred to attach(); webglAddon starts null.
  const { terminal, fitAddon, searchAddon, serializeAddon, webglAddon, cleanupListeners } =
    createAndConfigureXtermTerminal(opts)

  const entry: RegistryEntry = {
    terminal,
    fitAddon,
    webglAddon,
    searchAddon,
    serializeAddon,
    ptyId,
    cleanupListeners,
    lastScrollTop: 0,
    hasScrollListener: false,
    hasVisibilityListener: false,
    workspaceId: opts.workspaceId,
    alive: true,
  }

  entry.startCwd = opts.cwd

  // Defer scrollback write + panelTransferAck until attach() opens the fresh
  // xterm into its real container. Until then, the xterm is at xterm's default
  // 80×24 dimensions; writing wider scrollback or letting main flush buffered
  // PTY output here would wrap content and desync TUI alt-screen state.
  entry.pendingReconnect = { ptyId, scrollback }

  registry.set(panelId, entry)
  setPtyForPanel(panelId, ptyId)

  // 3. Wire PTY<->xterm listeners + shell registration to the EXISTING PTY
  //    (shared with getOrCreate via wireTerminalListeners).
  wireTerminalListeners({ panelId, ptyId, opts, terminal, cleanupListeners })

  // panelTransferAck is deferred to attach() — finalizeReconnect() below.
  return entry
}

/**
 * Apply the deferred parts of a cross-window reconnect once attach() has
 * opened+fitted the xterm to its real container: write the captured
 * scrollback at the correct dimensions, then ACK the transfer so main flushes
 * buffered PTY output into a now-correctly-sized buffer.
 */
export function finalizeReconnect(panelId: string): void {
  const entry = registry.get(panelId)
  if (!entry?.pendingReconnect) return

  const { ptyId, scrollback } = entry.pendingReconnect
  entry.pendingReconnect = undefined

  const { electronAPI } = window

  // Resync the live PTY winsize to this window AND force the program to repaint.
  //
  // Ownership transfers across windows but winsize does not, so the PTY still
  // carries the SOURCE window's cols/rows; the only thing that resizes it is
  // xterm's onResize, which fires only when the grid changes from its 80x24
  // reconnect default. Two problems follow: commands run after the detach (a
  // fresh `ls`) format for the stale width, and an in-place TUI renderer (Claude
  // Code/Ink, vim, htop) only repaints its whole frame on SIGWINCH — so with no
  // resize it keeps doing incremental updates against a buffer that no longer
  // matches, leaving a half-drawn frame until the user resizes the window by hand.
  //
  // Nudge the winsize: one column short now, then the real fitted size a beat
  // later. The two values always differ, so the kernel always delivers a
  // SIGWINCH and the program fully redraws at the correct final size. They're
  // spaced apart because a rapid double-resize can land the second redraw on a
  // row the first invalidated, clipping the bottom line. The nudge is on COLS,
  // not rows: an Ink-style TUI (Claude Code) whose frame is taller than the
  // viewport leaks a duplicate frame into scrollback on every rows change
  // (cursor-up saturates at the viewport top, so the old frame isn't erased) —
  // a cols-only nudge forces the same full repaint without touching that axis.
  const { cols, rows } = entry.terminal
  electronAPI.terminalResize(ptyId, Math.max(1, cols - 1), rows)

  if (scrollback) {
    // Scrollback is a SerializeAddon string (serializeTerminalState): escape
    // sequences that restore the buffer's text, styling, wrapping and cursor
    // position when written verbatim.
    entry.terminal.write(scrollback)
  }
  electronAPI
    .panelTransferAck(ptyId)
    .catch((err) => log.warn('[terminal] Transfer ack failed:', err))

  // Settle to the real size once the program has finished redrawing from the
  // short-row SIGWINCH above. Re-read the live entry: the window may have been
  // resized (or the panel disposed) during the delay.
  setTimeout(() => {
    const e = registry.get(panelId)
    if (e?.ptyId === ptyId) {
      electronAPI.terminalResize(ptyId, e.terminal.cols, e.terminal.rows)
    }
  }, 150)
}

/**
 * Deposit transfer data for a panel about to be received in this window.
 * Must be called BEFORE React renders the TerminalPanel so that getOrCreate()
 * finds the pending transfer and reconnects instead of spawning a new PTY.
 */
export function setPendingTransfer(panelId: string, ptyId: string, scrollback?: string): void {
  pendingTerminalStarts.set(panelId, { kind: 'transfer', ptyId, scrollback })
}

export function setPendingRestore(panelId: string, cwd?: string, replayFromId = panelId): void {
  if (pendingTerminalStarts.get(panelId)?.kind === 'transfer') return
  pendingTerminalStarts.set(panelId, { kind: 'restore', cwd, replayFromId })
}

/**
 * Release a terminal from this window's registry without killing the PTY.
 * Used by the source window after a cross-window transfer — the PTY continues
 * to live in the main process, owned by the target window.
 */
export function release(panelId: string): void {
  const entry = registry.get(panelId)
  pendingTerminalStarts.delete(panelId)
  if (!entry) return

  registry.delete(panelId)
  if (entry.ptyId) ptyToPanel.delete(entry.ptyId)
  teardownEntry(entry)
}

/**
 * Let go of a panel's xterm for a rebuild of the same layout, which shows the
 * panel again straight away (sessionRestore's teardown): its running terminal
 * is kept, and the panel shows it again when it mounts (Always-On Server
 * REQ-006, REQ-008). If it can't (nothing runs for the panel there any more,
 * or the panel starts a new shell), or the panel is closed first, it is stopped
 * then, as dispose() would have stopped it now.
 */
export function releaseForRestore(panelId: string): void {
  const entry = registry.get(panelId)
  if (entry?.ptyId && entry.alive) releasedForRestore.set(panelId, { ptyId: entry.ptyId, workspaceId: entry.workspaceId })
  release(panelId)
}

/** Stop the terminal a panel let go of for a rebuild, if any. */
function stopReleased(panelId: string): void {
  const released = releasedForRestore.get(panelId)
  if (!released) return
  releasedForRestore.delete(panelId)
  window.electronAPI.terminalKill(released.ptyId).catch((err) => log.warn('[terminal] Kill failed:', err))
  useStatusStore.getState().unregisterTerminal(released.ptyId, released.workspaceId)
}

/**
 * Shared teardown for a registry entry: removes IPC listeners and xterm
 * disposables, detaches the DOM element, and disposes addons + the Terminal.
 * Does NOT touch the registry maps or kill the PTY — callers own that.
 */
function teardownEntry(entry: RegistryEntry): void {
  const { terminal, fitAddon, serializeAddon, webglAddon, cleanupListeners } = entry

  // Remove all IPC listeners and xterm disposables
  for (const cleanup of cleanupListeners) {
    cleanup()
  }
  cleanupListeners.length = 0

  // Detach DOM element before disposing
  const el = (terminal as unknown as { element?: HTMLElement }).element
  if (el?.parentElement) {
    el.parentElement.removeChild(el)
  }

  // Dispose addons then terminal
  if (webglAddon) {
    try { webglAddon.dispose() } catch { /* ignore */ }
    entry.webglAddon = null
  }

  // FitAddon does not have a dispose method on all versions; guard it
  if (typeof (fitAddon as unknown as { dispose?: () => void }).dispose === 'function') {
    try { (fitAddon as unknown as { dispose: () => void }).dispose() } catch { /* ignore */ }
  }

  try { serializeAddon.dispose() } catch { /* ignore */ }

  try { terminal.dispose() } catch { /* ignore */ }
}

/**
 * Kill a terminal's PTY while retaining its xterm instance and scrollback.
 * Used when a process stops but its panel remains on the canvas; dispose()
 * would remove the xterm DOM and leave the still-mounted panel blank.
 */
export function terminate(panelId: string): void {
  const entry = registry.get(panelId)
  if (!entry) return

  const { ptyId, workspaceId } = entry
  entry.alive = false
  entry.ptyId = ''
  if (ptyId) ptyToPanel.delete(ptyId)

  if (ptyId) {
    window.electronAPI.terminalKill(ptyId).catch((err) => log.warn('[terminal] Kill failed:', err))
    useStatusStore.getState().unregisterTerminal(ptyId, workspaceId)
  }
}

/**
 * Fully tears down a terminal: kills the PTY, disposes all xterm addons and
 * the Terminal instance, removes IPC listeners, and removes the entry from
 * the registry.
 */
export function dispose(panelId: string): void {
  const entry = registry.get(panelId)
  pendingTerminalStarts.delete(panelId)
  stopReleased(panelId)
  if (!entry) return

  // Remove from registry first so re-entrant calls are no-ops
  registry.delete(panelId)
  if (entry.ptyId) ptyToPanel.delete(entry.ptyId)
  clearWebglDisabled(panelId)
  releaseWebglGrant(panelId)

  const { ptyId } = entry
  const { electronAPI } = window

  // Kill PTY and clear renderer-owned status.
  if (ptyId) {
    electronAPI.terminalKill(ptyId).catch((err) => log.warn('[terminal] Kill failed:', err))
    useStatusStore.getState().unregisterTerminal(ptyId, entry.workspaceId)
  }

  teardownEntry(entry)
}

/**
 * Let go of every terminal of a workspace this computer only joined (Always-On
 * Server REQ-006 AC8): the server's terminals keep running, as when this app
 * quits; nothing is stopped, here or there.
 */
export function releaseWorkspace(workspaceId: string): void {
  for (const [panelId, entry] of [...registry]) {
    if (entry.workspaceId !== workspaceId) continue
    release(panelId)
    if (entry.ptyId) useStatusStore.getState().unregisterTerminal(entry.ptyId, workspaceId)
  }
  for (const [panelId, released] of [...releasedForRestore]) {
    if (released.workspaceId === workspaceId) releasedForRestore.delete(panelId)
  }
}

/**
 * Dispose every terminal owned by a workspace. Called when a workspace is
 * removed so its PTYs can't linger or be reused under another workspace.
 */
export function disposeWorkspace(workspaceId: string): void {
  const ids: string[] = []
  for (const [panelId, entry] of registry) {
    if (entry.workspaceId === workspaceId) ids.push(panelId)
  }
  for (const [panelId, released] of releasedForRestore) {
    if (released.workspaceId === workspaceId && !ids.includes(panelId)) ids.push(panelId)
  }
  for (const id of ids) dispose(id)
}
