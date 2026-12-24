// Pictures out and input back over the join channel's wire (Always-On Server
// Phase B, REQ-024 AC1, AC2, AC5; INV-05; the Phase A trial's adjust items 1, 2).
// Test Plan §4.8.1: always-on-server
//
// T-I-23.2.27: a screen's services (createScreenServices with the served
// browsers) behind the real RpcServer, a screen's RuntimeRpcClient and
// RemoteRuntime, joined back to back over the real framing, the bytes cut into
// small pieces as a slow link would: the screen gets each picture as raw bytes
// in a binary frame (no base64 on the wire), acknowledges it and only then gets
// the next; a click and typed text reach the page; nothing but pictures and the
// page's state reaches the screen. A page in Electron can't run under Vitest:
// the stand-in page (fakeServedPages.ts) plays Chromium; the real page is the
// E2E's (T-E-23.2.25).

import { describe, expect, it } from 'vitest'
import { RpcServer } from '../../runtime/rpcServer'
import { RuntimeRpcClient } from '../runtime/rpcClient'
import { RemoteRuntime } from '../runtime/RemoteRuntime'
import { createScreenServices, type ServedDeps } from '../serve/chatsServed'
import type { Runtime, ServeEvent } from '../runtime/types'
import { createServedBrowsers, SERVE_BROWSER_EVENT } from './serverBrowser'
import { fakeServedPages } from './fakeServedPages'

const FOLDER = '/tmp/screencast-served-folder'
const flush = () => new Promise(resolve => setTimeout(resolve, 5))

function wire() {
  const pages = fakeServedPages()
  const deps = {
    chats: { callerForPanel: () => undefined },
    browsers: createServedBrowsers(pages),
    workspaceFor: async () => ({ id: 'ws-1', rootPath: FOLDER }),
  } as unknown as ServedDeps
  const services = createScreenServices({ screenId: 'laptop', slot: 1, name: 'laptop', kind: 'computer', folder: FOLDER }, deps)
  const api = { serve: services } as unknown as Runtime
  const onWire: Buffer[] = []
  // eslint-disable-next-line prefer-const
  let client!: RuntimeRpcClient
  // Every byte from the server to the screen arrives in pieces of 7 bytes.
  const deliver = (bytes: Buffer) => {
    onWire.push(bytes)
    for (let i = 0; i < bytes.length; i += 7) client.handleChunk(bytes.subarray(i, i + 7))
  }
  const server = new RpcServer(api, line => deliver(Buffer.from(line, 'utf-8')), {
    writeBytes: deliver,
    hello: { features: ['serve.services'] },
  })
  client = new RuntimeRpcClient(line => server.handleChunk(line))
  server.start()
  const remote = new RemoteRuntime('srv_test', client)
  return { pages, remote, onWire }
}

const answer = async (remote: RemoteRuntime, method: string, ...args: unknown[]) => await remote.serve!.call('browser', method, args) as { ok: boolean; value?: unknown; error?: { code?: string } }

describe('T-I-23.2.27 pictures out and input back over the wire', () => {
  it('pictures arrive as raw bytes, one at a time, each after the last was acknowledged; input reaches the page', async () => {
    const { pages, remote, onWire } = wire()
    await client(remote)
    const events: ServeEvent[] = []
    await remote.serve!.subscribe(event => events.push(event))
    expect((await answer(remote, 'open', 'b1', { url: 'http://127.0.0.1:9/', jar: 'research', width: 640, height: 400, visible: true })).ok).toBe(true)
    await flush()
    const page = pages.pages[0]
    // A JPEG's bytes hold newlines and every byte value.
    const jpeg = Buffer.from([0xff, 0xd8, 0x0a, 0x0d, 0x0a, 0x7b, 0x22, 0x00, 0x80, 0xff, 0xd9])
    expect(page.picture(jpeg)).toBe(true)
    await flush()
    const pictures = () => events.filter(e => e.channel === SERVE_BROWSER_EVENT && (e.args[0] as { kind: string }).kind === 'picture')
    expect(pictures()).toHaveLength(1)
    expect(Buffer.from(pictures()[0].bin!).equals(jpeg)).toBe(true)
    // On the wire: the bytes as they are, never base64.
    const all = Buffer.concat(onWire)
    expect(all.includes(jpeg)).toBe(true)
    expect(all.includes(Buffer.from(jpeg.toString('base64')))).toBe(false)
    // Not acknowledged: Chromium isn't either, so no second picture is taken.
    expect(page.screencast.filter(s => s.method === 'Page.screencastFrameAck')).toHaveLength(0)
    const seq = (pictures()[0].args[0] as { seq: number }).seq
    await answer(remote, 'ack', 'b1', seq)
    await flush()
    expect(page.screencast.filter(s => s.method === 'Page.screencastFrameAck')).toHaveLength(1)
    // A click and typed text, in the page's terms, reach the page.
    await answer(remote, 'input', 'b1', { type: 'mouse', action: 'down', x: 20, y: 30, button: 'left', clickCount: 1 })
    await answer(remote, 'input', 'b1', { type: 'text', text: 'pasted' })
    expect(page.inputs).toStrictEqual([
      { type: 'mouse', action: 'down', x: 20, y: 30, button: 'left', clickCount: 1 },
      { type: 'text', text: 'pasted' },
    ])
    // Only pictures and the page's state reach the screen (INV-05).
    const kinds = new Set(events.filter(e => e.channel === SERVE_BROWSER_EVENT).map(e => (e.args[0] as { kind: string }).kind))
    expect([...kinds].every(kind => ['picture', 'event', 'stopped'].includes(kind))).toBe(true)
  })

  it('a hidden panel gets nothing while the page changes; shown again it gets a fresh picture (REQ-024 AC3)', async () => {
    const { pages, remote } = wire()
    await client(remote)
    const events: ServeEvent[] = []
    await remote.serve!.subscribe(event => events.push(event))
    await answer(remote, 'open', 'b1', { url: 'http://127.0.0.1:9/', width: 640, height: 400, visible: true })
    await answer(remote, 'layout', 'b1', { width: 640, height: 400, visible: false })
    await flush()
    expect(pages.pages[0].picture(Buffer.from('changed'))).toBe(false)
    await flush()
    expect(events.filter(e => (e.args[0] as { kind?: string } | undefined)?.kind === 'picture')).toHaveLength(0)
    await answer(remote, 'layout', 'b1', { width: 640, height: 400, visible: true })
    await flush()
    expect(pages.pages[0].picture(Buffer.from('now'))).toBe(true)
    await flush()
    expect(events.filter(e => (e.args[0] as { kind?: string } | undefined)?.kind === 'picture')).toHaveLength(1)
  })
})

/** The screen's end has had the server's hello. */
async function client(remote: RemoteRuntime): Promise<void> {
  await (remote as unknown as { rpc: RuntimeRpcClient }).rpc.ready
}
