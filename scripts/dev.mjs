// Capture below the JavaScript logger: native Electron/macOS writes go directly
// to inherited stdout/stderr. Keep terminal bytes unchanged; decode only the log.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

export function pruneSessions(root, keep = 5) {
  const completed = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    try {
      const stateFile = path.join(dir, 'session.json')
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      if (!Number.isInteger(state.pid) || state.pid <= 0 || typeof state.startedAt !== 'string'
        || (state.completedAt !== undefined && typeof state.completedAt !== 'string')) continue
      if (!state.completedAt && alive(state.pid)) continue
      completed.push({ dir, time: state.completedAt ?? state.startedAt })
    } catch { /* Leave unknown directories alone. */ }
  }
  completed.sort((a, b) => b.time.localeCompare(a.time))
  for (const { dir } of completed.slice(keep)) fs.rmSync(dir, { recursive: true, force: true })
}

export function createSessionLog({ root = path.join(ROOT, '.dev-logs'), maxBytes = 5 * 1024 * 1024,
  warn = message => process.stderr.write(message) } = {}) {
  const state = { pid: process.pid, startedAt: new Date().toISOString() }
  const dir = path.join(root, `${state.startedAt.replace(/[:.]/g, '-')}-${process.pid}`)
  const file = path.join(dir, 'native.jsonl')
  let enabled = true
  let size = 0
  function guard(action) {
    if (!enabled) return
    try { action() } catch (error) {
      enabled = false
      warn(`[dev] Native logging disabled: ${error.message}\n`)
    }
  }
  guard(() => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(state), { mode: 0o600 })
    fs.writeFileSync(file, '', { mode: 0o600 })
    pruneSessions(root)
  })
  return {
    file,
    get enabled() { return enabled },
    write(stream, text) {
      guard(() => {
        // Bound each JSON record, including escaping overhead. No newline buffer:
        // even native output without a trailing newline is saved immediately.
        const limit = Math.min(4096, Math.max(1, Math.floor((maxBytes - 128) / 12)))
        for (let offset = 0; offset < text.length; offset += limit) {
          const record = JSON.stringify({ timestamp: new Date().toISOString(), stream, text: text.slice(offset, offset + limit) }) + '\n'
          const bytes = Buffer.byteLength(record)
          if (size + bytes > maxBytes) {
            fs.renameSync(file, `${file}.previous`)
            fs.writeFileSync(file, '', { mode: 0o600 })
            size = 0
          }
          fs.appendFileSync(file, record)
          size += bytes
        }
      })
    },
    close() {
      guard(() => {
        state.completedAt = new Date().toISOString()
        fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(state), { mode: 0o600 })
        pruneSessions(root)
      })
    },
  }
}

export function launchDev({ command = process.execPath, args, cwd = ROOT, env = process.env,
  log = createSessionLog(), stdout = process.stdout, stderr = process.stderr } = {}) {
  const cli = path.join(path.dirname(require.resolve('electron-vite/package.json')), 'bin/electron-vite.js')
  args ??= [cli, 'dev', ...process.argv.slice(2)]
  if (log.enabled) stderr.write(`[dev] Native diagnostics: ${log.file}\n`)
  log.write('launcher', `Starting development session: pid=${process.pid} platform=${process.platform} os=${os.release()} arch=${process.arch} node=${process.versions.node}\n`)
  // Own group on POSIX lets a signal to this wrapper reach Electron and Vite,
  // including when the wrapper is stopped by a script rather than a terminal.
  const childEnv = stdout.isTTY && env.FORCE_COLOR === undefined ? { ...env, FORCE_COLOR: '1' } : env
  const child = spawn(command, args, { cwd, env: childEnv, detached: process.platform !== 'win32', stdio: ['inherit', 'pipe', 'pipe'] })
  const handlers = new Map()
  let requestedSignal
  let spawnFailed = false
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const handler = () => {
      requestedSignal ??= signal
      try {
        if (process.platform === 'win32') {
          // Node's kill() only terminates the immediate process on Windows.
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
          killer.on('error', error => log.write('launcher', `Signal forwarding failed: ${error.message}\n`))
        } else process.kill(-child.pid, signal)
      } catch (error) { if (error.code !== 'ESRCH') log.write('launcher', `Signal forwarding failed: ${error.message}\n`) }
    }
    handlers.set(signal, handler)
    process.on(signal, handler)
  }
  for (const [name, output] of [['stdout', stdout], ['stderr', stderr]]) {
    const decoder = new StringDecoder('utf8')
    child[name].on('data', chunk => {
      // Respect terminal backpressure; the file writer is bounded and synchronous.
      if (!output.write(chunk)) {
        child[name].pause()
        output.once('drain', () => child[name].resume())
      }
      log.write(name, decoder.write(chunk))
    })
    child[name].on('end', () => log.write(name, decoder.end()))
  }
  return new Promise(resolve => {
    child.once('error', error => {
      spawnFailed = true
      stderr.write(`[dev] Failed to launch: ${error.message}\n`)
      log.write('launcher', `Failed to launch: ${error.message}\n`)
    })
    child.once('close', (code, signal) => {
      for (const [name, handler] of handlers) process.removeListener(name, handler)
      const exitSignal = requestedSignal ?? signal
      log.write('launcher', `Development session ended: code=${code} signal=${exitSignal ?? 'none'}\n`)
      log.close()
      resolve({ code: spawnFailed ? 1 : code ?? (exitSignal ? 128 + os.constants.signals[exitSignal] : 1), signal: exitSignal })
    })
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, signal } = await launchDev()
  if (signal && process.platform !== 'win32') process.kill(process.pid, signal)
  else process.exitCode = code
}
