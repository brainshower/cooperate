// =============================================================================
// Runtime wire protocol — LF-delimited JSON frames over a duplex stdio pipe.
// The same protocol is spoken whether the daemon runs locally (child process),
// on a server (over SSH exec), or in WSL (over wsl.exe). Generalized from the
// pi RpcClient pattern; client correlates responses by id, the daemon pushes
// unsolicited `evt` frames for streams (PTY data, fs-watch events).
//
// This module is part of the standalone runtime bundle, so it must stay
// dependency-free apart from pure @shared types.
// =============================================================================

import type { SearchFileResult, SearchStats } from '../shared/types'
import type { AgentHookEvent } from '../shared/agentHooks'

/**
 * The contract version this server program speaks (phase 23 REQ-020, Remote
 * Connection Requirements §7.2). Raised only for a breaking change: removing or
 * renaming a method, event or stream; changing a method's arguments or results
 * so the other side can't simply ignore the difference, or adding a required
 * argument; changing the handshake, framing or how streams end; or a change to a
 * workspace file under `.cooperate/` that a release in the supported range can't
 * read or would damage on save (INV-12). An addition (a new method, event or
 * stream, a new optional argument, a new field the other side may ignore) does
 * NOT raise it: it is a named entry in RUNTIME_FEATURES instead.
 *
 * It started fresh at 3: programs from earlier releases (version 2, no feature
 * list, no `contract.json`) count as not compatible.
 *
 * Supported range (src/main/runtime/runtimeContract.ts, RUNTIME_CONTRACT_RANGE):
 * an app connects to every contract version from `oldest` to `newest`. The range
 * only grows: a new release keeps every older contract version it can. Raising
 * the oldest end MUST be recorded here, with the reason (REQ-020 AC7):
 *   - oldest = 3 (2026-12): the contract began here; nothing older is trusted.
 */
export const RUNTIME_PROTOCOL_VERSION = 3

/**
 * The additive features this server program offers on top of its contract
 * version's baseline (runtimeContract.ts, CONTRACT_BASELINE_FEATURES), sent in
 * the first message. The app never calls a method whose feature the server
 * program didn't list (runtimeContract.ts, OPTIONAL_METHOD_FEATURES).
 *   - `browser.route`: `tunnel.connect`, a connection to any host:port this host
 *     can reach, for a remote workspace's browser (phase 23 REQ-015).
 *   - `process.usage`: the program's CPU time and memory, for the journal's
 *     process samples (phase 24 REQ-074).
 */
export const RUNTIME_FEATURES: readonly string[] = ['browser.route', 'cli.marker', 'clock', 'error.record', 'file.itemModifiedTimes', 'process.usage']

// ---- Handshake -------------------------------------------------------------

/** First frame the daemon emits on startup, before any response. */
export interface HelloFrame {
  t: 'hello'
  /** The server program's release (shown to the person; never decides compatibility). */
  runtimeVersion: string
  /** The contract version (RUNTIME_PROTOCOL_VERSION). Compatibility is decided by it alone. */
  protocolVersion: number
  /** Additive features on top of the contract's baseline. Absent from programs
   *  older than contract 3; the app then assumes its contract's baseline. */
  features?: string[]
  node: { version: string; modules: number }
  os: { platform: string; arch: string; libc: 'glibc' | 'musl' | 'unknown' }
}

// ---- Request / response ----------------------------------------------------

export interface ReqFrame {
  t: 'req'
  id: number
  method: string
  params: unknown[]
}

export type ResFrame =
  | { t: 'res'; id: number; ok: true; data: unknown }
  | { t: 'res'; id: number; ok: false; error: string; diagnostic?: { reference: string; stack?: string } }

// ---- Streaming -------------------------------------------------------------

/** Unsolicited daemon→client frame, routed by streamId to a listener the
 *  client registered when the stream-producing request resolved. */
export interface EvtFrame {
  t: 'evt'
  streamId: string
  payload: unknown
}

