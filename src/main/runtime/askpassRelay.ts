// =============================================================================
// The askpass relay (Remote Works Like Local REQ-015, REQ-016; Spec §7.4;
// INV-01). OpenSSH asks every sign-in question (a password, a one-time code, a
// key's passphrase) through its askpass program, one at a time, with the
// server's own wording (ASSUMPTION-03). For the one sign-in run of an attempt,
// CoOperate is that program: a tiny helper OpenSSH starts per question, which
// sends the question over a socket in a private folder to the attempt here and
// writes the answer back to OpenSSH on its own output.
//
// So an answer goes only: the screen → this process's memory → the socket →
// the helper's output pipe → OpenSSH. It is never put in a file, an argument or
// any process's environment (the helper's environment names only the socket).
// The folder is the caller's alone (0700) and removed on close.
//
// The helper is plain Node run by this executable (`ELECTRON_RUN_AS_NODE`, as
// sshTransport.ts's passphrase helper). OpenSSH starts it through a two-line
// `sh` launcher in the same private folder, which sets `ELECTRON_RUN_AS_NODE`
// and `NODE_OPTIONS` for the helper alone: `ssh`'s own environment, which a
// ProxyJump or ProxyCommand child inherits, carries neither (GAP-005). Node
// treats OpenSSH's question (its first argument) as a script path, resolved
// against the working folder: the helper takes that folder back off, and keeps
// Node from stopping at "no such script" while it waits for the answer.
// =============================================================================

import { createServer, type Server, type Socket } from 'node:net'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { appTempFolder } from '../../shared/appTempFolder'

/** What OpenSSH asks: its words, and `SSH_ASKPASS_PROMPT` ('' a question, `confirm` a yes/no, `none` a notice). */
export interface AskpassQuestion {
  prompt: string
  kind: '' | 'confirm' | 'none'
}

/** The answer to a question, or null to answer nothing (OpenSSH then gives up that question). */
export type AskpassAnswerer = (question: AskpassQuestion) => Promise<string | null>

export interface AskpassRelay {
  /** The environment OpenSSH needs to ask through the relay (no secret in it). */
  env: Record<string, string>
  /** The folder OpenSSH should run in (the helper reads questions relative to it). */
  cwd: string
  close(): Promise<void>
}

const HELPER = `'use strict'
const net = require('net')
const path = require('path')
let answered = false
process.on('uncaughtException', error => {
  if (!answered && error && error.code === 'MODULE_NOT_FOUND') return
  process.exit(1)
})
let prompt = process.argv[1] || ''
const here = process.cwd() + path.sep
if (prompt.startsWith(here)) prompt = prompt.slice(here.length)
const kind = process.env.SSH_ASKPASS_PROMPT || ''
const socket = net.connect(process.env.${ENV_NAMES.SSH_ASKPASS_RELAY} || '')
let text = ''
socket.on('connect', () => socket.write(JSON.stringify({ prompt, kind }) + '\\n'))
socket.on('data', chunk => {
  text += chunk
  const end = text.indexOf('\\n')
  if (end < 0) return
  answered = true
  let reply = null
  try { reply = JSON.parse(text.slice(0, end)) } catch { process.exit(1) }
  socket.destroy()
  if (!reply || typeof reply.answer !== 'string') process.exit(1)
  process.stdout.write(reply.answer + '\\n', () => process.exit(0))
})
socket.on('error', () => process.exit(1))
socket.on('close', () => { if (!answered) process.exit(1) })
`

/** A word for `sh`, single-quoted. */
const shellWord = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** The launcher OpenSSH runs as its askpass program: the helper, with Node's switches for it alone. */
function launcher(execPath: string, helper: string): string {
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 NODE_OPTIONS=${shellWord(`--require="${helper}"`)} exec ${shellWord(execPath)} "$@"\n`
}

function parseQuestion(line: string): AskpassQuestion | null {
  try {
    const value = JSON.parse(line) as { prompt?: unknown; kind?: unknown }
    if (typeof value.prompt !== 'string') return null
    const kind = value.kind === 'confirm' || value.kind === 'none' ? value.kind : ''
    return { prompt: value.prompt.slice(0, 2_000), kind }
  } catch {
    return null
  }
}

/** Open a relay whose questions `answer` answers, for one sign-in run. */
export async function openAskpassRelay(answer: AskpassAnswerer, opts: { execPath?: string; baseDir?: string } = {}): Promise<AskpassRelay> {
  const dir = await mkdtemp(join(opts.baseDir ?? appTempFolder(), 'askpass-'))
  await chmod(dir, 0o700)
  const helper = join(dir, 'relay.js')
  await writeFile(helper, HELPER, { mode: 0o600 })
  // Windows isn't built now; there the launcher would be a .cmd file.
  const askpass = join(dir, 'askpass')
  await writeFile(askpass, launcher(opts.execPath ?? process.execPath, helper), { mode: 0o700 })
  // Windows isn't built now; there a named pipe would stand in for the socket.
  const socketPath = join(dir, 'relay.sock')
  const sockets = new Set<Socket>()
  const server: Server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => { /* the helper went away */ })
    let text = ''
    socket.on('data', chunk => {
      text += chunk.toString('utf8')
      const end = text.indexOf('\n')
      if (end < 0) { if (text.length > 8_192) socket.destroy(); return }
      const question = parseQuestion(text.slice(0, end))
      text = ''
      if (!question) { socket.destroy(); return }
      // A notice needs no answer; a yes/no (a host key, never asked: checking is strict) is no.
      const reply = question.kind === 'none' ? Promise.resolve('') : question.kind === 'confirm' ? Promise.resolve(null) : answer(question)
      void reply.then(
        value => { if (!socket.destroyed) socket.end(`${JSON.stringify({ answer: value })}\n`) },
        () => { if (!socket.destroyed) socket.end(`${JSON.stringify({ answer: null })}\n`) },
      )
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  await chmod(socketPath, 0o600).catch(() => {})
  let closed = false
  return {
    cwd: dir,
    env: {
      SSH_ASKPASS: askpass,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY || 'cate:0',
      [ENV_NAMES.SSH_ASKPASS_RELAY]: socketPath,
    },
    async close() {
      if (closed) return
      closed = true
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    },
  }
}
