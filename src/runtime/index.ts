// =============================================================================
// cate-runtime daemon entry. Runs as a standalone Node program — locally as a
// child process, on a server over SSH exec, or inside WSL — and speaks the
// LF-JSON runtime protocol over stdio. stdin carries `req` frames; stdout
// carries `hello` / `res` / `evt` frames. Nothing electron is imported here, so
// this bundles into a runtime-agnostic file (see build/esbuild.config.mjs).
//
// Usage: cate-runtime --root <abs-path> --id <runtimeId>
//        cate-runtime --bridge <join socket>   (joinBridge.ts: stdio to the
//        server app's join socket, nothing else)
// =============================================================================

import { addAllowedRoot } from '../main/ipc/pathValidation'
import { RpcServer } from './rpcServer'
import { buildDaemonRuntime } from './capabilities'
import { hostExtensionsRoot } from './capabilities/extensions'
import { reapOrphanServers } from './capabilities/server'
import { applyLoginEnv } from './loginEnv'
import { BRIDGE_EXIT, bridgeSocketArg, runBridge } from './joinBridge'

interface DaemonArgs {
  root: string
  id: string
  idleSuspend: boolean
}

function parseArgs(argv: string[]): DaemonArgs {
  let root = ''
  let id = 'remote'
  let idleSuspend = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root') root = argv[++i] ?? ''
    else if (a === '--id') id = argv[++i] ?? id
    else if (a === '--idle-suspend') idleSuspend = true
  }
  if (!root) {
    // eslint-disable-next-line brand/no-hardcoded-brand -- the daemon's program name (the cate-runtime build artifact), internal
    process.stderr.write('cate-runtime: --root <abs-path> is required\n')
    process.exit(2)
  }
  return { root, id, idleSuspend }
}

async function main(): Promise<void> {
  // Bridge mode first: no back end, no login env, no sandbox (Always-On Server §7.2).
  const bridgeSocket = bridgeSocketArg(process.argv.slice(2))
  if (bridgeSocket === null) {
    // eslint-disable-next-line brand/no-hardcoded-brand -- the daemon's program name (the cate-runtime build artifact), internal
    process.stderr.write('cate-runtime: --bridge <socket path> is required\n')
    process.exit(BRIDGE_EXIT.usage)
  }
  if (bridgeSocket) {
    runBridge(bridgeSocket, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, exit: code => process.exit(code) })
    return
  }

  const args = parseArgs(process.argv.slice(2))

  // Merge the user's login-shell env over process.env (skipped when the
  // launcher already resolved it — see loginEnv.ts). Awaited so the very first
  // spawn sees the same PATH a local daemon gets from getShellEnv().
  await applyLoginEnv()

  // The daemon's filesystem sandbox: its workspace root (plus the system temp
  // dir, which pathValidation always allows). Everything the client asks for is
  // validated against this on the daemon side — the authoritative check, since
  // only the daemon can realpath its own filesystem.
  addAllowedRoot(args.root, args.id)

  // The per-host extensions install root (~/.cooperate/extensions) is also allowed,
  // independent of the workspace root: extensions are installed once per host and
  // shared across that host's workspaces. Registered here so static serving and
  // server-cwd validation succeed after a daemon restart even before any
  // re-provision call runs.
  addAllowedRoot(hostExtensionsRoot(), args.id)

  // Reap extension processes left by a previous run with the same root and ID.
  // A hard crash may skip killAll(). Best-effort
  // SIGKILL of the recorded pids, then clears the pid file. Runs BEFORE serving so
  // a restart never accumulates leaked servers. (createServerCapability records
  // pids under the same root and ID, so the live capability agrees.)
  reapOrphanServers(args.id, args.root)

  const { runtime, process: proc, killAll } = buildDaemonRuntime({
    id: args.id,
    root: args.root,
    idleSuspend: args.idleSuspend,
  })
  const server = new RpcServer(runtime, (line) => process.stdout.write(line))

  // Reap every live pty's process group + every server child / tunnel socket so
  // quitting the app (which kills this daemon) doesn't orphan dev-server or
  // extension-server children. Run before exit on every path.
  const shutdown = (): void => {
    proc.killAllGroups()
    killAll()
    server.dispose()
    process.exit(0)
  }

  process.stdin.setEncoding('utf-8')
  process.stdin.on('data', (chunk) => server.handleChunk(chunk))
  process.stdin.on('close', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  server.start()
}

void main()
