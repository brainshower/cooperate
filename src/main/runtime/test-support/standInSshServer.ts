// =============================================================================
// The stand-in SSH server (Remote Works Like Local Test Plan §2.3; Spec
// ASSUMPTION-04). A real sshd can't check a made-up password without a real
// account (INV-08), so the password, second step, wrong password, tries used up
// and keys-only cases run against this: an SSH server in Node (the `ssh2` dev
// dependency) on loopback that
//
//   - accepts one made-up account and password;
//   - asks a made-up one-time code after the password when told to (the
//     password is a partial success, then keyboard-interactive, as PAM's second
//     step looks to OpenSSH);
//   - drops the connection after N wrong passwords;
//   - offers public key sign-in only when told to;
//   - signs in a key found in `<home>/.ssh/authorized_keys`, read at each try,
//     so a key a sign-in added there works on the next connection;
//   - runs a command with `sh -c` under the temporary home (HOME set to it).
//
// Test only: never imported by the app, never bundled.
// =============================================================================

import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createHash, timingSafeEqual } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2, { type AuthContext, type Connection } from 'ssh2'

const { Server, utils } = ssh2

export interface StandInOptions {
  /** The made-up account. */
  user: string
  /** Its made-up password. */
  password: string
  /** A one-time code asked after the right password, with the server's own wording. */
  secondStep?: { prompt: string; code: string }
  /** Wrong passwords before the server drops the connection. Default 3. */
  maxTries?: number
  /** Offer public key sign-in only (no password, no keyboard). */
  keysOnly?: boolean
  /** The temporary home: its `.ssh/authorized_keys` signs keys in; commands run here. */
  home: string
}

export interface StandInServer {
  port: number
  /** The host key's public line (`ssh-ed25519 AAAA…`). */
  hostPublicKey: string
  /** Its SHA256 fingerprint as OpenSSH prints it. */
  hostFingerprint: string
  /** What happened, in order: sign-in methods tried and their results, commands run. Never a password. */
  events: string[]
  close(): Promise<void>
}

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Public keys in an `authorized_keys` text, as `type base64` pairs. */
async function authorizedBlobs(home: string): Promise<Set<string>> {
  const text = await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8').catch(() => '')
  const blobs = new Set<string>()
  for (const line of text.split('\n')) {
    const match = /(ssh-[a-z0-9-]+|ecdsa-sha2-[a-z0-9-]+)\s+([A-Za-z0-9+/=]+)/.exec(line)
    if (match) blobs.add(match[2]!)
  }
  return blobs
}

export async function startStandInSshServer(opts: StandInOptions): Promise<StandInServer> {
  const keyDir = await mkdtemp(join(tmpdir(), 'stand-in-host-key-'))
  const keyPath = join(keyDir, 'host_key')
  let privateKey: Buffer
  let publicKey: string
  try {
    // ssh2's key generator strips leading zero bytes from some Ed25519 public keys.
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath])
    ;[privateKey, publicKey] = await Promise.all([readFile(keyPath), readFile(`${keyPath}.pub`, 'utf8')])
  } finally {
    await rm(keyDir, { recursive: true, force: true })
  }
  const [keyType, encoded] = publicKey.trim().split(/\s+/)
  const blob = Buffer.from(encoded, 'base64')
  const hostPublicKey = `${keyType} ${encoded}`
  const hostFingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
  const events: string[] = []
  const maxTries = opts.maxTries ?? 3
  const methods = (): Array<'publickey' | 'password'> => opts.keysOnly ? ['publickey'] : ['publickey', 'password']
  const connections = new Set<Connection>()

  const server = new Server({ hostKeys: [privateKey] }, client => {
    connections.add(client)
    client.on('close', () => connections.delete(client))
    client.on('error', () => { /* the client went away */ })
    let wrong = 0
    let passwordDone = false
    client.on('authentication', (ctx: AuthContext) => {
      if (ctx.username !== opts.user) { events.push(`refused account ${ctx.method}`); ctx.reject(methods()); return }
      if (ctx.method === 'publickey') {
        void authorizedBlobs(opts.home).then(blobs => {
          const known = blobs.has(ctx.key.data.toString('base64'))
          if (!known) { events.push('publickey refused'); ctx.reject(passwordDone ? ['keyboard-interactive'] : methods()); return }
          if (!ctx.signature) { ctx.accept(); return }
          const key = utils.parseKey(Buffer.concat([Buffer.from(`${ctx.key.algo} `), Buffer.from(ctx.key.data.toString('base64'))]))
          if (key instanceof Error || !ctx.blob || !key.verify(ctx.blob, ctx.signature, ctx.hashAlgo)) {
            events.push('publickey bad signature'); ctx.reject(methods()); return
          }
          events.push('publickey accepted')
          ctx.accept()
        })
        return
      }
      if (ctx.method === 'password' && !opts.keysOnly && !passwordDone) {
        if (sameText(ctx.password, opts.password)) {
          if (opts.secondStep) {
            passwordDone = true
            events.push('password accepted, second step asked')
            ctx.reject(['keyboard-interactive'], true)
            return
          }
          events.push('password accepted')
          ctx.accept()
          return
        }
        wrong += 1
        events.push('password refused')
        if (wrong >= maxTries) { events.push('tries used up'); ctx.reject([]); client.end(); return }
        ctx.reject(methods())
        return
      }
      if (ctx.method === 'keyboard-interactive' && passwordDone && opts.secondStep) {
        const step = opts.secondStep
        ctx.prompt([{ prompt: step.prompt, echo: true }], answers => {
          if (sameText(answers[0] ?? '', step.code)) { events.push('second step accepted'); ctx.accept(); return }
          events.push('second step refused')
          ctx.reject([])
          client.end()
        })
        return
      }
      ctx.reject(passwordDone ? ['keyboard-interactive'] : methods())
    })
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept()
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec()
          events.push('command run')
          const child = spawn('sh', ['-c', info.command], { cwd: opts.home, env: { HOME: opts.home, PATH: process.env.PATH ?? '/usr/bin:/bin' } })
          stream.pipe(child.stdin)
          child.stdout.pipe(stream, { end: false })
          child.stderr.pipe(stream.stderr, { end: false })
          child.on('close', code => { stream.exit(code ?? 1); stream.end() })
        })
      })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('the stand-in server has no port')
  return {
    port: address.port,
    hostPublicKey,
    hostFingerprint,
    events,
    close: () => new Promise<void>(resolve => {
      for (const client of connections) client.end()
      server.close(() => resolve())
    }),
  }
}
