// =============================================================================
// One joined screen's view of the server app's back end (Always-On Server
// INV-01, REQ-016): the same back end the server app uses, behind an adapter
// that keeps the screen's window ids and path scopes apart from the server app's
// own and from every other screen's, and that remembers what the screen set up
// so it can be released when the screen goes, without stopping any work.
//
// Window ids. A joining app names its own Electron windows (small integers) in
// `validatePath*` / `validateCwd`, the file grants and write allowances, and
// every file and git call's access context (`ownerWindowId`). Screen number k
// (1, 2, 3 … one per join, never reused while the server runs) gets the block
// [k × 1 000 000, (k + 1) × 1 000 000): window w becomes k × 1 000 000 + w. The
// server app's own windows stay below 1 000 000. A window id outside
// 0 … 999 999 is refused.
//
// Scopes. Path checks run per scope (a workspace's id, or a back end's own id):
//   - the joining app's runtime id (sent in `join`; its `RemoteRuntime`'s
//     default for main-process calls) runs in the back end's own scope, as it
//     did when the back end was started per connection;
//   - any other scope s becomes `screen<k>:s`, so a screen's workspace roots
//     never mix with the server app's or another screen's;
//   - adding or removing a root is always in `screen<k>:…`, the runtime id's
//     included, so a screen can't change the back end's own roots.
//
// Released when the screen goes: its file grants and write allowances (every
// window id it used), the roots it added, and its open tunnel connections
// (plumbing for that screen alone). Terminals it started keep running (INV-02).
//
// Extension servers and listeners (REQ-026 AC5, GAP-046). A screen starts no
// extension server here and opens no listener on the server: either would run
// the screen's extension, or reach the screen's own API, on the server under
// the screen's rules. `server.start` and `tunnel.listen` are refused, whoever
// is in control; `server.stop` does nothing. A screen starts no agent process:
// the agent is the server app's chat driver's, with the server's sign-ins
// (INV-04); a screen's chats go through the server's services. A screen's
// `setIdleSuspend` does nothing: that is the server's own setting.
//
// Terminals (REQ-008). Every terminal a screen starts is entered in the
// workspace's terminals (workspaceModel/terminals.ts) under the screen's folder
// and the panel it shows in; its output reaches the screen through there, so a
// later screen, or the server app's own window, can show it too. A screen may
// attach to any terminal running for a panel of its folder (`pty.attach`): it
// gets the recent output, then live output. When the screen goes it stops
// following; the terminals run on.
//
// A terminal's CLI (REQ-026 AC5, GAP-032). Whatever CLI env a screen sends is
// dropped; the shell gets the server app's own (`terminalCli`: its endpoint,
// a session and credential of its own actors, under its own terminal-agents
// setting and capabilities), or none when the server's terminal agents are
// off. The session ends with the shell, never with the screen. Ending a
// terminal asks control, then the server's capabilities (`mayEndTerminal`).
//
// The back end is looked up on every call, so a back end that is still
// starting, or was started again after a crash, is the one used.
// =============================================================================

import { randomUUID } from 'node:crypto'
import { englishT } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import type { FileAccessContext, FileHost, Runtime, ServeHost, TunnelHost, VcsHost } from '../runtime/types'
import { terminalHub, type TerminalHub } from '../workspaceModel/terminals'
import { isChatListFile, isLayoutFile, isSessionFile } from '../workspaceModel/modelPanels'
import { ENV_NAMES } from '../../shared/processEnvNames'

const HANDED_OVER = new Set<string>(Object.values(ENV_NAMES))

/** A screen's terminal env without the names this app hands its own processes
 *  (the CLI endpoint, its token, an agent credential …): a shell on the server
 *  never reaches a screen's app or carries a screen's identity (Always-On
 *  Server REQ-026 AC5, GAP-032), whatever the screen sent. */
export function screenTerminalEnv(env: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!env) return env
  const kept = Object.entries(env).filter(([name]) => !HANDED_OVER.has(name))
  return kept.length ? Object.fromEntries(kept) : undefined
}

export const SCREEN_WINDOW_SPAN = 1_000_000

