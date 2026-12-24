import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from './testTempFolder.mjs'

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'"
const validHost = /^(?:[a-z0-9_.-]+@)?[a-z0-9][a-z0-9_.-]*$/i

export function sshLocator(value) {
  const match = /^ssh:\/\/([^/]+)(\/.*)$/.exec(value)
  if (!match || !validHost.test(match[1])) throw new Error('Expected ssh://<configured host>/<absolute path>.')
  const remotePath = decodeURIComponent(match[2])
  if (/[\r\n\0]/.test(remotePath)) throw new Error('The SSH path contains an invalid character.')
  return { host: match[1], remotePath }
}

export function createEpisodeFileAccess({ ssh = 'ssh', timeout = 10_000, warn = () => {} } = {}) {
  let scratch
  const mounts = new Map()
  const fetched = new Set()
  const missing = new Set()
  const metadata = new Map()
  const listings = new Map()
  // Why a remote file could not be read: the SSH error, or that nothing is at the path.
  const problems = new Map()

  // `shown` is where the copy really lives (an ssh:// address or a cooperate-runtime://
  // locator); episodes name it instead of the temporary copy, which is deleted at the end.
  function mount(host, remotePath, shown = `ssh://${host}${remotePath}`) {
    if (!validHost.test(host) || !path.posix.isAbsolute(remotePath) || /[\r\n\0]/.test(remotePath)) {
      throw new Error('Expected a configured SSH host and an absolute remote path.')
    }
    const id = JSON.stringify([host, remotePath])
    if (mounts.has(id)) return mounts.get(id).local
    scratch ??= fs.realpathSync(makeTestTemp('harness-ssh-'))
    const local = path.join(scratch, String(mounts.size))
    mounts.set(id, { local, host, remotePath, shown })
    return local
  }

  function remote(file) {
    for (const entry of mounts.values()) {
      const relative = path.relative(entry.local, file)
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue
      return { host: entry.host, remotePath: path.posix.join(entry.remotePath, ...relative.split(path.sep)) }
    }
  }

  function request(target, command, fd) {
    const result = spawnSync(ssh, [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=yes',
      '--', target.host, command
    ], { timeout, encoding: 'utf8', stdio: ['ignore', fd ?? 'pipe', 'pipe'] })
    if (result.error || result.status !== 0 && result.status !== 4) {
      const reason = (result.error?.code === 'ETIMEDOUT' ? 'timed out' : result.error?.message
        ?? result.stderr?.trim().split('\n')[0]) || 'SSH failed'
      result.reason = reason
      warn(`ssh://${target.host}${target.remotePath}: ${reason}. Copy the file locally if this host is unavailable.`)
    }
    return result
  }

  function unreadable(file, target, result) {
    const reason = result.reason ?? `nothing is at ${target.remotePath} on ${target.host}`
    problems.set(path.resolve(file), reason)
    return Object.assign(new Error(`Could not read ${target.host}:${target.remotePath}: ${reason}`), { code: 'ENOENT', reason })
  }

  function statSync(file) {
    const target = remote(file)
    if (!target) return fs.statSync(file)
    const key = path.resolve(file)
    if (!metadata.has(key)) {
      const name = shellQuote(target.remotePath)
      const result = request(target, `if test -d ${name}; then printf 'dir '; elif test -f ${name}; then printf 'file '; else exit 4; fi; stat -c %Y ${name} 2>/dev/null || stat -f %m ${name}`)
      const match = /^(dir|file) (\d+)\s*$/.exec(result.stdout ?? '')
      metadata.set(key, match && { isDirectory: () => match[1] === 'dir', isFile: () => match[1] === 'file', mtimeMs: Number(match[2]) * 1000 })
      if (!match) unreadable(file, target, result)
    }
    const found = metadata.get(key)
    if (!found) throw unreadable(file, target, { reason: problems.get(key) })
    return found
  }

  function obtain(file) {
    const target = remote(file)
    if (!target || fetched.has(file)) return file
    if (missing.has(file)) throw unreadable(file, target, { reason: problems.get(path.resolve(file)) })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const fd = fs.openSync(file, 'wx', 0o600)
    let result
    try { result = request(target, `cat ${shellQuote(target.remotePath)}`, fd) }
    finally { fs.closeSync(fd) }
    if (result.status !== 0) {
      fs.unlinkSync(file)
      missing.add(file)
      throw unreadable(file, target, result)
    }
    fetched.add(file)
    return file
  }

  return {
    mount,
    mounts: () => [...mounts.values()].map(({ local, shown }) => ({ local, shown })),
    problem: file => problems.get(path.resolve(file)),
    close: () => { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }) },
    fs: {
      ...fs,
      existsSync(file) { if (!remote(file)) return fs.existsSync(file); try { statSync(file); return true } catch { return false } },
      statSync,
      realpathSync(file) { return remote(file) ? path.resolve(file) : fs.realpathSync(file) },
      readdirSync(file) {
        const target = remote(file)
        if (!target) return fs.readdirSync(file)
        if (!listings.has(file)) {
          const result = request(target, `ls -1A ${shellQuote(target.remotePath)}`)
          if (result.status !== 0) throw new Error(`Could not list ${target.host}:${target.remotePath}`)
          listings.set(file, result.stdout.split('\n').filter(name => name && name !== '.' && name !== '..' && !name.includes('/')))
        }
        return listings.get(file)
      },
      readFileSync(file, ...args) { return fs.readFileSync(obtain(file), ...args) },
      openSync(file, flags) { return fs.openSync(obtain(file), flags) }
    }
  }
}
