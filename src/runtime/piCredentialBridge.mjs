import { URL } from 'node:url'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { setTimeout, clearTimeout } from 'node:timers'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'

/** Private subprotocol on the existing authenticated agent pipe. The SDK sees
 * only ordinary Pi commands; broker responses never reach its RPC dispatcher. */
export function createCredentialBridge(input, output, token) {
  if (!token) throw new Error('Desktop credential broker is required')
  const commands = new PassThrough()
  const pending = new Map()
  let seq = 0
  let closed = false
  let changes = Promise.resolve()
  let onChange = async () => {}
  const lines = createInterface({ input, terminal: false })
  lines.on('line', line => {
    let frame
    try { frame = JSON.parse(line) } catch { commands.write(line + '\n'); return }
    if (frame?.type === 'cate_credentials_changed') {
      changes = changes.then(async () => {
        let success = true
        try { await onChange() } catch { success = false }
        output.write(JSON.stringify({ type: 'response', id: frame.id, success, ...(success ? {} : { error: 'Credential status refresh unavailable; retry' }) }) + '\n')
      })
      return
    }
    if (frame?.type !== 'cate_credentials_response') {
      void changes.then(() => { if (!closed) commands.write(line + '\n') })
      return
    }
    const waiter = pending.get(frame.id)
    if (!waiter) return
    pending.delete(frame.id)
    clearTimeout(waiter.timer)
    if (frame.success) waiter.resolve(frame.data)
    else waiter.reject(new Error(frame.error || 'Desktop credential broker unavailable; retry'))
  })
  lines.on('close', () => {
    closed = true
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('Desktop connection closed; reconnect to retry'))
    }
    pending.clear()
    commands.end()
  })
  function request(operation, providerId, options) {
    options?.signal?.throwIfAborted()
    if (closed) return Promise.reject(new Error('Desktop connection unavailable; retry'))
    const id = `auth-${++seq}`
    return new Promise((resolve, reject) => {
      const finish = fn => value => {
        options?.signal?.removeEventListener('abort', abort)
        fn(value)
      }
      const abort = () => {
        const waiter = pending.get(id)
        if (!waiter) return
        pending.delete(id)
        clearTimeout(waiter.timer)
        waiter.reject(options.signal.reason ?? new Error('Credential request cancelled'))
      }
      const timer = setTimeout(() => {
        pending.delete(id)
        finish(reject)(new Error('Desktop credential request timed out; retry'))
      }, 30_000)
      pending.set(id, { resolve: finish(resolve), reject: finish(reject), timer })
      options?.signal?.addEventListener('abort', abort, { once: true })
      output.write(JSON.stringify({ type: 'cate_credentials', version: 1, token, id, request: { operation, ...(providerId ? { providerId } : {}) } }) + '\n')
    })
  }
  return { commands, credentials: credentialStore(request), onChange: listener => { onChange = listener } }
}

function credentialStore(request) {
  return {
    read: (providerId, options) => request('read', providerId, options),
    list: options => request('list', undefined, options),
    // Pi enters modify when its early-expiry check fires. The desktop performs
    // the serialized recheck/refresh instead of running the local callback.
    modify: (providerId, refresh, options) => {
      void refresh // Deliberately never execute a provider refresh in the session.
      return request('read', providerId, options)
    },
    delete: async () => { throw new Error('Manage provider sign-in in CoOperate Settings') },
  }
}

/** Extensions can spawn print-mode children with stdin ignored. They share a
 * short-lived, authenticated loopback relay owned by their parent process;
 * the parent still resolves every request over its private desktop pipe. */
export async function createChildCredentialRelay(credentials) {
  const token = randomBytes(32).toString('hex')
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/' || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401); res.end(); return
    }
    try {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 1024) { res.writeHead(413); res.end(); return }
      }
      const request = JSON.parse(body)
      if (request.operation !== 'list' && !(request.operation === 'read' && typeof request.providerId === 'string' && request.providerId.length <= 200)) {
        res.writeHead(400); res.end(); return
      }
      const data = request.operation === 'list' ? await credentials.list() : await credentials.read(request.providerId)
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify({ success: true, data }))
    } catch {
      res.writeHead(503); res.end('{"success":false}')
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  return { url: `http://127.0.0.1:${server.address().port}/`, token, close: () => server.close() }
}

export function childCredentialStore(url, token) {
  const endpoint = new URL(url)
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !token) throw new Error('Invalid parent credential relay')
  return credentialStore(async (operation, providerId, options) => {
    const response = await globalThis.fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, providerId }),
      signal: globalThis.AbortSignal.any([globalThis.AbortSignal.timeout(30_000), ...(options?.signal ? [options.signal] : [])]),
    })
    if (!response.ok) throw new Error('Parent credential connection unavailable; retry')
    return (await response.json()).data
  })
}