export interface ScreenRuntimeOptions {
  /** This screen's number, from 1. */
  slot: number
  /** The joining app's id for this back end, from its `join`. */
  joiningRuntimeId?: string
  /** The back end's own scope (its `--id`; `local` in the app). */
  backEndScope: string
  /** The folder this screen joined: its terminals are kept under it. */
  folder?: string
  /** The workspace's terminals (default: this app's). */
  terminals?: TerminalHub
  /** The server app's own services for this screen (chats, questions, sign-ins,
   *  model servers); none when the server offers them no services. */
  services?: ServeHost
  /** Whether this screen is in control (REQ-020 AC2): a screen not in control starts,
   *  types into, resizes and ends no terminal. */
  mayType?: () => boolean
  /** The server app's own CLI for a terminal this screen starts in its folder
   *  (REQ-026 AC5, GAP-032): its endpoint, session and credential, under the
   *  server's terminal-agents setting and capabilities; null when the server's
   *  terminal agents are off. None given: the shell gets no CLI. */
  terminalCli?: (request: { folder: string; panelId?: string; codingAgentId?: unknown }) => Promise<ScreenTerminalCli | null>
  /** The server app's capability check for ending a terminal (an agent bound to
   *  it may be one this app's person can't end). */
  mayEndTerminal?: (id: string) => boolean
  /** The screen wrote its folder's chat list (a chat made, renamed, closed there): the
   *  server app tells its windows and the folder's other screens (REQ-001 AC6). */
  chatListWritten?: () => void
}

/** What the server app gives a screen's shell (ipc/terminal.ts `screenTerminalCli`). */
export interface ScreenTerminalCli {
  env: Record<string, string>
  started(ptyId: string): void
  ended(ptyId?: string): void
}

export interface ScreenRuntime {
  runtime: Runtime
  /** Window ids this screen named, as the back end knows them. */
  windowIds(): number[]
  /** Release what the screen set up; never throws, never stops work. */
  release(): Promise<void>
}

export function screenWindowId(slot: number, windowId: number): number {
  if (!Number.isInteger(windowId) || windowId < 0 || windowId >= SCREEN_WINDOW_SPAN) {
    throw new Error(englishT('main:serve.windowOutOfRange'))
  }
  return slot * SCREEN_WINDOW_SPAN + windowId
}

/** Keys that mark a plain object as a FileAccessContext. */
const ACCESS_KEYS = ['ownerWindowId', 'scopeId', 'editorRead', 'includeHidden']

function isAccessContext(value: unknown): value is FileAccessContext {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Buffer.isBuffer(value)) return false
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every(key => ACCESS_KEYS.includes(key))
}

