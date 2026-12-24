// The browser panel's picture measures for the two-computer round (Always-On
// Server Fixes GAP-030, T-M-23.3.27; Test Plan T-U-23.3.19): the band the page
// paints and the window reads, the clocks set side by side, the three numbers
// from what the window saw, and the words that run on the other computer. No
// computer is reached: the page server and the clock run here, on 127.0.0.1.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loginShell, shellQuote } from './appDriverCommands.mjs'
import {
  bandBits, checkPort, CLOCK_SCRIPT, clockOffset, formatMeasures, nodeOn, PAGE_PORT, pageHtml, pageServerScript, pageUrl,
  parseDriverOutput, readBand, stopScript, summarize, unwrapStamp, windowCode,
} from './browserPictureMeasures.mjs'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

/** A port nothing on this computer listens on now (GAP-034: never the round's fixed one). */
const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject)
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
})

/** A function as the page and the window get it: its own source, nothing around it. */
const alone = fn => new Function(`return ${fn.toString()}`)()

describe('T-U-23.3.19 the page band', () => {
  it('reads back the stamp and key count it was painted with, as the page and the window run it', () => {
    const paint = alone(bandBits), read = alone(readBand)
    for (const [stamp, keys] of [[0, 0], [1_765_432_109_876, 7], [2 ** 20 - 1, 255], [123_456, 300]]) {
      expect(read(paint(stamp, keys))).toStrictEqual({ stamp: stamp % 2 ** 20, keys: keys % 256 })
    }
  })

  it('reads nothing from a band without its marker, or of the wrong size', () => {
    const bits = bandBits(42, 3)
    expect(readBand(bits.map((bit, i) => (i >= 28 ? 1 - bit : bit)))).toBeNull()
    expect(readBand(new Array(32).fill(0))).toBeNull()
    expect(readBand(new Array(32).fill(1))).toBeNull()
    expect(readBand(bits.slice(0, 31))).toBeNull()
    expect(readBand(null)).toBeNull()
  })

  it('is a made-up page with no outside requests', () => {
    const html = pageHtml()
    expect(html).toContain('id="band"')
    expect(html).not.toMatch(/(src|href)=|https?:\/\//)
  })
})

describe('T-U-23.3.19 the clocks side by side', () => {
  it('takes the quickest answer and says how far it can be off', () => {
    // Their clock is 5000 ms ahead; the quickest question took 4 ms.
    const samples = [
      { sentAt: 100, theirs: 5160, receivedAt: 180 },
      { sentAt: 200, theirs: 5202, receivedAt: 204 },
      { sentAt: 300, theirs: 5330, receivedAt: 340 },
    ]
    expect(clockOffset(samples)).toStrictEqual({ offset: 5000, within: 2 })
  })

  it('has nothing to say with no usable answers', () => {
    expect(clockOffset([])).toBeNull()
    expect(clockOffset([{ sentAt: 5, theirs: Number.NaN, receivedAt: 6 }, { sentAt: 9, theirs: 1, receivedAt: 8 }])).toBeNull()
  })

  it('answers each line with the clock, as run here', async () => {
    const child = spawn('node', ['-e', CLOCK_SCRIPT], { stdio: ['pipe', 'pipe', 'inherit'] })
    const before = Date.now()
    const lines = await new Promise(resolve => {
      let out = ''
      child.stdout.on('data', chunk => { out += chunk; if (out.split('\n').length > 3) resolve(out.trim().split('\n')) })
      child.stdin.write('?\n?\n?\n')
    })
    child.kill()
    expect(lines).toHaveLength(3)
    for (const line of lines) expect(Number(line)).toBeGreaterThanOrEqual(before)
  })

  it('makes a stamp whole again across the wrap of its 20 bits', () => {
    const span = 2 ** 20
    const whole = 1_765_432_109_876
    expect(unwrapStamp(whole % span, whole + 300)).toBe(whole)
    expect(unwrapStamp(whole % span, whole - 300)).toBe(whole)
    // Just past a wrap: the low bits are small, the guess is just before it.
    const past = Math.ceil(whole / span) * span + 10
    expect(unwrapStamp(past % span, past - 50)).toBe(past)
    expect(unwrapStamp((past - 20) % span, past + 5)).toBe(past - 20)
  })
})

/** What the window saw: the server's clock 5000 ms ahead, the joining one 3000 ms behind. */
function seenWith({ delay = 40, echo = 30, fps = 60, keys = 20, base = 250 } = {}) {
  const offS = 5000, offJ = -3000
  const watchDraws = []
  for (let k = 0; k < 16; k++) {
    const paintedHere = 10_000 + k * 250
    const stamp = (paintedHere + offS) % 2 ** 20
    watchDraws.push([paintedHere + delay + offJ, stamp, base], [paintedHere + delay + 16 + offJ, stamp, base])
  }
  watchDraws.push([20_000, null, null])
  const sent = Array.from({ length: keys }, (_, i) => 30_000 + i * 150)
  const typingDraws = sent.flatMap((at, i) => [[at + 5, 1, base + i], [at + echo, 1, (base + i + 1) % 256]])
  const scrollDraws = Array.from({ length: fps * 2 }, (_, i) => [40_000 + i * (1000 / fps), 1, 1])
  scrollDraws.push([42_500, 1, 1])
  return {
    seen: { watch: { draws: watchDraws }, typing: { base, sent, draws: typingDraws }, scroll: { start: 40_000, end: 42_000, draws: scrollDraws } },
    clocks: { server: { offset: offS, within: 1.5 }, joining: { offset: offJ, within: 2.2 } },
  }
}

describe('T-U-23.3.19 the three numbers', () => {
  it('times each page change, each key and the pictures while scrolling', () => {
    const { seen, clocks } = seenWith()
    expect(summarize(seen, clocks)).toStrictEqual({
      pictureDelayMs: 40, pictureChanges: 16, clockWithinMs: 4,
      frameRate: 60, typingEchoMs: 30, keysShown: 20, keysTyped: 20,
    })
  })

  it('counts keys past the key count’s wrap', () => {
    const { seen, clocks } = seenWith({ base: 245, echo: 55 })
    expect(summarize(seen, clocks)).toMatchObject({ typingEchoMs: 55, keysShown: 20 })
  })

  it('says nothing was found when no picture had the band, or no key was shown', () => {
    const empty = { watch: { draws: [[1, null, null]] }, typing: { base: 0, sent: [10, 20], draws: [[30, 1, 0]] }, scroll: { start: 0, end: 0, draws: [] } }
    const numbers = summarize(empty, { server: { offset: 0, within: 0 }, joining: { offset: 0, within: 0 } })
    expect(numbers).toMatchObject({ pictureDelayMs: null, frameRate: null, typingEchoMs: null, keysShown: 0, keysTyped: 2 })
    expect(formatMeasures(numbers)).toBe([
      'pictureDelay not found: no picture of the page was read',
      'frameRate not found',
      'typingEcho not found: 0 of 2 keys shown',
    ].join('\n'))
  })

  it('prints one line each, the number first', () => {
    const { seen, clocks } = seenWith({ fps: 30 })
    expect(formatMeasures(summarize(seen, clocks))).toBe([
      'pictureDelay 40 ms (median of 16 page changes; the two clocks agree within 4 ms)',
      'frameRate 30 pictures a second while scrolling',
      'typingEcho 30 ms (median; 20 of 20 keys shown)',
    ].join('\n'))
  })
})

describe('T-U-23.3.19 app-driver’s answer', () => {
  const answer = { scale: 2, watch: { draws: [] }, typing: { base: 0, sent: [], draws: [] }, scroll: { start: 0, end: 1, draws: [] } }

  it('is read after any other lines', () => {
    expect(parseDriverOutput(`__APP_DRIVER_REMOTE_OK__\n${JSON.stringify(answer, null, 2)}\n`)).toStrictEqual(answer)
  })

  it('fails with the window’s own reason, or when it is not an answer', () => {
    expect(() => parseDriverOutput(JSON.stringify({ error: 'The browser panel did not open.' }))).toThrow('The browser panel did not open.')
    expect(() => parseDriverOutput('Nothing matches')).toThrow('no answer')
    expect(() => parseDriverOutput(JSON.stringify({ watch: { draws: [] } }))).toThrow('no typing')
  })

  it('is asked by code that is measureInWindow itself and compiles', () => {
    const code = windowCode()
    expect(code).toContain('data-browser-picture-box')
    expect(code).toContain(`http://127.0.0.1:${PAGE_PORT}/measure.html`)
    expect(() => new Function(`return ${code}`)).not.toThrow()
  })
})

describe('T-U-23.3.19 on the other computer', () => {
  it('runs a constant script here as it is, and there in its login shell as one quoted word', () => {
    expect(nodeOn('here', CLOCK_SCRIPT)).toStrictEqual(['node', '-e', CLOCK_SCRIPT])
    const words = nodeOn('matt@mini.invalid', CLOCK_SCRIPT)
    expect(words.slice(0, 1)).toStrictEqual(['ssh'])
    expect(words.at(-2)).toBe('matt@mini.invalid')
    expect(words.at(-1)).toBe(loginShell(`node -e ${shellQuote(CLOCK_SCRIPT)}`))
    expect(nodeOn('matt@mini.invalid', 'x', { background: true }).at(-1)).toBe(loginShell(`nohup node -e ${shellQuote('x')} >/dev/null 2>&1 </dev/null &`))
    expect(() => nodeOn('-oProxyCommand=x', 'x')).toThrow()
  })

  it('the script arrives whole through the shell there', () => {
    // The remote command as ssh would hand it to the shell there, with a made-up home.
    const home = mkdtempSync(path.join(os.tmpdir(), 'picture-measures-'))
    try {
      const ran = spawnSync('/bin/sh', ['-c', nodeOn('matt@mini.invalid', CLOCK_SCRIPT).at(-1)], {
        input: '?\n', encoding: 'utf8', env: { HOME: home, SHELL: '/bin/sh', PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` },
      })
      expect(ran.status).toBe(0)
      expect(Number(ran.stdout.trim())).toBeGreaterThan(1_700_000_000_000)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('serves the page at 127.0.0.1 on the port it is given, and its stop script stops it', async () => {
    const port = await freePort()
    const child = spawn('node', ['-e', pageServerScript(port)], { stdio: 'ignore' })
    try {
      let page
      for (let i = 0; i < 50 && !page; i++) {
        page = await fetch(pageUrl(port)).then(r => r.text()).catch(() => undefined)
        if (!page) await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(page).toBe(pageHtml())
      const exited = new Promise(resolve => child.on('exit', resolve))
      const stopped = spawnSync('node', ['-e', stopScript(port)], { encoding: 'utf8' })
      expect(stopped.stdout.trim()).toBe('page stopped')
      await expect(exited).resolves.toBe(0)
    } finally { child.kill() }
  })

  it('takes --port as a port number only: it goes into the scripts sent to the server', () => {
    expect(PAGE_PORT, 'the round\'s default').toBe(47185)
    expect(pageUrl()).toBe('http://127.0.0.1:47185/measure.html')
    expect(checkPort('8123')).toBe(8123)
    for (const bad of ['0', '65536', 'abc', '80;touch x', '$(id)', '', '1e3', '-1']) expect(() => checkPort(bad), bad).toThrow(/--port takes a port number/)
    expect(pageServerScript(8123)).toContain("server.listen(8123, '127.0.0.1')")
    expect(stopScript(8123)).toContain('http://127.0.0.1:8123/stop')
    expect(windowCode({ url: pageUrl(8123) })).toContain('http://127.0.0.1:8123/measure.html')
    const command = spawnSync(process.execPath, [fileURLToPath(new URL('./browserPictureMeasures.mjs', import.meta.url)), 'stop', '--server', 'here', '--port', '80;touch x'], { encoding: 'utf8' })
    expect(command.status).toBe(1)
    expect(command.stderr).toMatch(/--port takes a port number/)
  })

  it('stop, at a port with no page, says so', async () => {
    const port = await freePort()
    const command = spawnSync(process.execPath, [fileURLToPath(new URL('./browserPictureMeasures.mjs', import.meta.url)), 'stop', '--server', 'here', '--port', String(port)], { encoding: 'utf8' })
    expect(command.stdout.trim()).toBe('no page was running')
  })
})
