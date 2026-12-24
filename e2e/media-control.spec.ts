// Video support — controlling the player from the `cooperate media` CLI, and `cooperate show` at a time — Phase: none, a smaller feature (REQ-017, REQ-018, REQ-019, REQ-020, REQ-030)
// Test Plan: video-support §4.5.2, §4.5.6
// Each test launches its own app on a workspace holding colors.mp4 (6 s, one colour per second)
// and runs the real `cooperate` CLI in a real terminal. The CLI goes through the reverse API to the
// renderer that owns the player, exactly as the agent's media tools do. The player's clock is
// read from the element; the built-in control bar is clicked where Chromium draws it.
import { test, expect } from '@playwright/test'
import { bringNodeIntoView, seedTerminal } from './fixtures/electron-app'
import { cate, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { cleanupMediaApps, launchMediaApp, player, readPlayer } from './fixtures/media-app'

test.afterEach(async () => {
  await cleanupMediaApps()
})

/** The one media panel's id, once `cooperate media open` has made it. */
async function mediaPanelId(page: import('playwright').Page): Promise<string> {
  // The innermost host: the canvas is a panel host too, and holds the document's.
  const host = page.locator('[data-panel-host]:not(:has([data-panel-host])):has(video)')
  await expect(host).toHaveCount(1)
  return (await host.getAttribute('data-panel-host'))!
}

test('T-E-013 `cooperate media` seeks, plays, pauses, sets speed and plays a range that stops at its end', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const opened = await runCate(app.page, terminal, 'media', 'open', 'rec/colors.mp4')
  expect(opened).toContain('colors.mp4 · 0:00 / 0:06 · paused')
  const panelId = await mediaPanelId(app.page)

  await test.step('seek 4.5', async () => {
    await runCate(app.page, terminal, 'media', 'seek', '4.5', 'rec/colors.mp4')
    expect((await readPlayer(app.page, panelId)).time).toBeCloseTo(4.5, 1)
  })

  await test.step('play, then pause', async () => {
    await runCate(app.page, terminal, 'media', 'seek', '0', 'rec/colors.mp4')
    await runCate(app.page, terminal, 'media', 'play', 'rec/colors.mp4')
    await expect.poll(async () => (await readPlayer(app.page, panelId)).time).toBeGreaterThan(0.3)
    await runCate(app.page, terminal, 'media', 'pause', '--panel', panelId)
    expect((await readPlayer(app.page, panelId)).paused).toBe(true)
  })

  await test.step('speed 2', async () => {
    await runCate(app.page, terminal, 'media', 'speed', '2', 'rec/colors.mp4')
    expect((await readPlayer(app.page, panelId)).rate).toBe(2)
    await runCate(app.page, terminal, 'media', 'speed', '1', 'rec/colors.mp4')
  })

  await test.step('a 1–2 s range plays and stops within 0.25 s of 2 s', async () => {
    const started = await runCate(app.page, terminal, 'media', 'play', 'rec/colors.mp4', '--from', '1', '--to', '2')
    expect(started).toContain('playing')
    await expect.poll(async () => (await readPlayer(app.page, panelId)).paused, { timeout: 5_000 }).toBe(true)
    expect(Math.abs((await readPlayer(app.page, panelId)).time - 2)).toBeLessThanOrEqual(0.25)
  })
})

test('T-E-014 the user clicking the scrub bar ends a looping range, and state reports the user\'s position', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  await runCate(app.page, terminal, 'media', 'open', 'rec/colors.mp4')
  const panelId = await mediaPanelId(app.page)
  // The player opens beside the terminal; scroll the canvas so its control bar is on screen.
  const videoNode = await app.page.evaluate(id => window.__cateE2E!.nodes().find(n => n.panelId === id)!.id, panelId)
  await bringNodeIntoView(app.page, videoNode, { x: 320, y: 60 })
  await runCate(app.page, terminal, 'media', 'play', 'rec/colors.mp4', '--from', '1', '--to', '2', '--loop')
  const looping = JSON.parse(await runCate(app.page, terminal, 'media', 'state', 'rec/colors.mp4', '--json'))
  expect(looping.range).toEqual({ from: 1, to: 2, loop: true })

  // Act: the user clicks near the right end of Chromium's timeline (its bottom row).
  const box = (await player(app.page, panelId).boundingBox())!
  const target = { x: box.x + box.width * 0.8, y: box.y + box.height - 20 }
  // An unfocused canvas panel takes the first click to focus itself, as for any user.
  const videoHost = app.page.locator(`[data-node-id="${videoNode}"]`)
  await videoHost.locator('[data-unfocused-overlay]').click({ position: { x: 20, y: 20 } })
  await expect(videoHost.locator('[data-unfocused-overlay]')).toHaveCSS('pointer-events', 'none')
  const onVideo = await app.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, target)
  expect(onVideo, 'the timeline point must be on screen and on the video').toBe('VIDEO')
  await app.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await app.page.mouse.click(target.x, target.y)

  await expect.poll(async () => (await readPlayer(app.page, panelId)).time, { timeout: 5_000 }).toBeGreaterThan(3)
  const after = JSON.parse(await runCate(app.page, terminal, 'media', 'state', 'rec/colors.mp4', '--json'))
  expect(after.range).toBeNull()
  expect(after.time).toBeGreaterThan(3)
})

/** Whether the panel's whole box is inside the window. */
async function panelInView(page: import('playwright').Page, panelId: string): Promise<boolean> {
  return page.evaluate((id) => {
    const host = document.querySelector(`[data-panel-host="${id}"]:not(:has([data-panel-host]))`)
    if (!host) return false
    const r = host.getBoundingClientRect()
    return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight
  }, panelId)
}

test('T-E-024 `cooperate show file <video> <time>` brings the player into view, paused at that time; a text file refuses a time', async () => {
  const app = await launchMediaApp(['colors.mp4', ['nomatch/notes.md', 'notes.md']])
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  await runCate(app.page, terminal, 'media', 'open', 'rec/colors.mp4')
  const panelId = await mediaPanelId(app.page)
  // Scroll the canvas far from the player, so only the show can bring it back.
  await app.page.evaluate(() => window.__cateE2E!.setViewport({ x: -6000, y: -6000 }))
  await expect.poll(() => panelInView(app.page, panelId)).toBe(false)

  const shown = JSON.parse(await runCate(app.page, terminal, 'show', 'file', 'rec/colors.mp4', '0:04', '--json'))
  expect(shown).toMatchObject({ ok: true, panelId, panelShown: true, targetShown: true, timeLabel: '0:04' })
  await expect.poll(() => panelInView(app.page, panelId)).toBe(true)
  const at4 = await readPlayer(app.page, panelId)
  expect([at4.paused, Math.abs(at4.time - 4) < 0.1]).toEqual([true, true])

  await test.step('a playing player is paused at the time', async () => {
    await runCate(app.page, terminal, 'media', 'play', 'rec/colors.mp4')
    await expect.poll(async () => (await readPlayer(app.page, panelId)).paused).toBe(false)
    await runCate(app.page, terminal, 'show', 'file', 'rec/colors.mp4', '1.5')
    const at15 = await readPlayer(app.page, panelId)
    expect([at15.paused, Math.abs(at15.time - 1.5) < 0.1]).toEqual([true, true])
  })

  await test.step('a time on a text file is refused', async () => {
    const refused = await runInCateTerminal(app.page, terminal, cate('show', 'file', 'rec/notes.md', '0:04'))
    expect(refused.code).not.toBe(0)
    expect(refused.output).toContain('at is only supported for video and audio files')
  })
})
