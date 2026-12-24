// Always-on server — the browser-pictures trial on one machine — Phase: 23, sub-phase 2 (REQ-024 AC4a)
// Test Plan: always-on-server §4.8.1 (T-M-23.2.08)
// A measurement, not a test: it asserts no thresholds and runs only through
// `npm run trial:browser-pictures` (e2e/trials/playwright.config.ts). Results are
// written as JSON to $TRIAL_OUT (default: test-results/browser-pictures-trial.json)
// and written up in Always-On Server Gaps.md, "Phase A trial (T-M-23.2.08)".
//
// The server-pair fixture (fixtures/server-pair.ts): the joining copy joins a
// workspace folder of the server copy over the loopback join channel
// (fixtures/remote-connection.ts `connectLoopback`). Everything the trial needs in
// the apps is installed here through `app.evaluate`; the app gives only two E2E
// pass-throughs on the join channel: the `trial` service (server copy:
// `__cateE2E.serveTrial`) and its `serve:trial` events (joining copy:
// `__cateE2E.serveTrialEvent`, and `__cateE2E.serveCall` to call the server).
//
// Server copy: one page from a temporary folder served on 127.0.0.1, in a window
// that is never shown (as every e2e window), with background throttling off.
// Chromium's DevTools screencast on it (`Page.startScreencast`, JPEG), each frame
// sent to the screen as an event; input dispatched with `Input.dispatch*`.
// Joining copy: each frame is decoded in a page of a hidden window of its own and
// read back (eight black or white stripes in the page's corner encode a change counter), then,
// with end-to-end acknowledgement, acknowledged to the server, which only then
// acknowledges Chromium (a slow link gets fewer frames).
//
// Conditions, interleaved each round (a warm-up round first, not counted):
//   loopback        the plain loopback join channel, end-to-end acknowledgement
//   slow            the loopback `link` fault: 2 MB/s server-to-screen, 28.5 ms
//                   each way (57 ms round trip, round 2's hotspot ping)
//   slow-local-ack  as slow, but Chromium acknowledged as soon as a frame is
//                   captured (no flow control across the link)
//   slow-q40        as slow, JPEG quality 40 in place of 70
/* eslint-disable playwright/expect-expect, playwright/no-conditional-in-test -- a measurement, not a test: it asserts nothing and branches on what it measured */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import { test } from '../fixtures/server-pair'
import { connectLoopback } from '../fixtures/remote-connection'

const ROUNDS = Number(process.env.TRIAL_ROUNDS ?? 5)
const ONLY = process.env.TRIAL_ONLY
const WIDTH = 1280
const HEIGHT = 800
const QUALITY = 70
const SLOW = { bytesPerSecond: 2_000_000, delayMs: 28.5 }

type Condition = { name: string; link: { bytesPerSecond: number | null; delayMs?: number }; ack: 'screen' | 'capture'; quality: number }
const CONDITIONS: Condition[] = [
  { name: 'loopback', link: { bytesPerSecond: null }, ack: 'screen', quality: QUALITY },
  { name: 'slow', link: SLOW, ack: 'screen', quality: QUALITY },
  { name: 'slow-local-ack', link: SLOW, ack: 'capture', quality: QUALITY },
  { name: 'slow-q40', link: SLOW, ack: 'screen', quality: 40 },
]

/** The test page: eight fixed black or white stripes top left (the change counter,
 *  one bit each, survives JPEG and colour handling), a text field, a long, varied article. */
