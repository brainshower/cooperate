#!/usr/bin/env node
// The browser panel's picture delay, frame rate and typing echo, measured in the
// two-computer round (Always-On Server Fixes GAP-030, T-M-23.3.27; Always-On
// Server REQ-024 AC4b). The round runs it here, on the computer that runs the
// round:
//   node scripts/browserPictureMeasures.mjs serve   --server <here | [user@]host>
//   node scripts/browserPictureMeasures.mjs measure --server <…> --joining <…>
//   node scripts/browserPictureMeasures.mjs stop    --server <…>
// Each takes --port <n> (default 47185, the page's port on the server): give the
// same one to all three.
// `serve` starts a small made-up page on the server computer, at its own
// 127.0.0.1 (a joined workspace's browser panels run on the server, so that is
// the page's own computer). The page paints a band of black and white cells in
// its corner: the server's clock when it painted, and how many keys it has had.
// It paints every quarter second, and on each key, and stops ticking while it
// scrolls. It stops itself after two hours, or at `stop`.
// `measure` opens the page in a browser panel of the joining copy (app-driver
// `eval --join`), watches each picture the joining window draws and reads the
// band off it, types and scrolls on the picture as a person would, and closes the
// panel. Then, here:
//   picture delay  the server's clock in a picture until the joining window drew
//                  it: the two clocks are set side by side first, by asking each
//                  computer its time over SSH (the quickest answer of several);
//                  how far that can be off is printed beside it
//   frame rate     pictures drawn a second while the page scrolls
//   typing echo    a key typed on the picture until a picture with it is drawn,
//                  on the joining copy's clock alone
// It prints one line each, for the round's `measure` patterns.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkTarget, loginShell, shellQuote, sshArgs } from './appDriverCommands.mjs'

/** The page's port on the server computer's 127.0.0.1, unless --port gives another. */
export const PAGE_PORT = 47185
/** The page's address on the server computer. */
export function pageUrl(port = PAGE_PORT) {
  return `http://127.0.0.1:${checkPort(port)}/measure.html`
}
export const PAGE_URL = pageUrl()

/** A port as given (`--port`): a whole number from 1 to 65535, else a plain
 *  refusal. It goes into the scripts sent to the other computer, so nothing else
 *  passes. */
export function checkPort(port) {
  const text = String(port)
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535) throw new Error(`--port takes a port number from 1 to 65535, not ${JSON.stringify(text)}.`)
  return Number(text)
}
/** The band: 16 cells of 16 px in each of two rows, at the page's top left. */
export const CELL = 16
export const BAND = { columns: 16, rows: 2 }
/** Cells 0–19: the stamp's low bits; 20–27: the key count's; 28–31: always
 *  0b0101, so a picture whose band doesn't end so isn't one of the page's. */
const STAMP_SPAN = 2 ** 20

/** The band's 32 cells for a stamp (the server's clock, ms) and a key count:
 *  the stamp's low 20 bits, the count's low 8 bits, then the marker. */
export function bandBits(stamp, keys) {
  // Kept free of outside names: the page runs it too.
  const bits = []
  for (let i = 0; i < 20; i++) bits.push(Math.floor(stamp / 2 ** i) % 2)
  for (let i = 0; i < 8; i++) bits.push(Math.floor(keys / 2 ** i) % 2)
  for (let i = 0; i < 4; i++) bits.push((0b0101 >> i) & 1)
  return bits
}

/** The band read back: 32 cells, 1 for white, 0 for black. Null when the
 *  marker isn't there (not the page, or not a whole picture of it). Kept free of
 *  outside names: it runs in the joining window too. */
export function readBand(bits) {
  if (!bits || bits.length !== 32) return null
  let marker = 0
  for (let i = 0; i < 4; i++) marker |= bits[28 + i] << i
  if (marker !== 0b0101) return null
  let stamp = 0
  for (let i = 0; i < 20; i++) stamp += bits[i] * 2 ** i
  let keys = 0
  for (let i = 0; i < 8; i++) keys += bits[20 + i] * 2 ** i
  return { stamp, keys }
}

