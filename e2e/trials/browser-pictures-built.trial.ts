// Always-on server — the browser-pictures trial on the built path — Phase: 23, sub-phase 2 (REQ-024 AC4a, Phase B re-measure)
// Test Plan: always-on-server §4.8.1 (T-M-23.2.08)
// A measurement, not a test: it asserts no thresholds and runs only through the
// trials config, by path:
//   npx playwright test --config e2e/trials/playwright.config.ts browser-pictures-built
// Results are written as JSON to $TRIAL_OUT (default:
// test-results/browser-pictures-built-trial.json) and written up in Always-On Server
// Gaps.md, "Phase B trial (built path)", beside the Phase A trial
// (browser-pictures.trial.ts, which measured its own screencast).
//
// What is measured is what ships: the joining copy opens a real browser panel on a
// workspace folder of the server copy (fixtures/server-pair.ts, joined over the
// loopback join channel by fixtures/remote-connection.ts `connectLoopback`). The page
// runs in the server copy's hidden host window (servedPages.ts); its screencast is
// paced by the screens' acknowledgements after decode and fitted to the link
// (screencast.ts); each picture is a binary frame on the join channel; the joining
// copy's BrowserPicture decodes it, draws it on its canvas and acknowledges it.
// Nothing of the app is replaced. The harness only watches, in the joining copy's
// window: `createImageBitmap` (the picture's JPEG bytes, when it reached the window)
// and `drawImage` on the `[data-browser-picture]` canvas (when it was drawn, and the
// change counter read off the drawn picture: eight black or white stripes in the
// test page's corner, as in Phase A). Input is a person's: Playwright's keyboard on
// the focused picture, wheel events on it; each one's time is taken in the window,
// as the picture box receives it. The page's own changes and keys are timed by the
// page on the server (`__cateE2E.servedPageEval`). Both copies run on one clock.
//
// Only the joining copy shows the panel (the server copy has no window on the
// folder), so the joining screen alone paces the page, as Phase A's trial did.
//
// Conditions, interleaved each round (a warm-up round first, not counted):
//   loopback   the plain loopback join channel
//   slow       the loopback `link` fault: 2 MB/s server-to-screen, 28.5 ms each way
//              (57 ms round trip, round 2's hotspot ping), GAP-022's fixed shaper
/* eslint-disable playwright/expect-expect, playwright/no-conditional-in-test -- a measurement, not a test: it asserts nothing and branches on what it measured */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { test } from '../fixtures/server-pair'
import { connectLoopback } from '../fixtures/remote-connection'

const ROUNDS = Number(process.env.TRIAL_ROUNDS ?? 5)
const ONLY = process.env.TRIAL_ONLY
/** The panel, as near Phase A's 1280 × 800 page as the joining window allows. */
const PANEL = { width: 1280, height: 800 }
const SLOW = { bytesPerSecond: 2_000_000, delayMs: 28.5 }

type Condition = { name: string; link: { bytesPerSecond: number | null; delayMs?: number } }
const CONDITIONS: Condition[] = [
  { name: 'loopback', link: { bytesPerSecond: null } },
  { name: 'slow', link: SLOW },
]

/** Phase A's test page: the change counter's stripes, a text field, a long, varied article. */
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

/** A picture as the joining window got it: bytes and arrival (createImageBitmap), drawn time and counter (drawImage). */
interface Picture { bytes: number; receivedAt: number; shownAt?: number; k?: number; px?: number }
interface Sent { kind: string; at: number }

const median = (values: number[]) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const onServer = (app: ElectronApplication, panelId: string, code: string) => app.evaluate((_electron, { panelId, code }) =>
  ((globalThis as Record<string, unknown>).__cateE2E as { servedPageEval(id: string, c: string): Promise<unknown> }).servedPageEval(panelId, code), { panelId, code })

