// Video support — captions under the picture — Phase: none, a smaller feature (REQ-008–REQ-012, REQ-014)
// Test Plan: video-support §4.4
// Each test launches its own app on a workspace holding colors.mp4 (6 s, one colour per second)
// and a transcript fixture beside it (colors.vtt: one cue per second, Sam and Dana in turn).
// Captions are drawn by the app from the parsed cues, in a strip under the video's box; the
// strip's text, size and colours are read from the page, the player's clock from the element.
import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from '@playwright/test'
import { seedTerminal } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { captionStrip, cleanupMediaApps, launchMediaApp, openMedia, panelHost, player, restartMediaApp, readPlayer, seekPlayer, showWholePanel } from './fixtures/media-app'

test.afterEach(async () => {
  await cleanupMediaApps()
})

test('T-E-008 the strip sits below the video and follows playback, seeks and a CLI range', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const panelId = await openMedia(app, 'colors.mp4')
  const strip = captionStrip(app.page, panelId)
  await expect(strip).toBeVisible()

  await test.step('below the video box, never over it', async () => {
    const video = (await player(app.page, panelId).boundingBox())!
    const box = (await strip.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(video.y + video.height - 0.5)
    expect(box.width).toBeCloseTo(video.width, 0)
  })

  await test.step('a seek shows that second\'s cue', async () => {
    await seekPlayer(app.page, panelId, 2.5)
    await expect(strip).toHaveText('Sam: Blue for the third second')
  })

  await test.step('the text changes as it plays', async () => {
    await seekPlayer(app.page, panelId, 0.2)
    await expect(strip).toHaveText('Sam: The picture is red')
    await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.play())
    await expect(strip).toHaveText('Dana: Now it turns green', { timeout: 3000 })
    await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.pause())
  })

  await test.step('a `cooperate media play --from 3 --to 5` range is captioned as it plays', async () => {
    const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
    await runCate(app.page, terminal, 'media', 'play', 'rec/colors.mp4', '--from', '3', '--to', '5')
    await expect(strip).toHaveText('Dana: Yellow means the export button broke')
    await expect(strip).toHaveText('Sam: Magenta follows', { timeout: 3000 })
  })
})

test('T-E-009 an SRT transcript beside the video captions it', async () => {
  const app = await launchMediaApp([['colors.mp4', 'colors-srt/colors.mp4'], 'colors-srt/colors.srt'])
  const panelId = await openMedia(app, 'colors-srt/colors.mp4')
  await seekPlayer(app.page, panelId, 1.5)
  await expect(captionStrip(app.page, panelId)).toHaveText('Alex: srt green')
})

test('T-E-010 with no matching transcript there is no strip and the Captions button shows off', async () => {
  const app = await launchMediaApp([['colors.mp4', 'nomatch/colors.mp4'], 'nomatch/notes.md'])
  const panelId = await openMedia(app, 'nomatch/colors.mp4')
  const captions = panelTitle(panelHost(app.page, panelId)).locator('[data-media-captions]')
  await expect(captions).toBeVisible()
  await expect(captions).toHaveAttribute('aria-pressed', 'false')
  await expect(captions).toHaveCSS('opacity', '0.55')
  await expect(captionStrip(app.page, panelId)).toHaveCount(0)
})

test('T-E-026 a sparse transcript gives no strip, but `cooperate media state` reports it as the transcript in use', async () => {
  const app = await launchMediaApp([['colors.mp4', 'sparse/colors.mp4'], 'sparse/colors.txt'])
  const panelId = await openMedia(app, 'sparse/colors.mp4')
  await expect(panelTitle(panelHost(app.page, panelId)).locator('[data-media-captions]')).toHaveCSS('opacity', '0.55')
  await expect(captionStrip(app.page, panelId)).toHaveCount(0)
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const state = JSON.parse(await runCate(app.page, terminal, 'media', 'state', 'rec/sparse/colors.mp4', '--json')) as { transcript: { path: string; sparse: boolean; usable: boolean } }
  expect(state.transcript).toEqual({ path: `${app.workspace}/rec/sparse/colors.txt`, chosen: false, usable: true, sparse: true })
})

test('T-E-027 hiding captions survives a save and reload of the workspace', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const panelId = await openMedia(app, 'colors.mp4')
  await expect(captionStrip(app.page, panelId)).toBeVisible()
  await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  await panelTitle(panelHost(app.page, panelId)).locator('[data-media-captions]').click()
  await expect(captionStrip(app.page, panelId)).toHaveCount(0)
  await app.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  const captions = panelTitle(panelHost(app.page, panelId)).locator('[data-media-captions]')
  await expect(captions).toHaveAttribute('aria-pressed', 'false')
  await expect(captions).toHaveCSS('opacity', '1')
  await expect(captionStrip(app.page, panelId)).toHaveCount(0)
})