/** A stream event that carries bytes (a browser picture, Always-On Server
 *  REQ-024): on the wire a JSON header line `{t:'bin', streamId, n, payload}`
 *  followed by exactly `n` raw bytes, never base64. Only sent on a stream whose
 *  subscriber asked for it (`binary: true`); decoded as `data`. */
export interface BinFrame {
  t: 'bin'
  streamId: string
  n: number
  payload: unknown
  /** The `n` bytes after the header (set by the decoder; never on the wire's line). */
  data?: Buffer
}

export type ClientFrame = ReqFrame
export type ServerFrame = HelloFrame | ResFrame | EvtFrame | BinFrame
export type AnyFrame = ClientFrame | ServerFrame

// ---- Methods ---------------------------------------------------------------
//
// Dotted method names map 1:1 to Runtime capability methods. The daemon's
// rpcServer holds the dispatch table; RemoteRuntime issues these from the
// client side. `readBinary` is the one method whose result is base64 on the
// wire (a Buffer doesn't survive JSON) — encoded by the server, decoded by the
// client.

export const Methods = {
  clock: 'clock',
  ping: 'ping',
  processUsage: 'process.usage',

  validatePath: 'validatePath',
  validatePathStrict: 'validatePathStrict',
  validatePathForCreation: 'validatePathForCreation',
  validateCwd: 'validateCwd',
  addAllowedRoot: 'addAllowedRoot',
  removeAllowedRoot: 'removeAllowedRoot',
  setExclusions: 'setExclusions',
  setIdleSuspend: 'setIdleSuspend',
  grantFileAccess: 'grantFileAccess',
  registerScopedWriteAllowance: 'registerScopedWriteAllowance',
  clearFileGrantsForWindow: 'clearFileGrantsForWindow',
  clearScopedWriteAllowancesForWindow: 'clearScopedWriteAllowancesForWindow',

  fileReadFile: 'file.readFile',
  fileReadEditorFile: 'file.readEditorFile',
  fileReadBinary: 'file.readBinary', // result is base64
  fileReadRange: 'file.readRange', // result data is base64
  fileWriteFile: 'file.writeFile',
  fileWriteBinary: 'file.writeBinary', // data is base64 on the wire
  fileReadDir: 'file.readDir',
  fileItemModifiedTimes: 'file.itemModifiedTimes',
  fileStat: 'file.stat',
  fileHomeDirectory: 'file.homeDirectory',
  fileRemove: 'file.remove',
  fileRename: 'file.rename',
  fileMkdir: 'file.mkdir',
  fileCopy: 'file.copy',
  fileImportEntries: 'file.importEntries',
  fileProvenance: 'file.provenance',
  fileWorkspaceSearch: 'file.workspaceSearch',
  fileWorkspaceRead: 'file.workspaceRead',
  fileWorkspaceStatus: 'file.workspaceStatus',
  fileWorkspaceOutline: 'file.workspaceOutline',
  fileSearch: 'file.search',
  fileExtensionsRoot: 'file.extensionsRoot',   // returns the host's ~/.cooperate/extensions, registering it as an allowed root
  fileExtractArtifact: 'file.extractArtifact', // validate + untar a host-resident .tgz into a versioned dir
  fileSearchContentStart: 'file.searchContent.start', // returns a streamId; batch/done arrive as evt frames
  fileSearchContentStop: 'file.searchContent.stop',
  fileWatchStart: 'file.watch.start', // returns a streamId; events arrive as evt frames
  fileWatchStop: 'file.watch.stop',

  ptyCreate: 'pty.create', // params [opts incl. id]; data/exit arrive as evt frames keyed by id
  ptyWrite: 'pty.write',
  ptyResize: 'pty.resize',
  ptyKill: 'pty.kill',
  ptyGetCwd: 'pty.getCwd',
  ptySetVisibility: 'pty.setVisibility',
  ptyScanActivity: 'pty.scanActivity',
  ptyScanPorts: 'pty.scanPorts',
  // Only a server app that screens join answers it (feature `pty.attach`, listed
  // in the hello a joined screen gets; never by a back end on its own): params
  // [{ panelId, streamId }]; data/exit arrive as evt frames keyed by streamId;
  // result { id, replay } or null (Always-On Server REQ-008).
  ptyAttach: 'pty.attach',
  // Only a server app that screens join answers these (feature `serve.services`):
  // the server app's own services for a joined screen, its chats, questions,
  // sign-ins and model servers (Always-On Server REQ-006, REQ-012, REQ-013).
  // call: params [service, method, args]; the answer is the service's value.
  // events: params [{ streamId }]; every event arrives as an evt frame keyed by it.
  serveCall: 'serve.call',
  serveEvents: 'serve.events',

  // --- agent hooks (normalized push events from the daemon's hook ingestion) ---
  // subscribe returns a streamId; AgentHookEvtPayload frames arrive as evts.
  agentHooksSubscribe: 'agentHooks.subscribe',
  agentHooksUnsubscribe: 'agentHooks.unsubscribe',
  // inspect a workspace's per-agent hook-file injection state (Settings UI).
  agentHooksInspect: 'agentHooks.inspect',

  vcsIsRepo: 'vcs.isRepo',
  vcsFindRepos: 'vcs.findRepos',
  vcsInit: 'vcs.init',
  vcsLsFiles: 'vcs.lsFiles',
  vcsStatus: 'vcs.status',
  vcsDiff: 'vcs.diff',
  vcsDiffStaged: 'vcs.diffStaged',
  vcsMonitorStatus: 'vcs.monitorStatus',
  vcsStage: 'vcs.stage',
  vcsUnstage: 'vcs.unstage',
  vcsCommit: 'vcs.commit',
  vcsPush: 'vcs.push',
  vcsPull: 'vcs.pull',
  vcsFetch: 'vcs.fetch',
  vcsLog: 'vcs.log',
  vcsBranchList: 'vcs.branchList',
  vcsBranchCreate: 'vcs.branchCreate',
  vcsBranchDelete: 'vcs.branchDelete',
  vcsCheckout: 'vcs.checkout',
  vcsStash: 'vcs.stash',
  vcsStashPop: 'vcs.stashPop',
  vcsDiscardFile: 'vcs.discardFile',
  vcsWorktreeList: 'vcs.worktreeList',
  vcsWorktreeAdd: 'vcs.worktreeAdd',
  vcsWorktreeAddFromPr: 'vcs.worktreeAddFromPr',
  vcsWorktreeRemove: 'vcs.worktreeRemove',
  vcsWorktreePrune: 'vcs.worktreePrune',
  vcsWorktreeStatus: 'vcs.worktreeStatus',
  vcsWorktreeReview: 'vcs.worktreeReview',
  vcsWorktreeMergeTo: 'vcs.worktreeMergeTo',
  vcsWorktreeUpdateFrom: 'vcs.worktreeUpdateFrom',
  vcsCreatePr: 'vcs.createPr',
  vcsPrStatus: 'vcs.prStatus',
  vcsPrList: 'vcs.prList',

  // --- agent (pi coding agent) --- pi's stdout lines / exit stream back as evt
  // frames keyed by the agent id; the daemon is a dumb pipe (never parses pi's
  // protocol). ensurePi installs the pi tarball on the host before the first start.
  agentEnsurePi: 'agent.ensurePi',
  agentStart: 'agent.start', // params [opts incl. id]; lines/exit arrive as evt frames keyed by id
  agentWriteLine: 'agent.writeLine',
  agentStop: 'agent.stop',

  // --- server (long-lived HTTP server children for server-backed extensions) ---
  // stdout/stderr + exit stream back as evt frames keyed by the caller-generated
  // id. server.start resolves only after the daemon's ready probe passes.
  serverStart: 'server.start', // params [opts incl. id]; output/exit arrive as evt frames keyed by id
  serverStop: 'server.stop',

  // --- tunnel (raw TCP bridge to a server child's loopback port) ---
  // data/close stream back as evt frames keyed by the caller-generated connId.
  tunnelOpen: 'tunnel.open', // params [connId, port]; data/close arrive as evt frames keyed by connId
  tunnelWrite: 'tunnel.write',
  tunnelClose: 'tunnel.close',
  // The browser route (feature `browser.route`): a connection to any host:port
  // this host can reach, the name resolved here. Same data/close evt frames and
  // write/ack/close as tunnel.open.
  tunnelConnect: 'tunnel.connect', // params [connId, host, port]
  // Flow control (daemon→client credit window): the client acks decoded bytes it
  // has delivered to their destination, so the daemon can resume a socket it
  // paused once enough is outstanding. Fire-and-forget, like tunnel.write.
  tunnelAck: 'tunnel.ack', // params [connId, byteCount]; client→daemon
  // Reverse tunnel (CATE_API): a 127.0.0.1 listener on the daemon host whose
  // inbound connections are bridged BACK over the pipe. `connection` evts arrive
  // on the listenerId stream; each accepted connection's bytes use the SAME
  // data/close TunnelEvtPayload on a connId stream, and outbound bytes reuse
  // tunnel.write/tunnel.close.
  tunnelListen: 'tunnel.listen',         // params [listenerId]; returns { port }; connection evts on listenerId stream
  tunnelStopListen: 'tunnel.stopListen', // params [listenerId]
} as const