test('AUX-T-M-23.2.08 the built path: a browser panel on the joining copy shows the server copy’s hosted page as pictures, on the loopback and over a slowed link', async ({ serverPair }) => {
  test.setTimeout(30 * 60_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const html = testPage()
  const http: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(html)
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', () => resolve()))
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}/page.html`
  const results: Array<Record<string, unknown>> = []
  let setup: Record<string, unknown> = {}

  try {
    let panelId = ''

    await test.step('the joining copy joins and opens a browser panel on the test page; its picture shows', async () => {
      await connectLoopback(joining.page, workspace)
      panelId = await joining.page.evaluate(target => window.__cateE2E!.createBrowser({ x: 40, y: 40 }, target), url)
      await joining.page.evaluate(({ id, size }) => {
        const hooks = window.__cateE2E!
        const node = hooks.nodes().find(candidate => candidate.panelId === id)!
        const container = hooks.viewport().containerSize
        hooks.moveNode(node.id, { x: 10, y: 10 })
        hooks.resizeNode(node.id, { width: Math.min(size.width, container.width - 20), height: Math.min(size.height + 40, container.height - 20) })
      }, { id: panelId, size: PANEL })
      for (let i = 0; i < 200; i++) {
        if (await onServer(server.app, panelId, 'typeof trialReset').catch(() => null) === 'function') break
        await pause(100)
      }
    })

    await test.step('the joining window watches each picture as it arrives and is drawn', async () => {
      await joining.page.evaluate(() => {
        type Rec = { bytes: number; receivedAt: number; shownAt?: number; k?: number; px?: number }
        const state = { pictures: [] as Rec[], sent: [] as Array<{ kind: string; at: number }>, ratio: 1 }
        ;(window as unknown as { trial: typeof state }).trial = state
        const side = document.createElement('canvas')
        side.width = 128
        side.height = 1
        const sideCtx = side.getContext('2d', { willReadFrequently: true })!
        const original = window.createImageBitmap.bind(window)
        const pending: Rec[] = []
        window.createImageBitmap = ((...args: unknown[]) => {
          const source = args[0]
          if (source instanceof Blob && source.type === 'image/jpeg') {
            const rec: Rec = { bytes: source.size, receivedAt: Date.now() }
            state.pictures.push(rec)
            pending.push(rec)
          }
          return (original as (...a: unknown[]) => Promise<ImageBitmap>)(...args)
        }) as typeof window.createImageBitmap
        const draw = CanvasRenderingContext2D.prototype.drawImage
        CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
          const image = args[0] as ImageBitmap
          if (this.canvas?.hasAttribute?.('data-browser-picture') && args.length === 3) {
            const rec = pending.shift()
            if (rec) {
              const r = state.ratio
              sideCtx.drawImage(image, 0, Math.round(24 * r), Math.round(128 * r), 1, 0, 0, 128, 1)
              const px = sideCtx.getImageData(0, 0, 128, 1).data
              let k = 0
              for (let i = 0; i < 8; i++) if (px[(i * 16 + 8) * 4] > 128) k |= 1 << i
              Object.assign(rec, { shownAt: Date.now(), k, px: image.width * image.height })
            }
          }
          return (draw as (...a: unknown[]) => void).apply(this, args)
        } as typeof CanvasRenderingContext2D.prototype.drawImage
        const box = document.querySelector('[data-browser-picture-box]')!
        box.addEventListener('keydown', event => { if ((event as KeyboardEvent).key.length === 1) state.sent.push({ kind: 'key', at: Date.now() }) }, true)
        box.addEventListener('wheel', () => state.sent.push({ kind: 'wheel', at: Date.now() }), true)
      })
      const box = await joining.page.locator('[data-browser-picture-box]').boundingBox()
      const innerWidth = await onServer(server.app, panelId, 'innerWidth') as number
      const innerHeight = await onServer(server.app, panelId, 'innerHeight') as number
      const dpr = await joining.page.evaluate(() => window.devicePixelRatio)
      // Pictures are the page × the screen's scale (capped at 2).
      const ratio = Math.min(2, Math.max(1, dpr))
      await joining.page.evaluate(r => { (window as unknown as { trial: { ratio: number } }).trial.ratio = r }, ratio)
      setup = { panelBox: { width: Math.round(box!.width), height: Math.round(box!.height) }, page: { width: innerWidth, height: innerHeight }, devicePixelRatio: dpr, pictureScale: ratio }
      console.log(JSON.stringify({ setup }))
      // Focus the panel (an unfocused panel takes its first click as focus), then the page's field.
      await joining.page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    })

    const box = (await joining.page.locator('[data-browser-picture-box]').boundingBox())!
    const fieldPoint = { x: box.x + (160 + 200) * (box.width / (setup.page as { width: number }).width), y: box.y + 26 * (box.width / (setup.page as { width: number }).width) }
    const joiningState = () => joining.page.evaluate(() => {
      const state = (window as unknown as { trial: { pictures: Picture[]; sent: Sent[] } }).trial
      return { pictures: state.pictures.slice(), sent: state.sent.slice() }
    })
    const clear = () => joining.page.evaluate(() => {
      const state = (window as unknown as { trial: { pictures: unknown[]; sent: unknown[] } }).trial
      state.pictures.length = 0
      state.sent.length = 0
    })
    const reset = () => onServer(server.app, panelId, 'trialReset()')

    async function measure(condition: Condition, round: number): Promise<Record<string, unknown>> {
      await joining.page.evaluate(link => window.electronAPI.runtimeE2eFault({ action: 'link', ...link }), condition.link)
      await reset()
      await pause(2500)
      await clear()

      // Idle: nothing changes on the page, so nothing should be sent (AC1).
      await pause(1000)
      const idle = await joiningState()

      // Picture delay: the page changes on the server; when the joining copy has drawn it.
      await reset()
      await pause(1500)
      await clear()
      for (let i = 0; i < 10; i++) { await onServer(server.app, panelId, 'trialChange()'); await pause(400) }
      await pause(1000)
      const changes = await joiningState()
      const changeLog = await onServer(server.app, panelId, 'trialLog()') as Array<{ k: number; at: number; source: string }>

      // Typing echo: a key typed on the joining copy's picture until its picture is drawn there.
      await reset()
      await pause(1000)
      await joining.page.mouse.click(fieldPoint.x, fieldPoint.y)
      await pause(1000)
      await clear()
      for (let i = 0; i < 20; i++) {
        await joining.page.keyboard.press(String.fromCharCode(97 + (i % 26)))
        await pause(150)
      }
      await pause(1500)
      const typing = await joiningState()
      const typeLog = await onServer(server.app, panelId, 'trialLog()') as Array<{ k: number; at: number; source: string }>
      const fieldFocused = await onServer(server.app, panelId, 'document.activeElement && document.activeElement.id')

      // Scrolling: wheel input on the joining copy's picture every 16 ms for 2 s.
      await reset()
      await pause(1500)
      await clear()
      const scrollWindow = await joining.page.evaluate(async () => {
        const target = document.querySelector('[data-browser-picture-box]')!
        const rect = target.getBoundingClientRect()
        const start = Date.now()
        while (Date.now() - start < 2000) {
          target.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }))
          await new Promise(resolve => setTimeout(resolve, 16))
        }
        return { start, end: start + 2000 }
      })
      await pause(2500)
      const scroll = await joiningState()
      const scrolledTo = await onServer(server.app, panelId, 'scrollY')

      const firstShown = (pictures: Picture[], k: number) => pictures.filter(p => p.shownAt !== undefined && (p.k ?? -1) >= k).sort((a, b) => a.shownAt! - b.shownAt!)[0]?.shownAt
      const pictureDelays = changeLog.filter(e => e.source === 'change').map(e => { const at = firstShown(changes.pictures, e.k); return at === undefined ? null : at - e.at }).filter((v): v is number => v !== null)
      const keySends = typing.sent.filter(s => s.kind === 'key')
      const keyLog = typeLog.filter(e => e.source === 'key')
      const echoes = keyLog.map((e, i) => { const at = firstShown(typing.pictures, e.k); const sent = keySends[i]?.at; return at === undefined || sent === undefined ? null : at - sent }).filter((v): v is number => v !== null)
      const { start, end } = scrollWindow
      const inScroll = scroll.pictures.filter(p => p.shownAt !== undefined && p.shownAt >= start && p.shownAt <= end + 100)
      const scrollBytes = scroll.pictures.filter(p => p.receivedAt >= start && p.receivedAt <= end + 100).reduce((sum, p) => sum + p.bytes, 0)
      const lastShown = Math.max(0, ...scroll.pictures.map(p => p.shownAt ?? 0))
      return {
        condition: condition.name,
        round,
        idleFrames: idle.pictures.length,
        idleBytes: idle.pictures.reduce((sum, p) => sum + p.bytes, 0),
        pictureDelayMs: median(pictureDelays),
        pictureDelays,
        changesSeen: `${pictureDelays.length}/10`,
        changePictureKB: median(changes.pictures.map(p => p.bytes / 1000)),
        typingEchoMs: median(echoes),
        echoes,
        keysLanded: `${keyLog.length}/20`,
        fieldFocused,
        typingPictureKB: median(typing.pictures.map(p => p.bytes / 1000)),
        scrollFps: inScroll.length / 2,
        scrollMBps: scrollBytes / 2 / 1e6,
        scrollPictureKB: median(scroll.pictures.map(p => p.bytes / 1000)),
        picturePixels: median(scroll.pictures.filter(p => p.px).map(p => p.px!)),
        scrollTailMs: lastShown > 0 ? lastShown - end : null,
        // The last picture after the page went still: the sharp one (quality 75).
        stillPictureKB: scroll.pictures.length ? scroll.pictures[scroll.pictures.length - 1].bytes / 1000 : null,
        scrolledTo,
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
    const out = process.env.TRIAL_OUT ?? path.join(__dirname, '..', '..', 'test-results', 'browser-pictures-built-trial.json')
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, JSON.stringify({ panel: PANEL, setup, rounds: ROUNDS, slow: SLOW, results }, null, 2))
  }
})