/** The made-up page: the band, a long varied article to scroll, no outside requests. */
export function pageHtml() {
  const paragraphs = Array.from({ length: 300 }, (_, k) =>
    `<p style="background:hsl(${(k * 37) % 360},55%,${82 - (k % 5) * 4}%);padding:12px 24px 12px 280px;margin:0">` +
    `<b>Section ${k}.</b> A made-up page for timing pictures: the quick brown fox jumps over the lazy dog while the server draws this page. ` +
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>').join('')
  const cells = Array.from({ length: BAND.columns * BAND.rows }, () => '<i></i>').join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>Picture measures</title><style>
body{margin:0;font:16px/1.5 sans-serif;color:#222}
#band{position:fixed;left:0;top:0;width:${BAND.columns * CELL}px;height:${BAND.rows * CELL}px;z-index:9;display:grid;grid-template-columns:repeat(${BAND.columns},${CELL}px);grid-auto-rows:${CELL}px}
</style></head><body><div id="band">${cells}</div><div style="height:${BAND.rows * CELL + 8}px"></div>${paragraphs}
<script>
const bandBits = ${bandBits.toString()}
let keys = 0, scrolledAt = 0
const paint = () => { const bits = bandBits(Date.now(), keys); [...band.children].forEach((cell, i) => { cell.style.background = bits[i] ? '#fff' : '#000' }) }
document.addEventListener('keydown', () => { keys += 1; paint() }, true)
addEventListener('scroll', () => { scrolledAt = Date.now() }, { passive: true })
setInterval(() => { if (Date.now() - scrolledAt > 300) paint() }, 250)
paint()
</script></body></html>`
}

/** The page server's program, one constant script for `node -e`: it serves the
 *  page at 127.0.0.1, stops at /stop, and stops itself after two hours. */
export function pageServerScript(port = PAGE_PORT) {
  return [
    "const http = require('http')",
    `const page = ${JSON.stringify(pageHtml())}`,
    "const server = http.createServer((request, response) => {",
    "  if (request.url === '/stop') { response.end('stopped'); server.close(); setTimeout(() => process.exit(0), 50); return }",
    "  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(page)",
    "})",
    "server.on('error', () => process.exit(0))",
    `server.listen(${checkPort(port)}, '127.0.0.1')`,
    'setTimeout(() => process.exit(0), 2 * 60 * 60 * 1000).unref()',
  ].join('\n')
}

/** Stops the page at `port` on the computer it runs on. */
export function stopScript(port = PAGE_PORT) {
  return `require('http').get('http://127.0.0.1:${checkPort(port)}/stop', r => { r.resume(); r.on('end', () => console.log('page stopped')) }).on('error', () => console.log('no page was running'))`
}
/** Answers each line it is sent with this computer's clock (ms). */
export const CLOCK_SCRIPT = "process.stdin.setEncoding('utf8'); let b = ''; process.stdin.on('data', d => { b += d; while (b.includes('\\n')) { b = b.slice(b.indexOf('\\n') + 1); process.stdout.write(Date.now() + '\\n') } })"

/** The words that run a constant node script on a computer: here, or over
 *  SSH in its login shell (GAP-031), the script one quoted word (GAP-016). */
export function nodeOn(target, script, { background = false } = {}) {
  if (target === 'here') return ['node', '-e', script]
  const command = `node -e ${shellQuote(script)}`
  return ['ssh', ...sshArgs(checkTarget(target), loginShell(background ? `nohup ${command} >/dev/null 2>&1 </dev/null &` : command))]
}

/** Another computer's clock beside this one's, from timed questions: the
 *  quickest answer's midpoint. Offset: its clock minus this one's; within: how
 *  far that can be off (half the quickest round trip). */
export function clockOffset(samples) {
  const usable = samples.filter(s => Number.isFinite(s.sentAt) && Number.isFinite(s.theirs) && Number.isFinite(s.receivedAt) && s.receivedAt >= s.sentAt)
  if (usable.length === 0) return null
  const quickest = usable.reduce((best, s) => (s.receivedAt - s.sentAt < best.receivedAt - best.sentAt ? s : best))
  const trip = quickest.receivedAt - quickest.sentAt
  return { offset: quickest.theirs - (quickest.sentAt + trip / 2), within: trip / 2 }
}

/** A stamp's low bits made whole again: the value with those bits nearest `near`. */
export function unwrapStamp(low, near) {
  const base = near - (((near % STAMP_SPAN) + STAMP_SPAN) % STAMP_SPAN)
  const candidates = [base - STAMP_SPAN, base, base + STAMP_SPAN].map(b => b + low)
  return candidates.reduce((best, c) => (Math.abs(c - near) < Math.abs(best - near) ? c : best))
}

export function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * The three numbers from what the joining window saw. `seen` is measureInWindow's
 * answer: draws are [time on the joining clock, stamp, keys] (stamp and keys null
 * for a picture without the band). `server` and `joining` are clockOffset's
 * answers (offset 0 for this computer).
 */
export function summarize(seen, { server, joining }) {
  const offS = server.offset, offJ = joining.offset
  // Picture delay: each stamp's first drawing, both times on this computer's clock.
  const firsts = new Map()
  for (const [at, stamp] of seen.watch.draws) {
    if (stamp === null || stamp === undefined) continue
    const whole = unwrapStamp(stamp, at - offJ + offS)
    if (!firsts.has(whole)) firsts.set(whole, at)
  }
  const delays = [...firsts].map(([stamp, at]) => (at - offJ) - (stamp - offS))
  // Typing echo: key n until the first picture with n keys more than before typing.
  const typed = seen.typing.draws.filter(d => d[2] !== null && d[2] !== undefined)
  const before = seen.typing.base
  const echoes = []
  let shown = 0
  for (let n = 1; n <= seen.typing.sent.length; n++) {
    const sentAt = seen.typing.sent[n - 1]
    const draw = typed.find(([at, , keys]) => at >= sentAt && ((keys - before + 256) % 256) >= n)
    if (draw) { echoes.push(draw[0] - sentAt); shown = n }
  }
  // Frame rate: pictures drawn while the page was being scrolled.
  const { start, end, draws } = seen.scroll
  const inScroll = draws.filter(([at]) => at >= start && at <= end).length
  const seconds = (end - start) / 1000
  return {
    pictureDelayMs: delays.length ? Math.round(median(delays)) : null,
    pictureChanges: delays.length,
    clockWithinMs: Math.ceil(server.within + joining.within),
    frameRate: seconds > 0 ? Math.round((inScroll / seconds) * 10) / 10 : null,
    typingEchoMs: echoes.length ? Math.round(median(echoes)) : null,
    keysShown: shown,
    keysTyped: seen.typing.sent.length,
  }
}

/** One line each, for the round's measure patterns (`pictureDelay (\d+)` …). */
export function formatMeasures(numbers) {
  const lines = []
  lines.push(numbers.pictureDelayMs === null ? 'pictureDelay not found: no picture of the page was read'
    : `pictureDelay ${numbers.pictureDelayMs} ms (median of ${numbers.pictureChanges} page changes; the two clocks agree within ${numbers.clockWithinMs} ms)`)
  lines.push(numbers.frameRate === null ? 'frameRate not found' : `frameRate ${numbers.frameRate} pictures a second while scrolling`)
  lines.push(numbers.typingEchoMs === null ? `typingEcho not found: 0 of ${numbers.keysTyped} keys shown`
    : `typingEcho ${numbers.typingEchoMs} ms (median; ${numbers.keysShown} of ${numbers.keysTyped} keys shown)`)
  return lines.join('\n')
}

/** app-driver eval's answer (JSON, perhaps after other lines), read back. */
export function parseDriverOutput(text) {
  const from = String(text).indexOf('{'), to = String(text).lastIndexOf('}')
  if (from < 0 || to < from) throw new Error('app-driver gave no answer to read.')
  const answer = JSON.parse(String(text).slice(from, to + 1))
  if (answer.error) throw new Error(answer.error)
  for (const part of ['watch', 'typing', 'scroll']) if (!answer[part] || !Array.isArray(answer[part].draws)) throw new Error(`app-driver's answer has no ${part}.`)
  return answer
}

/**
 * Runs in the joining copy's window (app-driver eval): opens the page in a
 * browser panel, reads the band off each picture the window draws, types and
 * scrolls on the picture, closes the panel and answers what it saw. Only what
 * the window gets is watched; nothing of the app is replaced.
 */
export async function measureInWindow(o, readBand) {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const hooks = window.__cateE2E
  const panelId = hooks.createBrowser({ x: 160, y: 120 }, o.url)
  let node, box
  for (let i = 0; i < 200 && !box; i++) {
    node = hooks.nodes().find(n => n.panelId === panelId)
    box = node && document.querySelector(`[data-node-id="${node.id}"] [data-browser-picture-box]`)
    if (!box) await pause(100)
  }
  if (!box) return { error: 'The browser panel did not open.' }
  const side = document.createElement('canvas')
  side.width = o.columns * o.cell
  side.height = o.rows * o.cell
  const sideContext = side.getContext('2d', { willReadFrequently: true })
  const scales = [...new Set([window.devicePixelRatio || 1, 1, 2, Math.round(window.devicePixelRatio || 1)])]
  let scale = null
  const read = image => {
    for (const s of scale === null ? scales : [scale]) {
      sideContext.clearRect(0, 0, side.width, side.height)
      sideContext.drawImage(image, 0, 0, side.width * s, side.height * s, 0, 0, side.width, side.height)
      const pixels = sideContext.getImageData(0, 0, side.width, side.height).data
      const bits = []
      for (let row = 0; row < o.rows; row++) {
        for (let column = 0; column < o.columns; column++) {
          const at = ((row * o.cell + o.cell / 2) * side.width + column * o.cell + o.cell / 2) * 4
          bits.push(pixels[at] > 128 ? 1 : 0)
        }
      }
      const band = readBand(bits)
      if (band) { scale = s; return band }
    }
    return null
  }
  let draws = []
  const original = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (...args) {
    const result = original.apply(this, args)
    if (args.length === 3 && this.canvas && this.canvas.hasAttribute('data-browser-picture') && box.contains(this.canvas)) {
      const at = Date.now()
      const band = read(args[0])
      draws.push([at, band ? band.stamp : null, band ? band.keys : null])
    }
    return result
  }
  try {
    for (let i = 0; i < 200 && !draws.some(d => d[1] !== null); i++) await pause(100)
    if (!draws.some(d => d[1] !== null)) return { error: 'No picture of the page reached this window.' }
    await pause(1000)
    // Picture delay: the page changes on its own; each change's picture.
    draws = []
    const watchStart = Date.now()
    await pause(o.watchMs)
    const watch = { start: watchStart, end: Date.now(), draws }
    // Typing echo: keys on the picture, as a person types them.
    const last = [...draws].reverse().find(d => d[2] !== null)
    const base = last ? last[2] : 0
    box.focus({ preventScroll: true })
    draws = []
    const sent = []
    for (let i = 0; i < o.keys; i++) {
      const key = String.fromCharCode(97 + (i % 26))
      const code = `Key${key.toUpperCase()}`
      sent.push(Date.now())
      box.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }))
      box.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true, cancelable: true }))
      await pause(o.keyGapMs)
    }
    await pause(1500)
    const typing = { base, sent, draws }
    // Frame rate: the wheel on the picture every 16 ms.
    draws = []
    const rect = box.getBoundingClientRect()
    const scrollStart = Date.now()
    while (Date.now() - scrollStart < o.scrollMs) {
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }))
      await pause(16)
    }
    const scroll = { start: scrollStart, end: Date.now(), draws }
    await pause(500)
    return { scale, watch, typing, scroll }
  } finally {
    CanvasRenderingContext2D.prototype.drawImage = original
    hooks.closePanel(panelId)
  }
}

