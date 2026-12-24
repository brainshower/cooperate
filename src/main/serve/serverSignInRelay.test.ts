// A joined server's sign-in finished from this computer's browser (Always-On
// Server REQ-012 AC3; Test Plan T-U-23.3.38, GAP-051): while the server's sign-in
// is open, this computer listens on the loopback address the provider sends the
// browser back to, and hands that address to the server's "paste the final
// address" prompt. A method choice is answered with the browser sign-in.
import net from 'net'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { createSignInRelay, loopbackCallback } from './serverSignInRelay'

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as net.AddressInfo).port
      probe.close(() => resolve(port))
    })
  })
}

const authUrl = (port: number, path = '/callback') =>
  `https://claude.example/oauth/authorize?client_id=x&redirect_uri=${encodeURIComponent(`http://localhost:${port}${path}`)}&state=s1`

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10))
}

const pause = () => new Promise(resolve => setTimeout(resolve, 50))

const relays: Array<ReturnType<typeof createSignInRelay>> = []
const busy: net.Server[] = []
afterEach(async () => {
  for (const relay of relays.splice(0)) relay.closeAll()
  for (const server of busy.splice(0)) await new Promise(resolve => server.close(resolve))
})

function relay() {
  const answer = vi.fn(async (_promptId: string, _value: string) => {})
  const created = createSignInRelay({ answer })
  relays.push(created)
  return { relay: created, answer }
}

describe(loopbackCallback, () => {
  it('reads the loopback port and path from the sign-in address', () => {
    expect(loopbackCallback(authUrl(53692))).toStrictEqual({ port: 53692, path: '/callback' })
    expect(loopbackCallback(`https://auth.example/authorize?redirect_uri=${encodeURIComponent('http://127.0.0.1:1455/auth/callback')}`)).toStrictEqual({ port: 1455, path: '/auth/callback' })
  })

  it('ignores a sign-in that comes back to a web page, or has no return address', () => {
    expect(loopbackCallback(`https://auth.example/a?redirect_uri=${encodeURIComponent('https://console.example/code/callback')}`)).toBeNull()
    expect(loopbackCallback(`https://auth.example/a?redirect_uri=${encodeURIComponent('http://evil.example:80/cb')}`)).toBeNull()
    expect(loopbackCallback('https://auth.example/a')).toBeNull()
    expect(loopbackCallback('not an address')).toBeNull()
  })
})

describe(createSignInRelay, () => {
  it('hands the address the browser came back to to the server prompt, and says it is finished', async () => {
    const port = await freePort()
    const { relay: r, answer } = relay()
    r.onFlowEvent('anthropic', { type: 'auth', url: authUrl(port) })
    r.onFlowEvent('anthropic', { type: 'manualCode', promptId: 'p1' })
    await pause() // let the listener open
    const page = await fetch(`http://127.0.0.1:${port}/callback?code=c1&state=s1`)
    expect(page.status).toBe(200)
    await expect(page.text()).resolves.toContain('Sign-in finished')
    await until(() => answer.mock.calls.length > 0)
    expect(answer).toHaveBeenCalledWith('p1', `http://localhost:${port}/callback?code=c1&state=s1`)
    // The listener is closed once it has handed the address over.
    await expect(fetch(`http://127.0.0.1:${port}/callback?code=again`)).rejects.toThrow()
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('keeps an address that came back before the prompt, and hands it over when the prompt is asked', async () => {
    const port = await freePort()
    const { relay: r, answer } = relay()
    r.onFlowEvent('anthropic', { type: 'auth', url: authUrl(port) })
    await pause()
    await fetch(`http://127.0.0.1:${port}/callback?code=early`)
    expect(answer).not.toHaveBeenCalled()
    r.onFlowEvent('anthropic', { type: 'manualCode', promptId: 'p2' })
    await until(() => answer.mock.calls.length > 0)
    expect(answer).toHaveBeenCalledWith('p2', `http://localhost:${port}/callback?code=early`)
  })

  it('answers another path with Not Found and keeps waiting', async () => {
    const port = await freePort()
    const { relay: r, answer } = relay()
    r.onFlowEvent('openai-codex', { type: 'auth', url: authUrl(port, '/auth/callback') })
    r.onFlowEvent('openai-codex', { type: 'manualCode', promptId: 'p3' })
    await pause()
    expect((await fetch(`http://127.0.0.1:${port}/favicon.ico`)).status).toBe(404)
    expect(answer).not.toHaveBeenCalled()
    await fetch(`http://127.0.0.1:${port}/auth/callback?code=c3`)
    await until(() => answer.mock.calls.length > 0)
    expect(answer).toHaveBeenCalledWith('p3', `http://localhost:${port}/auth/callback?code=c3`)
  })

  it('chooses the browser sign-in when the server asks for a method', () => {
    const { relay: r, answer } = relay()
    r.onFlowEvent('openai-codex', { type: 'select', promptId: 'm1', message: 'Select OpenAI Codex login method:', options: [
      { id: 'browser', label: 'Browser login (default)' },
      { id: 'device-code', label: 'Device code login (headless)' },
    ] })
    expect(answer).toHaveBeenCalledWith('m1', 'browser')
  })

  it('leaves a choice with no browser sign-in unanswered', () => {
    const { relay: r, answer } = relay()
    r.onFlowEvent('x', { type: 'select', promptId: 'm2', message: 'Pick', options: [{ id: 'a', label: 'A' }] })
    expect(answer).not.toHaveBeenCalled()
  })

  it('does nothing when the port is already in use here', async () => {
    const holder = net.createServer()
    await new Promise<void>(resolve => holder.listen(0, '127.0.0.1', () => resolve()))
    busy.push(holder)
    const port = (holder.address() as net.AddressInfo).port
    const { relay: r, answer } = relay()
    expect(() => r.onFlowEvent('anthropic', { type: 'auth', url: authUrl(port) })).not.toThrow()
    r.onFlowEvent('anthropic', { type: 'manualCode', promptId: 'p4' })
    await pause()
    expect(answer).not.toHaveBeenCalled()
  })

  it('stops listening when the sign-in ends without coming back', async () => {
    const port = await freePort()
    const { relay: r, answer } = relay()
    r.onFlowEvent('anthropic', { type: 'auth', url: authUrl(port) })
    await pause()
    r.onFlowEvent('anthropic', { type: 'error', message: 'cancelled' })
    await pause()
    await expect(fetch(`http://127.0.0.1:${port}/callback?code=late`)).rejects.toThrow()
    expect(answer).not.toHaveBeenCalled()
  })

  it('listens for nothing when the sign-in returns to a web page', async () => {
    const { relay: r, answer } = relay()
    r.onFlowEvent('x', { type: 'auth', url: `https://auth.example/a?redirect_uri=${encodeURIComponent('https://console.example/cb')}` })
    r.onFlowEvent('x', { type: 'manualCode', promptId: 'p5' })
    expect(answer).not.toHaveBeenCalled()
  })
})