export type MethodName = (typeof Methods)[keyof typeof Methods]

/** Mirrors FsChangeType in main/runtime/types. Inlined here so protocol.ts
 *  stays dependency-light (it type-imports nothing from the main process). */
export type FsChangeType = 'create' | 'update' | 'delete'

/** Payload carried by a `file.watch` stream's evt frames. */
export type FsWatchEvtPayload =
  | { changedPath: string; type: FsChangeType }
  | { error: { message: string; code?: string } }

/** Payload carried by an `agent.start` stream's evt frames (keyed by agent id).
 *  `line` is one raw JSONL line of pi's stdout; the client parses pi's protocol. */
export type AgentEvtPayload =
  | { kind: 'line'; line: string }
  | { kind: 'exit'; code: number; stderr?: string }

/** Payload carried by an `agentHooks.subscribe` stream's evt frames: one
 *  normalized agent-CLI hook event (session identity / turn status /
 *  permission-wait), already correlated to a pty id daemon-side. */
export type AgentHookEvtPayload = AgentHookEvent

/** Payload carried by a `pty.create` stream's evt frames (keyed by the pty id). */
export type PtyEvtPayload =
  | { kind: 'data'; data: string }
  // `reason`: a join server's terminal ended because the server's own back end
  // connection closed (its quit), not on its own; absent from a back end and an
  // older server (Always-On Server Fixes REQ-022).
  | { kind: 'exit'; exitCode: number; reason?: 'connectionClosed' }

/** Payload carried by a `server.start` stream's evt frames (keyed by the server id). */
export type ServerEvtPayload =
  | { kind: 'output'; stream: 'stdout' | 'stderr'; chunk: string }
  | { kind: 'exit'; code: number | null; signal: string | null }

/** Payload carried by a `tunnel.open` stream's evt frames (keyed by the connId). */
export type TunnelEvtPayload =
  | { kind: 'data'; chunk: string }   // base64
  | { kind: 'close' }

/** Payload carried by a `tunnel.listen` stream's evt frames (keyed by the
 *  listenerId). One `connection` per inbound socket the daemon accepts; the
 *  accepted connection's bytes then stream as TunnelEvtPayload on the connId
 *  stream (and outbound bytes reuse tunnel.write/tunnel.close). */
export type TunnelListenEvtPayload = { kind: 'connection'; connId: string }

/** Payload carried by a `file.searchContent` stream's evt frames. `batch`
 *  delivers completed-file results as they arrive; `done` fires once with final
 *  stats (and an error string when the search failed). */
export type SearchEvtPayload =
  | { kind: 'batch'; files: SearchFileResult[] }
  | { kind: 'done'; stats: SearchStats; error?: string }