/** The eval for the joining window: the code that runs is measureInWindow itself. */
export function windowCode(options = {}) {
  const o = { url: PAGE_URL, columns: BAND.columns, rows: BAND.rows, cell: CELL, watchMs: 4000, keys: 20, keyGapMs: 150, scrollMs: 2000, ...options }
  return `(${measureInWindow.toString()})(${JSON.stringify(o)}, ${readBand.toString()})`
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function run(words, { input } = {}) {
  return new Promise(resolve => {
    const child = spawn(words[0], words.slice(1), { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => resolve({ status: 127, stdout, stderr: `${stderr}${error.message}` }))
    child.on('close', status => resolve({ status: status ?? 1, stdout, stderr }))
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** A computer's clock beside this one's: offset 0 here; else timed questions over SSH. */
async function clockOn(target, rounds = 12) {
  if (target === 'here') return { offset: 0, within: 0 }
  const words = nodeOn(target, CLOCK_SCRIPT)
  const child = spawn(words[0], words.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] })
  const samples = []
  let buffer = '', waiting = null
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const line = buffer.slice(0, buffer.indexOf('\n'))
      buffer = buffer.slice(buffer.indexOf('\n') + 1)
      waiting?.(Number(line))
    }
  })
  const ask = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer from ${target}'s clock.`)), 20_000)
    waiting = theirs => { clearTimeout(timer); waiting = null; resolve(theirs) }
    child.stdin.write('?\n')
  })
  try {
    for (let i = 0; i < rounds; i++) {
      const sentAt = Date.now()
      const theirs = await ask()
      samples.push({ sentAt, theirs, receivedAt: Date.now() })
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  } finally { child.stdin.end(); child.kill() }
  return clockOffset(samples)
}

