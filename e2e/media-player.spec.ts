// Video support — playing video and audio in the document panel — Phase: none, a smaller feature (REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, REQ-006, REQ-007)
// Test Plan: video-support §4.1.2, §4.2
// Each test launches its own app on a fresh workspace holding the committed media fixtures
// (e2e/fixtures/media). Chromium decodes for real, streaming through the cooperate-media: protocol.
// The built-in control bar lives in Chromium's closed shadow root, so the clock is read from the
// element, and colours are read from the decoded picture.
import { test, expect } from '@playwright/test'
import { revealInFileManager } from '../src/shared/i18n/locales/en/common.json'
import path from 'node:path'
import { seedTerminal } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { centrePixel, cleanupMediaApps, launchMediaApp, openMedia, panelHost, player, readPlayer } from './fixtures/media-app'

test.afterEach(async () => {
  await cleanupMediaApps()
})

test('T-E-001 a video opens with its duration, plays, and a seek lands on the frame at that time', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const panelId = await openMedia(app, 'colors.mp4')

  await expect.poll(async () => (await readPlayer(app.page, panelId)).duration).toBe(6)

  await test.step('play advances the clock', async () => {
    await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.play())
    await expect.poll(async () => (await readPlayer(app.page, panelId)).time).toBeGreaterThan(0.3)
  })

  await test.step('seeking to 4.5 s lands there and shows second 4 (magenta)', async () => {
    await player(app.page, panelId).evaluate(async (el: HTMLMediaElement) => {
      el.pause()
      el.currentTime = 4.5
      await new Promise(resolve => el.addEventListener('seeked', resolve, { once: true }))
    })
    const reading = await readPlayer(app.page, panelId)
    expect(Math.abs(reading.time - 4.5)).toBeLessThan(0.1)
    const [r, g, b] = await centrePixel(app.page, panelId)
    expect(r).toBeGreaterThan(200)
    expect(g).toBeLessThan(60)
    expect(b).toBeGreaterThan(200)
  })

  await test.step('the stream answers a byte range with 206', async () => {
    const answer = await player(app.page, panelId).evaluate(async (el: HTMLMediaElement) => {
      const res = await fetch(el.src, { headers: { Range: 'bytes=100-199' } })
      return { status: res.status, range: res.headers.get('content-range'), bytes: (await res.arrayBuffer()).byteLength }
    })
    expect(answer).toEqual({ status: 206, range: expect.stringMatching(/^bytes 100-199\/\d+$/), bytes: 100 })
  })
})

test('T-E-002 a video opens as a playable document panel from the file tree on the canvas and with `cooperate editor open` in tabs-only mode', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const file = path.join(app.workspace, 'rec', 'colors.mp4')
  const nodeId = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const terminalPanel = await app.page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.panelId, nodeId)

  await test.step('a click in the file tree opens it on the canvas', async () => {
    await app.page.evaluate(() => {
      window.__cateE2E!.setSidebarHidden('left', false)
      window.__cateE2E!.openSidebarView('explorer')
    })
    const files = app.page.locator('[data-nav-section-body="files"]')
    await files.locator(`[data-filepath="${path.join(app.workspace, 'rec')}"]`).click()
    await files.locator(`[data-filepath="${file}"]`).click()
    // The canvas already holds the terminal, so the app asks where to put it: take the best spot.
    await expect(app.page.getByText('Pick a spot')).toBeVisible()
    await app.page.keyboard.press('1')
    const node = app.page.locator('[data-node-id]').filter({ has: app.page.locator('video') })
    await expect(node).toHaveCount(1)
    await expect.poll(() => node.locator('video').evaluate((el: HTMLVideoElement) => el.duration)).toBe(6)
    await expect(node.locator('video')).toHaveAttribute('src', /^cooperate-media:\/\/media\//)
  })

  await test.step('with the canvas closed, `cooperate editor open` opens it in a tab', async () => {
    const canvasId = await app.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    expect(await app.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), terminalPanel)).toBe(true)
    await app.page.evaluate(id => window.__cateE2E!.closePanel(id!), canvasId)
    await expect.poll(() => app.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBeNull()
    await expect(app.page.locator('video')).toHaveCount(0)

    await runCate(app.page, terminalPanel, 'editor', 'open', 'rec/colors.mp4')

    const video = app.page.locator('[data-panel-host] video')
    await expect(video).toHaveCount(1)
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.duration)).toBe(6)
    await expect(app.page.locator('[data-node-id]')).toHaveCount(0)
  })
})

test('T-E-003 an audio file plays with no caption strip and no header media controls', async () => {
  const app = await launchMediaApp(['tone.m4a'])
  const panelId = await openMedia(app, 'tone.m4a')

  await expect.poll(async () => (await readPlayer(app.page, panelId)).duration).toBeCloseTo(4, 0)
  await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.play())
  await expect.poll(async () => (await readPlayer(app.page, panelId)).time).toBeGreaterThan(0.3)
  await expect(panelHost(app.page, panelId).locator('audio')).toBeVisible()
  await expect(panelHost(app.page, panelId).locator('video')).toHaveCount(0)
  await expect(panelHost(app.page, panelId).locator('[data-caption-strip]')).toHaveCount(0)
  await expect(panelHost(app.page, panelId).locator('[data-media-controls]')).toHaveCount(0)
})

for (const [file, what] of [['undecodable.mp4', 'an MPEG-2 video'], ['nopicture.mov', 'a ProRes video with only playable audio']] as const) {
  test(`T-E-004 ${what} shows the can't-play message instead of a player`, async () => {
    const app = await launchMediaApp([file])
    const panelId = await openMedia(app, file)

    const host = panelHost(app.page, panelId)
    await expect(host.getByText(/This video's format can't be played in /)).toBeVisible()
    await expect(host.getByRole('button', { name: process.platform === 'darwin' ? revealInFileManager.darwin : process.platform === 'win32' ? revealInFileManager.win32 : revealInFileManager.linux })).toBeVisible()
    await expect(host.locator('video')).toHaveCount(0)
    await expect(host.locator('[data-media-controls]')).toHaveCount(0)
  })
}

test('T-E-005 after a save and reload the video is back where it was, paused', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const panelId = await openMedia(app, 'colors.mp4')
  await expect.poll(async () => (await readPlayer(app.page, panelId)).duration).toBe(6)
  await player(app.page, panelId).evaluate(async (el: HTMLMediaElement) => {
    el.currentTime = 4
    await new Promise(resolve => el.addEventListener('seeked', resolve, { once: true }))
  })

  await app.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())

  const video = app.page.locator('[data-panel-host] video')
  await expect(video).toHaveCount(1)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState)).toBeGreaterThanOrEqual(1)
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBe(4)
  expect(await video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true)
})
