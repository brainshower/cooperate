// =============================================================================
// The join bridge (Always-On Server REQ-001 AC5, Spec §7.2 "Bridge"): a mode of
// the shipped back end program, `runtime.cjs --bridge <socket>`, that the
// joining app runs over SSH (through the launcher the server app writes in its
// serve folder). It connects its stdio to the server app's join socket, byte for
// byte; it knows nothing of the frames.
//
//   - No socket answers (none there, or a stale one nobody listens on): prints
//     BRIDGE_NOT_RUNNING on stderr and exits with BRIDGE_EXIT.notRunning, so the
//     joining app may run the start command (REQ-002) and try again.
//   - Any other failure to connect: BRIDGE_FAILED, BRIDGE_EXIT.failed.
//   - stdin closes (the SSH session ended): closes the socket and exits 0.
//   - The server closes the socket (it quit, or marked this screen gone): exits 0.
//
// Nothing electron here: it is bundled into runtime.cjs.
// =============================================================================

import net from 'node:net'
import { BRAND } from '../shared/brand'

/** Stable markers on stderr, the first line the joining app reads there. */
export const BRIDGE_NOT_RUNNING = `${BRAND.pinned.envPrefix}JOIN_NOT_RUNNING`
export const BRIDGE_FAILED = `${BRAND.pinned.envPrefix}JOIN_FAILED`

/** Exit codes. 2 is the back end's own "missing --root"; these stay clear of it
 *  and of the shell's 126/127 (a launcher missing after a clean quit gives 127,
 *  which the joining app also reads as "not running"). */
export const BRIDGE_EXIT = {
  ended: 0,
  usage: 64,
  notRunning: 69,
  failed: 70,
} as const

const NOT_RUNNING_CODES = new Set(['ENOENT', 'ECONNREFUSED'])

export interface BridgeIo {
  stdin: NodeJS.ReadableStream
  stdout: NodeJS.WritableStream
  stderr: NodeJS.WritableStream
  exit(code: number): void
  connect?: (socketPath: string) => net.Socket
}

/** The argument after `--bridge`, or null when the program wasn't asked to bridge. */
export function bridgeSocketArg(argv: readonly string[]): string | null | undefined {
  const at = argv.indexOf('--bridge')
  if (at === -1) return undefined
  const socket = argv[at + 1]
  return socket && !socket.startsWith('--') ? socket : null
}

export function runBridge(socketPath: string, io: BridgeIo): void {
  const socket = (io.connect ?? ((p: string) => net.createConnection(p)))(socketPath)
  let connected = false
  let finished = false
  const finish = (code: number, marker?: string): void => {
    if (finished) return
    finished = true
    io.stdin.removeAllListeners('data')
    socket.destroy()
    const leave = () => io.exit(code)
    if (marker) io.stderr.write(`${marker}\n`, leave)
    else io.stdout.write('', leave)
  }

  socket.on('connect', () => {
    connected = true
    io.stdin.on('data', (chunk: Buffer | string) => { socket.write(chunk) })
    io.stdin.resume()
  })
  socket.on('data', chunk => { io.stdout.write(chunk) })
  socket.on('error', (error: NodeJS.ErrnoException) => {
    if (connected) { finish(BRIDGE_EXIT.ended); return }
    if (NOT_RUNNING_CODES.has(error.code ?? '')) finish(BRIDGE_EXIT.notRunning, BRIDGE_NOT_RUNNING)
    else finish(BRIDGE_EXIT.failed, `${BRIDGE_FAILED} ${error.code ?? ''}`.trim())
  })
  socket.on('close', () => finish(BRIDGE_EXIT.ended))
  const stdinGone = () => {
    if (!connected) { finish(BRIDGE_EXIT.ended); return }
    socket.end()
    // The server closes its side on our end; don't wait on it for long.
    const timer = setTimeout(() => finish(BRIDGE_EXIT.ended), 2_000)
    timer.unref?.()
  }
  io.stdin.on('end', stdinGone)
  io.stdin.on('close', stdinGone)
}