function options(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--server') out.server = argv[++i]
    else if (argv[i] === '--joining') out.joining = argv[++i]
    else if (argv[i] === '--port') out.port = checkPort(argv[++i])
    else if (argv[i] === '--checkout') out.checkout = argv[++i]
    else throw new Error(`Unknown option ${argv[i]}.`)
  }
  for (const name of ['server', 'joining']) if (out[name] !== undefined && out[name] !== 'here') checkTarget(out[name], `--${name}`)
  return out
}

async function main([command, ...rest]) {
  const opts = options(rest)
  if (!opts.server) throw new Error('Give --server (here, or its address).')
  const port = opts.port ?? PAGE_PORT
  if (command === 'serve') {
    if (opts.server === 'here') {
      spawn('node', ['-e', pageServerScript(port)], { detached: true, stdio: 'ignore' }).unref()
    } else {
      const ran = await run(nodeOn(opts.server, pageServerScript(port), { background: true }))
      if (ran.status !== 0) throw new Error(`The page didn't start on ${opts.server}: ${ran.stderr.trim()}`)
    }
    console.log(`page serving at ${pageUrl(port)} on the server`)
  } else if (command === 'stop') {
    const ran = await run(nodeOn(opts.server, stopScript(port)))
    process.stdout.write(ran.stdout)
  } else if (command === 'measure') {
    if (!opts.joining) throw new Error('Give --joining (here, or its address).')
    const clocks = { server: await clockOn(opts.server), joining: await clockOn(opts.joining) }
    const driver = ['node', 'scripts/app-driver.mjs', 'eval', windowCode({ url: pageUrl(port) }), '--join', ...(opts.joining === 'here' ? [] : ['--on', opts.joining, ...(opts.checkout ? ['--checkout', opts.checkout] : [])])]
    const ran = await run(driver)
    if (ran.status !== 0) throw new Error(`app-driver eval failed: ${(ran.stderr || ran.stdout).trim().split('\n').pop()}`)
    console.log(formatMeasures(summarize(parseDriverOutput(ran.stdout), clocks)))
  } else {
    throw new Error('Give serve, measure or stop.')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1) })
}