test('T-E-011 the strip menu sets the size and high contrast for every media panel, and both survive a restart', async () => {
  let app = await launchMediaApp(['colors.mp4', 'colors.vtt', ['colors.mp4', 'b/colors.mp4'], ['colors.vtt', 'b/colors.vtt']])
  const first = await openMedia(app, 'colors.mp4')
  const second = await openMedia(app, 'b/colors.mp4', { x: 200, y: 1400 })
  await showWholePanel(app.page, first)
  const strip = captionStrip(app.page, first)
  await expect(strip).toHaveCSS('font-size', '15px')
  const mediumHeight = (await strip.boundingBox())!.height

  await test.step('right-click → Large', async () => {
    await strip.click({ button: 'right' })
    const menu = app.page.getByRole('menu', { name: 'Caption options' })
    await expect(menu.getByRole('menuitemradio', { name: 'Medium', exact: true })).toHaveAttribute('aria-checked', 'true')
    await menu.getByRole('menuitemradio', { name: 'Large', exact: true }).click()
    await expect(strip).toHaveCSS('font-size', '19px')
    expect((await strip.boundingBox())!.height).toBeGreaterThan(mediumHeight)
  })

  await test.step('right-click → High contrast', async () => {
    await strip.click({ button: 'right' })
    await app.page.getByRole('menu', { name: 'Caption options' }).getByRole('menuitemcheckbox', { name: 'High contrast' }).click()
    await expect(strip).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await expect(strip).toHaveCSS('color', 'rgb(255, 255, 255)')
  })

  await test.step('the other media panel follows', async () => {
    await expect(captionStrip(app.page, second)).toHaveCSS('font-size', '19px')
    await expect(captionStrip(app.page, second)).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  })

  await test.step('both survive an app restart', async () => {
    app = await restartMediaApp(app)
    const panelId = await openMedia(app, 'colors.mp4')
    await expect(captionStrip(app.page, panelId)).toHaveCSS('font-size', '19px')
    await expect(captionStrip(app.page, panelId)).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  })
})

test('T-E-012 fullscreen keeps the picture and themed captions together', async () => {
  // The test window is made not fullscreenable first, so the page's fullscreen stays inside the
  // window: what is checked is the page (the fullscreen element and its layout), and the window
  // never becomes a macOS full-screen Space over the person's screen. Leaving fullscreen is not
  // driven (Esc is handled by the browser process, which Playwright's keys never reach); T-I-018
  // covers the exit logic.
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  await app.page.evaluate(() => window.electronAPI.settingsSet('activeThemeId', 'cooperate-light'))
  const native = await app.electronApp.browserWindow(app.page)
  await native.evaluate(win => win.setFullScreenable(false))
  const panelId = await openMedia(app, 'colors.mp4')
  const strip = captionStrip(app.page, panelId)
  await expect(strip).toBeVisible()
  await showWholePanel(app.page, panelId)
  await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.play())
  // Chromium's own fullscreen gesture: a double-click on the picture.
  await player(app.page, panelId).dblclick()
  // The container enters fullscreen before the fullscreenchange handler removes the video from the stack.
  await expect.poll(() => player(app.page, panelId).evaluate(el =>
    document.fullscreenElement === el.closest('[data-media-player]') && !el.matches(':fullscreen'),
  )).toBe(true)
  const before = (await readPlayer(app.page, panelId)).time
  await expect.poll(async () => (await readPlayer(app.page, panelId)).time).toBeGreaterThan(before + 0.2)
  await expect(strip).toBeVisible()
  await expect(strip).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  const stage = panelHost(app.page, panelId).locator('[data-media-stage]')
  await expect(stage).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  const video = (await player(app.page, panelId).boundingBox())!
  expect((await strip.boundingBox())!.y).toBeGreaterThanOrEqual(video.y + video.height - 0.5)

  await test.step('switching to CoOperate Dark updates the open fullscreen player', async () => {
    await app.page.evaluate(() => window.electronAPI.settingsSet('activeThemeId', 'cooperate-dark'))
    await expect(strip).toHaveCSS('background-color', 'rgb(20, 29, 49)')
    await expect(stage).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  })

  // The window itself never went fullscreen.
  expect(await native.evaluate(win => win.isFullScreen())).toBe(false)
  await native.dispose()
})
