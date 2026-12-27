// =============================================================================
// A server session (Remote Works Like Local REQ-008, REQ-009, REQ-010 AC5,
// REQ-011 AC4; Spec §7.3): the joining app's end of a connection to a server's
// CoOperate that asks about the server's workspaces and folders with no folder
// joined. Given the raw channel to the bridge (stdio of `ssh … <serve root>/bridge`,
// as joinClient.ts), it reads the server's `join-hello`, checks it is the
// server expected, and then sends `join-ask` frames, matching each
// `join-answer` by its number. The connection stays open until closed.
//
// An ask the server's hello doesn't offer is never sent: it fails at once with
// `older` (an older server: the chooser shows only this computer's history,
// REQ-008 AC8). Reason codes, never words, come back; the asker says each in its
// own language.
// =============================================================================

import { LineSplitter } from '../../runtime/jsonl'
import { englishT } from '../../shared/i18n'
import type { RuntimeChannel } from '../runtime/transports/transport'
import { COMPUTER_KEYS_FEATURE, FOLDERS_FEATURE, WORKSPACE_CHECK_FEATURE, WORKSPACE_LIST_FEATURE } from './joinContract'
import {
  COMPUTER_KEY_ASKS, parseJoinAnswer, parseJoinAnswerToAsk, parseJoinHello, WORKSPACE_LIST_ASKS,
  type JoinAnswerReason, type JoinAskFrame, type JoinAskName, type JoinHelloFrame,
} from './joinHello'
import type { ServerFolder } from './serverFolders'
import { normalizeServerWorkspaces, type ServerWorkspaceEntry } from './serverWorkspaces'

export type ServerSessionFailure =
  /** The server's answer to the ask (serverFolders.ts reasons, `malformed`, `unavailable`). */
  | JoinAnswerReason
  /** The server doesn't offer the ask: it's older (REQ-008 AC8). */
  | 'older'
  /** No hello came, or it wasn't one. */
  | 'no-hello'
  /** The hello came from another server than the one expected: nothing was asked. */
  | 'different-server'
  /** "Let other computers connect" is off there. */
  | 'serving-off'
  /** The connection closed, or an answer didn't come in time. */
  | 'closed'

export class ServerSessionError extends Error {
  constructor(readonly reason: ServerSessionFailure) {
    super(englishT('main:serve.joinFailed'))
  }
}

export interface ServerSession {
  readonly hello: JoinHelloFrame
  /** The server offers the list (`workspace-list`) or the folders (`folders`). */
  supports(feature: typeof WORKSPACE_LIST_FEATURE | typeof FOLDERS_FEATURE | typeof WORKSPACE_CHECK_FEATURE | typeof COMPUTER_KEYS_FEATURE): boolean
  /** The server's workspaces, most recently opened first (REQ-008 AC2). */
  workspaces(): Promise<ServerWorkspaceEntry[]>
  /** Take an entry off the server's list (REQ-008 AC4); false when it was gone already. */
  removeWorkspace(folder: string): Promise<boolean>
  /** The signed-in account's home folder (REQ-009 AC1). */
  home(): Promise<string>
  /** A folder's folders (REQ-009 AC2). */
  folders(folder: string): Promise<{ folders: ServerFolder[]; truncated: boolean }>
  /** Whether `folder` is there and holds a workspace (REQ-009 AC5). */
  checkFolder(folder: string): Promise<{ hasWorkspace: boolean; workspaceName?: string }>
  /** Make a folder (REQ-009 AC4); its path. */
  makeFolder(parent: string, name: string): Promise<string>
  /** Make a workspace in `folder` on the server, its `.cooperate` folder written
   *  now (REQ-010 AC2, AC5); `made` false when one was there already. */
  makeWorkspace(folder: string): Promise<{ made: boolean }>
  /** Take this computer's marked line (its public key, `type base64`) off the
   *  signed-in account (Forget, REQ-018 AC1); false when there was none. */
  forgetKey(publicKey: string): Promise<boolean>
  /** The connection ended (closed here or there). */
  onClose(listener: () => void): void
  close(): void
}