function testPage(): string {
  const paragraphs = Array.from({ length: 300 }, (_, k) =>
    `<p style="background:hsl(${(k * 37) % 360},55%,${82 - (k % 5) * 4}%);padding:12px 24px 12px 160px;margin:0">` +
    `<b>Section ${k}.</b> The quick brown fox jumps over the lazy dog while the server draws this page and the laptop shows its pictures. ` +
    `Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:16px/1.5 -apple-system,Helvetica,sans-serif;color:#222}
#patch{position:fixed;left:0;top:0;width:128px;height:48px;z-index:9;display:flex}#patch i{flex:1}
#field{position:fixed;left:160px;top:12px;width:400px;font-size:18px;caret-color:transparent;z-index:9}
</style></head><body><div id="patch"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><input id="field"><div style="height:56px"></div>${paragraphs}
<script>
let count = 0; const log = []
const paint = () => { [...patch.children].forEach((bit, i) => { bit.style.background = (count >> i) & 1 ? '#fff' : '#000' }) }
const bump = source => { count += 1; paint(); log.push({ k: count, at: Date.now(), source }) }
field.addEventListener('input', () => bump('key'))
window.trialChange = () => bump('change')
window.trialReset = () => { count = 0; log.length = 0; field.value = ''; field.blur(); paint(); scrollTo(0, 0) }
window.trialLog = () => log.slice()
paint()
</script></body></html>`
}

interface FrameRecord { seq: number; capturedAt: number; receivedAt: number; bytes: number; shownAt?: number; k?: number }
interface SendRecord { kind: string; sentAt: number }

const median = (values: number[]) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

test('AUX-T-M-23.2.08 a browser page drawn in the server copy is shown in the joining copy as pictures, on the loopback and over a slowed link', async ({ serverPair }) => {
  test.setTimeout(30 * 60_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const site = path.join(server.root, 'site')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(site, { recursive: true })
  writeFileSync(path.join(site, 'page.html'), testPage())
  const http: Server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(readFileSync(path.join(site, 'page.html')))
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', () => resolve()))
  const port = (http.address() as { port: number }).port
  const results: Array<Record<string, unknown>> = []

  try {
    const { workspaceId } = await connectLoopback(joining.page, workspace)

    await test.step('the server copy gets the trial service: a hidden page, its screencast and input', async () => {
      await server.app.evaluate(({ BrowserWindow }, cfg) => {
        type Emit = (event: { channel: string; args: unknown[] }) => void
        const bridge = ((globalThis as Record<string, unknown>).__cateE2E ??= {}) as Record<string, unknown>
        const state = { win: null as InstanceType<typeof BrowserWindow> | null, emit: null as Emit | null, ack: 'screen', seq: 0, captured: 0, pending: new Map<number, number>() }
        const send = (method: string, params: Record<string, unknown> = {}) => state.win!.webContents.debugger.sendCommand(method, params)
        bridge.trialServer = state
        bridge.trialEval = (code: string) => state.win!.webContents.executeJavaScript(code)
        bridge.serveTrial = async (method: string, args: unknown[], emit: Emit) => {
          if (method === 'open') {
            state.emit = emit
            const win = new BrowserWindow({ show: false, width: cfg.width, height: cfg.height, useContentSize: true, webPreferences: { backgroundThrottling: false } })
            state.win = win
            await win.loadURL(cfg.url)
            const dbg = win.webContents.debugger
            dbg.attach('1.3')
            dbg.on('message', (_event, name, params) => {
              if (name !== 'Page.screencastFrame') return
              state.seq += 1
              state.captured += 1
              const seq = state.seq
              state.emit?.({ channel: 'serve:trial', args: [{ seq, data: params.data, capturedAt: Date.now() }] })
              if (state.ack === 'capture') void send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
              else state.pending.set(seq, params.sessionId)
            })
            await send('Emulation.setFocusEmulationEnabled', { enabled: true })
            await send('Page.startScreencast', { format: 'jpeg', quality: cfg.quality, maxWidth: cfg.width, maxHeight: cfg.height })
            return true
          }
          if (method === 'quality') {
            await send('Page.stopScreencast')
            await send('Page.startScreencast', { format: 'jpeg', quality: Number(args[0]), maxWidth: cfg.width, maxHeight: cfg.height })
            return true
          }
          if (method === 'ackMode') {
            state.ack = String(args[0])
            for (const sessionId of state.pending.values()) void send('Page.screencastFrameAck', { sessionId }).catch(() => {})
            state.pending.clear()
            return true
          }
          if (method === 'ack') {
            const sessionId = state.pending.get(Number(args[0]))
            state.pending.delete(Number(args[0]))
            if (sessionId !== undefined) await send('Page.screencastFrameAck', { sessionId })
            return true
          }
          if (method === 'input') {
            const input = args[0] as { type: string; text?: string; x?: number; y?: number; deltaY?: number }
            if (input.type === 'key') {
              await send('Input.dispatchKeyEvent', { type: 'keyDown', text: input.text, key: input.text })
              await send('Input.dispatchKeyEvent', { type: 'keyUp', key: input.text })
            } else if (input.type === 'wheel') {
              await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: input.x, y: input.y, deltaX: 0, deltaY: input.deltaY })
            }
            return true
          }
          return null
        }
      }, { url: `http://127.0.0.1:${port}/page.html`, width: WIDTH, height: HEIGHT, quality: QUALITY })
    })

    await test.step('the joining copy gets a hidden page that decodes each picture, and acknowledges it when asked', async () => {
      await joining.app.evaluate(async ({ BrowserWindow, ipcMain }, workspace) => {
        const bridge = ((globalThis as Record<string, unknown>).__cateE2E ??= {}) as Record<string, unknown> & {
          serveCall(workspaceId: string, service: string, method: string, args: unknown[]): Promise<{ ok: boolean; value?: unknown }>
        }
        const state = { ack: 'screen', frames: [] as Array<Record<string, number>>, sends: [] as Array<{ kind: string; sentAt: number }> }
        bridge.trialJoining = state
        const view = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false } })
        await view.loadURL('data:text/html,' + encodeURIComponent(`<script>
const { ipcRenderer } = require('electron')
const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 1
const ctx = canvas.getContext('2d', { willReadFrequently: true })
let chain = Promise.resolve()
ipcRenderer.on('frame', (_e, seq, data) => { chain = chain.then(async () => {
  const img = new Image(); img.src = 'data:image/jpeg;base64,' + data; await img.decode()
  ctx.drawImage(img, 0, 24, 128, 1, 0, 0, 128, 1); const px = ctx.getImageData(0, 0, 128, 1).data
  let k = 0; for (let i = 0; i < 8; i++) if (px[(i * 16 + 8) * 4] > 128) k |= 1 << i
  ipcRenderer.send('trial-shown', seq, Date.now(), k)
}).catch(() => {}) })
</script>`))
        const call = (method: string, args: unknown[]) => bridge.serveCall(workspace, 'trial', method, args)
        bridge.trialCall = call
        bridge.serveTrialEvent = (frame: { seq: number; data: string; capturedAt: number }) => {
          state.frames.push({ seq: frame.seq, capturedAt: frame.capturedAt, receivedAt: Date.now(), bytes: JSON.stringify(frame).length })
          view.webContents.send('frame', frame.seq, frame.data)
        }
        ipcMain.on('trial-shown', (_event, seq: number, shownAt: number, k: number) => {
          const frame = state.frames.find(item => item.seq === seq)
          if (frame) Object.assign(frame, { shownAt, k })
          if (state.ack === 'screen') void call('ack', [seq]).catch(() => {})
        })
        bridge.trialType = async (count: number, gapMs: number) => {
          for (let i = 0; i < count; i++) {
            state.sends.push({ kind: 'key', sentAt: Date.now() })
            void call('input', [{ type: 'key', text: String.fromCharCode(97 + (i % 26)) }])
            await new Promise(resolve => setTimeout(resolve, gapMs))
          }
        }
        bridge.trialScroll = async (ms: number) => {
          const end = Date.now() + ms
          while (Date.now() < end) {
            state.sends.push({ kind: 'wheel', sentAt: Date.now() })
            void call('input', [{ type: 'wheel', x: 640, y: 400, deltaY: 60 }])
            await new Promise(resolve => setTimeout(resolve, 16))
          }
        }
      }, workspaceId)
      const opened = await joining.app.evaluate(() => ((globalThis as Record<string, unknown>).__cateE2E as { trialCall(m: string, a: unknown[]): Promise<{ ok: boolean }> }).trialCall('open', []))
      if (!opened?.ok) throw new Error(`the server copy did not open the trial page: ${JSON.stringify(opened)}`)
    })

    const joiningState = () => joining.app.evaluate(() => {
      const state = ((globalThis as Record<string, unknown>).__cateE2E as { trialJoining: { frames: FrameRecord[]; sends: SendRecord[] } }).trialJoining
      return { frames: state.frames.slice(), sends: state.sends.slice() }
    })
    const serverEval = (code: string) => server.app.evaluate((_electron, source) => ((globalThis as Record<string, unknown>).__cateE2E as { trialEval(c: string): Promise<unknown> }).trialEval(source), code)

    async function measure(condition: Condition, round: number): Promise<Record<string, unknown>> {
      await joining.page.evaluate(link => window.electronAPI.runtimeE2eFault({ action: 'link', ...link }), condition.link)
      await joining.app.evaluate(async (_electron, { ack, quality }) => {
        const bridge = (globalThis as Record<string, unknown>).__cateE2E as { trialJoining: { ack: string }; trialCall(m: string, a: unknown[]): Promise<unknown> }
        bridge.trialJoining.ack = ack
        await bridge.trialCall('ackMode', [ack])
        await bridge.trialCall('quality', [quality])
      }, { ack: condition.ack, quality: condition.quality })
      await serverEval('trialReset()')
      await pause(2500)
      const clear = () => joining.app.evaluate(() => {
        const state = ((globalThis as Record<string, unknown>).__cateE2E as { trialJoining: { frames: unknown[]; sends: unknown[] } }).trialJoining
        state.frames.length = 0
        state.sends.length = 0
      })
      await clear()

      // Idle: nothing changes on the page, so nothing should be sent (AC1).
      await pause(1000)
      const idle = await joiningState()

      // Picture delay: the page changes on the server; when the joining copy has the picture.
      await serverEval('trialReset()')
      await pause(1500)
      await clear()
      for (let i = 0; i < 10; i++) { await serverEval('trialChange()'); await pause(400) }
      await pause(800)
      const changes = await joiningState()
      const changeLog = await serverEval('trialLog()') as Array<{ k: number; at: number; source: string }>

      // Typing echo: a key sent from the joining copy until its picture is shown there.
      await serverEval('trialReset()')
      await pause(1500)
      await clear()
      await serverEval('field.focus()')
      await pause(600)
      await clear()
      await joining.app.evaluate(async () => {
        await ((globalThis as Record<string, unknown>).__cateE2E as { trialType(n: number, gap: number): Promise<void> }).trialType(20, 150)
      })
      await pause(1500)
      const typing = await joiningState()
      const typeLog = await serverEval('trialLog()') as Array<{ k: number; at: number; source: string }>

      // Scrolling: wheel input from the joining copy for 2 s.
      await serverEval('trialReset()')
      await pause(1500)
      await clear()
      const scrollStart = Date.now()
      await joining.app.evaluate(async () => {
        await ((globalThis as Record<string, unknown>).__cateE2E as { trialScroll(ms: number): Promise<void> }).trialScroll(2000)
      })
      const scrollEnd = scrollStart + 2000
      await pause(2000)
      const scroll = await joiningState()

      const firstShown = (frames: FrameRecord[], k: number) => frames.filter(f => f.shownAt !== undefined && (f.k ?? -1) >= k).sort((a, b) => a.shownAt! - b.shownAt!)[0]?.shownAt
      const pictureDelays = changeLog.filter(e => e.source === 'change').map(e => { const at = firstShown(changes.frames, e.k); return at === undefined ? null : at - e.at }).filter((v): v is number => v !== null)
      const keySends = typing.sends.filter(s => s.kind === 'key')
      const keyLog = typeLog.filter(e => e.source === 'key')
      const echoes = keyLog.map((e, i) => { const at = firstShown(typing.frames, e.k); const sent = keySends[i]?.sentAt; return at === undefined || sent === undefined ? null : at - sent }).filter((v): v is number => v !== null)
      const inScroll = scroll.frames.filter(f => f.shownAt !== undefined && f.shownAt >= scrollStart && f.shownAt <= scrollEnd + 100)
      const scrollBytes = scroll.frames.filter(f => f.receivedAt >= scrollStart && f.receivedAt <= scrollEnd + 100).reduce((sum, f) => sum + f.bytes, 0)
      const lastShown = Math.max(...scroll.frames.map(f => f.shownAt ?? 0))
      return {
        condition: condition.name,
        round,
        idleFrames: idle.frames.length,
        idleBytes: idle.frames.reduce((sum, f) => sum + f.bytes, 0),
        pictureDelayMs: median(pictureDelays),
        pictureDelays,
        changesSeen: `${pictureDelays.length}/10`,
        typingEchoMs: median(echoes),
        echoes,
        keysLanded: `${keyLog.length}/20`,
        scrollFps: inScroll.length / 2,
        scrollFrameAgeMs: median(inScroll.map(f => f.shownAt! - f.capturedAt)),
        scrollMBps: scrollBytes / 2 / 1e6,
        frameKB: median(scroll.frames.map(f => f.bytes / 1000)),
        scrollTailMs: lastShown > 0 ? lastShown - scrollEnd : null,
        ...(process.env.TRIAL_DEBUG ? { debug: { frames: changes.frames.map(f => [f.k, f.shownAt]), log: changeLog.map(e => [e.k, e.at]) } } : {}),
        framesBehindAtEnd: scroll.frames.filter(f => f.shownAt === undefined || f.shownAt > scrollEnd + 100).length,
      }
    }

    for (let round = 0; round <= ROUNDS; round++) {
      const order = CONDITIONS.map((_, i) => CONDITIONS[(i + round) % CONDITIONS.length]).filter(c => !ONLY || c.name === ONLY)
      for (const condition of order) {
        const result = await test.step(`round ${round}${round === 0 ? ' (warm-up)' : ''}: ${condition.name}`, () => measure(condition, round))

        if (round > 0) results.push(result)
        console.log(JSON.stringify({ ...result, pictureDelays: undefined, echoes: undefined }))
      }
    }
  } finally {
    await joining.page.evaluate(() => window.electronAPI.runtimeE2eFault({ action: 'link', bytesPerSecond: null })).catch(() => {})
    http.close()
    const out = process.env.TRIAL_OUT ?? path.join(__dirname, '..', '..', 'test-results', 'browser-pictures-trial.json')
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, JSON.stringify({ width: WIDTH, height: HEIGHT, quality: QUALITY, rounds: ROUNDS, slow: SLOW, results }, null, 2))
  }
})