export function screenRuntime(getBackEnd: () => Runtime, opts: ScreenRuntimeOptions): ScreenRuntime {
  const { slot, joiningRuntimeId, backEndScope, folder } = opts
  const terminals = opts.terminals ?? terminalHub
  /** How this screen stops following each terminal it shows. */
  const following = new Map<string, () => void>()
  const windows = new Set<number>()
  const roots = new Map<string, Set<string>>()
  const tunnelConns = new Set<string>()

  const win = (windowId: number | null | undefined): number | undefined => {
    if (windowId === undefined || windowId === null) return undefined
    const mapped = screenWindowId(slot, windowId)
    windows.add(mapped)
    return mapped
  }
  const ownScope = (scopeId: string) => `screen${slot}:${scopeId}`
  /** The scope a check runs in. */
  const scope = (scopeId: string | null | undefined): string | undefined => {
    if (scopeId === undefined || scopeId === null) return undefined
    if (joiningRuntimeId && scopeId === joiningRuntimeId) return backEndScope
    return ownScope(scopeId)
  }
  const access = (ctx: FileAccessContext): FileAccessContext => {
    const out: FileAccessContext = { ...ctx }
    if ('ownerWindowId' in ctx) out.ownerWindowId = win(ctx.ownerWindowId)
    if ('scopeId' in ctx) out.scopeId = scope(ctx.scopeId)
    return out
  }
  const mapArgs = (args: unknown[]) => args.map(arg => (isAccessContext(arg) ? access(arg) : arg))

  /** file.* and vcs.*: every access context in the arguments is mapped. */
  function mappedHost<T extends object>(pick: (runtime: Runtime) => T): T {
    return new Proxy({} as T, {
      get(_target, key) {
        const host = pick(getBackEnd()) as Record<PropertyKey, unknown>
        const member = host[key]
        if (typeof member !== 'function') return member
        return (...args: unknown[]) => (member as (...a: unknown[]) => unknown).apply(host, mapArgs(args))
      },
    })
  }

  const tunnel: TunnelHost = {
    async open(connId, port, onData, onClose) {
      tunnelConns.add(connId)
      return getBackEnd().tunnel.open(connId, port, onData, id => { tunnelConns.delete(id); onClose(id) })
    },
    async connect(connId, host, port, onData, onClose) {
      tunnelConns.add(connId)
      return getBackEnd().tunnel.connect(connId, host, port, onData, id => { tunnelConns.delete(id); onClose(id) })
    },
    write: (connId, chunk) => getBackEnd().tunnel.write(connId, chunk),
    ack: (connId, count) => getBackEnd().tunnel.ack(connId, count),
    close(connId) {
      tunnelConns.delete(connId)
      getBackEnd().tunnel.close(connId)
    },
    // A listener on the server would let a process there reach the screen's own API (GAP-046).
    async listen() { throw new MessageError({ key: 'main:serve.listenerServerOnly' }, 'listener-server-only') },
    stopListen() {},
  }

  /** The screen starts no extension server on the server (REQ-026 AC5, GAP-046):
   *  it would be the screen's extension, under the screen's list and API. */
  const screenServer: Runtime['server'] = {
    start: async () => { throw new MessageError({ key: 'main:serve.extensionServerServerOnly' }, 'extension-server-server-only') },
    stop: () => {},
  }

  /** The screen never writes its folder's layout or session file (REQ-019,
   *  REQ-022; Spec §7.3): the layout is the server app's model's, changed by
   *  intents through the `layout` service, and the screen's own state stays on
   *  its computer. */
  function serverFilesKept(host: FileHost): FileHost {
    if (!folder) return host
    return new Proxy(host, {
      get(target, key) {
        if (key !== 'writeFile') return (target as unknown as Record<PropertyKey, unknown>)[key]
        return async (file: string, content: string, ctx?: FileAccessContext) => {
          if (isLayoutFile(folder, file) || isSessionFile(folder, file)) throw new MessageError({ key: 'main:serve.layoutServerOnly' }, 'layout-server-only')
          const written = await target.writeFile(file, content, ctx)
          if (isChatListFile(folder, file)) opts.chatListWritten?.()
          return written
        }
      },
    })
  }

  const agentRefused = () => new MessageError({ key: 'main:serve.agentServerOnly' }, 'agent-server-only')
  const screenAgent: Runtime['agent'] = {
    ensurePi: () => getBackEnd().agent.ensurePi(),
    start: async () => { throw agentRefused() },
    writeLine: () => { throw agentRefused() },
    stop: () => {},
  }

  const runtime: Runtime = {
    get id() { return getBackEnd().id },
    process: {
      async create(options, onData, onExit) {
        // Not in control: this screen starts no terminal (REQ-020 AC2, rule 4).
        if (opts.mayType && !opts.mayType()) throw new MessageError({ key: 'main:serve.notInControl' }, 'not-in-control')
        const id = options.id ?? randomUUID()
        // The screen follows its terminal from before it starts: no output is missed.
        terminals.open(id)
        const followed = terminals.attachId(id, {
          data: data => onData(id, data),
          exit: (code, reason) => { following.delete(id); onExit(id, code, reason) },
        })
        if (followed) following.set(id, followed.detach)
        const { codingAgentId, ...sent } = options
        let cli: ScreenTerminalCli | null = null
        try {
          // The server's own CLI, issued here; whatever CLI env the screen sent is dropped first.
          if (folder && opts.terminalCli) cli = await opts.terminalCli({ folder, ...(options.panelId ? { panelId: options.panelId } : {}), ...(codingAgentId !== undefined ? { codingAgentId } : {}) })
          const env = { ...screenTerminalEnv(sent.env), ...cli?.env }
          const handle = await getBackEnd().process.create(
            { ...('scopeId' in sent ? { ...sent, scopeId: scope(sent.scopeId) } : sent), env: Object.keys(env).length ? env : undefined, id },
            (ptyId, data) => terminals.output(ptyId, data),
            // Why it ended goes on: the server's quit closes its back end's
            // connection, and the screen shows the dropped-connection state.
            (ptyId, code, reason) => terminals.exit(ptyId, code, reason),
          )
          if (cli) {
            const issued = cli
            issued.started(handle.id)
            // Its session ends with the shell, however it ends; never with the screen (INV-02).
            const watched = terminals.attachId(handle.id, { data: () => {}, exit: () => issued.ended(handle.id) })
            if (!watched) issued.ended(handle.id)
          }
          // Reached the same way by the server app's own commands (REQ-007, with nobody at a screen).
          if (folder && options.panelId) terminals.place(handle.id, { folder, panelId: options.panelId }, {
            write: data => getBackEnd().process.write(handle.id, data),
            kill: () => { getBackEnd().process.kill(handle.id); terminals.exit(handle.id, -1) },
          })
          return handle
        } catch (error) {
          cli?.ended()
          following.get(id)?.()
          following.delete(id)
          terminals.exit(id, -1)
          throw error
        }
      },
      async attach(options, onData, onExit) {
        if (!folder || !options.panelId) return null
        let id = ''
        const attached = terminals.attach({ folder, panelId: options.panelId }, {
          data: data => onData(id, data),
          exit: (code, reason) => { following.delete(id); onExit(id, code, reason) },
        })
        if (!attached) return null
        id = attached.id
        following.get(id)?.()
        following.set(id, attached.detach)
        return { id, replay: attached.replay }
      },
      write: (id, data) => {
        // Not in control: what this screen types changes nothing (rule 4).
        if (opts.mayType && !opts.mayType()) return
        return getBackEnd().process.write(id, data)
      },
      // Not in control: the size of the screen in control wins, and nothing is ended.
      resize: (id, cols, rows) => {
        if (opts.mayType && !opts.mayType()) return
        return getBackEnd().process.resize(id, cols, rows)
      },
      kill: id => {
        if (opts.mayType && !opts.mayType()) return
        // The server's capabilities decide too (REQ-026 AC5): an agent bound here this app's person may not end.
        if (opts.mayEndTerminal && !opts.mayEndTerminal(id)) return
        getBackEnd().process.kill(id)
        // A killed shell sends no exit of its own: every other screen showing it is told here.
        terminals.exit(id, -1)
      },
      getCwd: id => getBackEnd().process.getCwd(id),
      setVisibility: (id, visible) => getBackEnd().process.setVisibility(id, visible),
      scanActivity: ids => getBackEnd().process.scanActivity(ids),
      scanPorts: ids => getBackEnd().process.scanPorts(ids),
    } as Runtime['process'],
    // The agent runs only for the server app's own chat driver, with the
    // server's sign-ins (INV-04, REQ-012 AC5): a screen never starts or drives
    // one here. Its chats go through the server's services.
    agent: screenAgent,
    get agentHooks() { return getBackEnd().agentHooks },
    server: screenServer,
    ...(opts.services ? { serve: opts.services } : {}),
    file: serverFilesKept(mappedHost<FileHost>(r => r.file)),
    vcs: mappedHost<VcsHost>(r => r.vcs),
    tunnel,
    validatePath: (p, w, s) => getBackEnd().validatePath(p, win(w), scope(s)),
    validatePathStrict: (p, w, s) => getBackEnd().validatePathStrict(p, win(w), scope(s)),
    validatePathForCreation: (p, w, s) => getBackEnd().validatePathForCreation(p, win(w), scope(s)),
    validateCwd: (p, w, s) => getBackEnd().validateCwd(p, win(w), scope(s)),
    async addAllowedRoot(root, scopeId) {
      if (!scopeId) return getBackEnd().addAllowedRoot(root, scopeId)
      const own = ownScope(scopeId)
      await getBackEnd().addAllowedRoot(root, own)
      const set = roots.get(own) ?? new Set<string>()
      set.add(root)
      roots.set(own, set)
    },
    async removeAllowedRoot(root, scopeId) {
      if (!scopeId) return getBackEnd().removeAllowedRoot(root, scopeId)
      const own = ownScope(scopeId)
      await getBackEnd().removeAllowedRoot(root, own)
      roots.get(own)?.delete(root)
    },
    setExclusions: (root, names) => getBackEnd().setExclusions(root, names),
    setIdleSuspend: async () => {},
    grantFileAccess: (p, w) => getBackEnd().grantFileAccess(p, win(w)!),
    registerScopedWriteAllowance: (p, w) => getBackEnd().registerScopedWriteAllowance(p, win(w)!),
    clearFileGrantsForWindow: w => getBackEnd().clearFileGrantsForWindow(win(w)!),
    clearScopedWriteAllowancesForWindow: w => getBackEnd().clearScopedWriteAllowancesForWindow(win(w)!),
  }

  return {
    runtime,
    windowIds: () => [...windows],
    async release() {
      // Stop following; every terminal runs on (INV-02).
      for (const detach of following.values()) { try { detach() } catch { /* already gone */ } }
      following.clear()
      let backEnd: Runtime
      try { backEnd = getBackEnd() } catch { return }
      const quietly = async (work: () => unknown) => { try { await work() } catch { /* the back end may be gone too */ } }
      for (const connId of tunnelConns) await quietly(() => backEnd.tunnel.close(connId))
      tunnelConns.clear()
      for (const id of windows) {
        await quietly(() => backEnd.clearFileGrantsForWindow(id))
        await quietly(() => backEnd.clearScopedWriteAllowancesForWindow(id))
      }
      windows.clear()
      for (const [own, set] of roots) {
        for (const root of set) await quietly(() => backEnd.removeAllowedRoot(root, own))
      }
      roots.clear()
    },
  }
}