export interface ServerSessionOptions {
  /** The server identity expected: a hello from any other is never asked anything. */
  serverId?: string
  /** For the hello, and for each answer. */
  timeoutMs?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function asFolder(value: unknown): ServerFolder | null {
  if (!isRecord(value)) return null
  const { name, path, hasWorkspace } = value
  return typeof name === 'string' && typeof path === 'string' && typeof hasWorkspace === 'boolean' ? { name, path, hasWorkspace } : null
}

/** Open a session on `raw`: resolves once the server's hello came and fits. */
export function openServerSession(raw: RuntimeChannel, opts: ServerSessionOptions = {}): Promise<ServerSession> {
  const timeoutMs = opts.timeoutMs ?? 30_000
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: ServerSessionError): void; timer: ReturnType<typeof setTimeout> }>()
  const closeListeners: Array<() => void> = []
  let nextId = 1
  let closed = false
  let onHello: ((frame: unknown) => void) | null = null

  const endAll = (reason: ServerSessionFailure) => {
    for (const [id, ask] of pending) { clearTimeout(ask.timer); pending.delete(id); ask.reject(new ServerSessionError(reason)) }
  }
  const finish = (reason: ServerSessionFailure) => {
    if (closed) return
    closed = true
    endAll(reason)
    try { raw.kill() } catch { /* already gone */ }
    for (const listener of closeListeners.splice(0)) { try { listener() } catch { /* a listener's own failure */ } }
  }

  const splitter = new LineSplitter(line => {
    if (!line.length) return
    let frame: unknown = null
    try { frame = JSON.parse(line.toString('utf8')) } catch { return }
    if (onHello) { onHello(frame); return }
    const answer = parseJoinAnswerToAsk(frame)
    if (answer) {
      const ask = pending.get(answer.id)
      if (!ask) return
      pending.delete(answer.id)
      clearTimeout(ask.timer)
      if (answer.ok) ask.resolve(answer.value)
      else ask.reject(new ServerSessionError(answer.reason))
      return
    }
    // The switch went off there: the server refuses and closes.
    const refused = parseJoinAnswer(frame)
    if (refused?.t === 'join-refused') finish(refused.reason === 'serving-off' ? 'serving-off' : 'closed')
  }, () => { /* no binary frames on a session */ })
  raw.onData(chunk => splitter.push(chunk))
  raw.onClose(() => { onHello?.(null); finish('closed') })

  return new Promise<ServerSession>((resolve, reject) => {
    const helloTimer = setTimeout(() => { onHello = null; finish('no-hello'); reject(new ServerSessionError('no-hello')) }, timeoutMs)
    helloTimer.unref?.()
    onHello = frame => {
      onHello = null
      clearTimeout(helloTimer)
      const hello = parseJoinHello(frame)
      if (!hello) { finish('no-hello'); reject(new ServerSessionError('no-hello')); return }
      if (opts.serverId && hello.serverId !== opts.serverId) { finish('different-server'); reject(new ServerSessionError('different-server')); return }
      resolve(session(hello))
    }
  })

  function ask(name: JoinAskName, fields: Pick<JoinAskFrame, 'folder' | 'name' | 'key'>, hello: JoinHelloFrame): Promise<unknown> {
    const feature = (WORKSPACE_LIST_ASKS as readonly string[]).includes(name) ? WORKSPACE_LIST_FEATURE
      : (COMPUTER_KEY_ASKS as readonly string[]).includes(name) ? COMPUTER_KEYS_FEATURE : FOLDERS_FEATURE
    if (!hello.features.includes(feature)) return Promise.reject(new ServerSessionError('older'))
    if (closed) return Promise.reject(new ServerSessionError('closed'))
    const id = nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new ServerSessionError('closed')) }, timeoutMs)
      timer.unref?.()
      pending.set(id, { resolve, reject, timer })
      const frame: JoinAskFrame = { t: 'join-ask', id, ask: name, ...fields }
      raw.write(`${JSON.stringify(frame)}\n`)
    })
  }

  function session(hello: JoinHelloFrame): ServerSession {
    const malformed = () => new ServerSessionError('malformed')
    return {
      hello,
      supports: feature => hello.features.includes(feature),
      async workspaces() {
        const value = await ask('workspaces', {}, hello)
        if (!Array.isArray(value)) throw malformed()
        return normalizeServerWorkspaces({ seeded: true, workspaces: value }).workspaces
      },
      async removeWorkspace(folder) {
        return (await ask('remove-workspace', { folder }, hello)) === true
      },
      async home() {
        const value = await ask('home', {}, hello)
        if (typeof value !== 'string' || !value) throw malformed()
        return value
      },
      async folders(folder) {
        const value = await ask('folders', { folder }, hello)
        if (!isRecord(value) || !Array.isArray(value.folders)) throw malformed()
        const folders = value.folders.map(asFolder)
        if (folders.some(entry => entry === null)) throw malformed()
        return { folders: folders as ServerFolder[], truncated: value.truncated === true }
      },
      async checkFolder(folder) {
        const value = await ask('check-folder', { folder }, hello)
        if (!isRecord(value) || typeof value.hasWorkspace !== 'boolean') throw malformed()
        return { hasWorkspace: value.hasWorkspace, ...(typeof value.workspaceName === 'string' && value.workspaceName ? { workspaceName: value.workspaceName } : {}) }
      },
      async makeFolder(parent, name) {
        const value = await ask('make-folder', { folder: parent, name }, hello)
        if (!isRecord(value) || typeof value.path !== 'string') throw malformed()
        return value.path
      },
      async makeWorkspace(folder) {
        const value = await ask('make-workspace', { folder }, hello)
        if (!isRecord(value) || typeof value.made !== 'boolean') throw malformed()
        return { made: value.made }
      },
      async forgetKey(publicKey) {
        return (await ask('forget-key', { key: publicKey }, hello)) === true
      },
      onClose(listener) {
        if (closed) listener()
        else closeListeners.push(listener)
      },
      close: () => finish('closed'),
    }
  }
}
