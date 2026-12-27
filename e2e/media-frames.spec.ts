// Video support — frames the agent sees, the capture button, and the chat — Phase: none, a smaller feature (REQ-022, REQ-023, REQ-025, REQ-026, REQ-027, REQ-028)
// Test Plan: video-support §4.6
// Each test launches its own app on a workspace holding colors.mp4 (6 s; second N is one colour:
// red, green, blue, yellow, magenta, cyan). Frames are captured through the real `cooperate` CLI, which
// reaches the renderer through the reverse API as the agent's media_frame tool does; the saved
// PNGs are read from disk and their centre pixels prove which second each frame came from. The
// capture-button tests paste the real clipboard into agent chats whose agent is stood in for in
// main (sessions start, prompts are recorded); T-E-025 sends to a real Pi on a scripted faux model,
// so the message and its image land in Pi's session file, and then reopens the chat from that file.
import { panelTitle } from './fixtures/window-tabs'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { seedTerminal } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { cleanupMediaApps, launchMediaApp, openMedia, player, readPlayer, seekPlayer, showWholePanel, type MediaApp } from './fixtures/media-app'
import { clipboardFlavors, pasteFromClipboard } from './fixtures/context'
import { openPiGate } from './fixtures/context-app'
import { focusPanel, installFauxResponder } from './fixtures/faux-pi'
import { bringNodeIntoView, waitForFirstPaint } from './fixtures/electron-app'

test.afterEach(async () => {
  await cleanupMediaApps()
})

/** The RGB at the centre of a PNG on disk. */
async function centreOf(file: string): Promise<[number, number, number]> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
  const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
  return [data[at], data[at + 1], data[at + 2]]
}

/** Close enough to a pure colour after H.264 and scaling. */
function near(actual: [number, number, number], expected: [number, number, number]): boolean {
  return actual.every((value, i) => Math.abs(value - expected[i]) < 40)
}

interface FrameOut { time: number; timeLabel: string; requested: number; path: string; width: number; height: number }

test('T-E-015 three frames come back as 320×180 PNGs of the right seconds, in order', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const result = JSON.parse(await runCate(app.page, terminal, 'media', 'frame', 'rec/colors.mp4', '--at', '4.5', '--at', '0.5', '--at', '2.5', '--json')) as { frames: FrameOut[] }
  expect(result.frames.map(frame => frame.requested)).toEqual([0.5, 2.5, 4.5])
  const expected: Array<[number, number, number]> = [[255, 0, 0], [0, 0, 255], [255, 0, 255]]
  for (const [i, frame] of result.frames.entries()) {
    expect(path.dirname(frame.path)).toBe(path.join(app.workspace, '.cooperate', 'frames', 'cli'))
    expect(path.basename(frame.path)).toBe(`colors 0-00-0${Math.floor(frame.requested)}.png`)
    const meta = await sharp(frame.path).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 320, 180])
    const centre = await centreOf(frame.path)
    expect(near(centre, expected[i]), `frame at ${frame.requested}s is ${centre}`).toBe(true)
  }
})

test('T-E-016 capturing while the player plays leaves it playing at the same speed and volume', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const panelId = await openMedia(app, 'colors.mp4')
  await player(app.page, panelId).evaluate((el: HTMLMediaElement) => { el.volume = 0.4; el.currentTime = 1; return el.play() })
  const before = await readPlayer(app.page, panelId)
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  await runCate(app.page, terminal, 'media', 'frame', 'rec/colors.mp4', '--at', '5', '--at', '0.2')
  const after = await readPlayer(app.page, panelId)
  expect(after.paused).toBe(false)
  expect(after.rate).toBe(before.rate)
  expect(await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.volume)).toBeCloseTo(0.4)
  // The clock kept moving forward from where the user was; the capture never seeked it.
  expect(after.time).toBeGreaterThan(before.time)
  expect(after.time).toBeLessThan(before.time + 4)
})

test('T-E-017 a media_frame message shows its frames; a thumbnail opens the PNG as a tab', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  await app.electronApp.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const result = JSON.parse(await runCate(app.page, terminal, 'media', 'frame', 'rec/colors.mp4', '--at', '1.5', '--at', '3.5', '--json')) as { frames: FrameOut[] }
  const seeded = await app.page.evaluate(({ frames }) => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, [{
    type: 'tool', id: 'frames', toolCallId: 'call-frames', name: 'media_frame', args: { path: 'rec/colors.mp4', at: [1.5, 3.5] }, status: 'success',
    result: JSON.stringify({ frames, transcriptPath: null }),
  }]), { frames: result.frames })

  await test.step('the chat goes to a tab and the canvas closes, leaving the window tabs-only', async () => {
    await app.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), seeded.panelId)
    for (const canvas of await app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await app.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), seeded.panelId)
  })

  const row = app.page.locator('[data-message-id="frames"]')
  await expect(row).toContainText('Captured 2 frames')
  const thumbnails = row.locator('[data-frame-thumbnail]')
  await expect(thumbnails).toHaveCount(2)
  await expect(thumbnails.nth(1).locator('[data-frame-time]')).toHaveText('0:03')
  await expect(row).not.toContainText('.png')

  await thumbnails.nth(1).click()
  await expect.poll(() => app.page.evaluate(file => window.__cateE2E!.panelForFile(file), result.frames[1].path)).not.toBeNull()
  const opened = (await app.page.evaluate(file => window.__cateE2E!.panelForFile(file), result.frames[1].path))!
  await expect.poll(() => app.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, opened)).toBe('dock')

  await test.step('the row\'s subject opens the video at the first frame\'s time', async () => {
    // The PNG opened as a tab over the chat: close it to get back to the chat.
    await app.page.evaluate(id => window.__cateE2E!.closePanel(id), opened)
    await expect(row).toBeVisible()
    await row.locator('button[data-activity-subject]').click()
    const video = path.join(app.workspace, 'rec', 'colors.mp4')
    await expect.poll(() => app.page.evaluate(file => window.__cateE2E!.panelForFile(file), video)).not.toBeNull()
    const playerId = (await app.page.evaluate(file => window.__cateE2E!.panelForFile(file), video))!
    await expect.poll(async () => Math.abs((await readPlayer(app.page, playerId)).time - result.frames[0].time)).toBeLessThan(0.1)
    expect((await readPlayer(app.page, playerId)).paused).toBe(true)
  })
})

test('T-E-018 a chat\'s frames are hidden from Files and removed when the chat is deleted', async () => {
  const app = await launchMediaApp(['colors.mp4'])
  const seeded = await app.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, [{ type: 'assistant', id: 'hello', text: 'Frames ahead', streaming: false }]))
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const folder = path.join(app.workspace, '.cooperate', 'frames', seeded.chatId)
  await runCate(app.page, terminal, 'media', 'frame', 'rec/colors.mp4', '--at', '1', '--out', `.cooperate/frames/${seeded.chatId}/`)
  expect(await fs.readdir(folder)).toEqual(['colors 0-00-01.png'])

  await test.step('Files does not list the frames folder', async () => {
    await app.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const files = app.page.locator('[data-nav-region="files"]')
    await expect(files.getByText('rec', { exact: true })).toBeVisible()
    await expect(files.getByText('.cooperate', { exact: true })).toHaveCount(0)
    await expect(files.getByText('frames', { exact: true })).toHaveCount(0)
  })

  await test.step('deleting the chat removes its frames folder', async () => {
    await app.page.evaluate(id => window.__cateE2E!.deleteChat(id), seeded.chatId)
    await expect.poll(() => fs.access(folder).then(() => 'there', () => 'gone')).toBe('gone')
  })
})

/** Stand in for the agent in main: sessions start and prompts are recorded; one model enables the
 *  existing-chat composer. */
async function interceptAgent(app: MediaApp): Promise<void> {
  await openPiGate(app.electronApp)
  await app.electronApp.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __mediaPrompts: Array<{ text: string; images: number }> }
    g.__mediaPrompts = []
    const replace = (channel: string, handler: (...args: unknown[]) => unknown): void => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, ...args) => handler(...args))
    }
    replace('coding:create', () => ({ ok: true }))
    replace('coding:prompt', (_panelId, text, images) => { g.__mediaPrompts.push({ text: text as string, images: Array.isArray(images) ? images.length : 0 }) })
    for (const channel of ['coding:setAutoCompaction', 'coding:setThinkingLevel', 'coding:dispose']) replace(channel, () => undefined)
    replace('coding:getCommands', () => [])
    replace('coding:getState', () => ({}))
    replace('coding:getSessionStats', () => null)
    replace('coding:stop', () => ({ steering: [], followUp: [] }))
    replace('coding:listModels', () => [{ provider: 'scroll-fixture', id: 'fx', label: 'fx' }])
  })
}
const prompts = (app: MediaApp) => app.electronApp.evaluate(() => (globalThis as unknown as { __mediaPrompts: Array<{ text: string; images: number }> }).__mediaPrompts)

async function openAgentPanel(app: MediaApp): Promise<{ panelId: string; nodeId: string }> {
  const panelId = await app.page.evaluate(point => window.__cateE2E!.createCateAgent(point), { x: 900, y: 700 })
  const nodeId = (await app.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await bringNodeIntoView(app.page, nodeId, { x: 360, y: 150 })
  await waitForFirstPaint(app.page, `[data-panel-host="${panelId}"] textarea`)
  return { panelId, nodeId }
}
const composerOf = (app: MediaApp, panelId: string) => app.page.locator(`[data-panel-host="${panelId}"] textarea:not([aria-label^="Reply "])`).first()

/** Seek the video to 2.5 s and press Capture frame in its header. */
async function captureAt(app: MediaApp, panelId: string): Promise<void> {
  await showWholePanel(app.page, panelId)
  await seekPlayer(app.page, panelId, 2.5)
  await panelTitle(app.page.locator(`[data-panel-host="${panelId}"]`)).locator('[data-media-capture]').click()
  await expect(app.page.getByTestId('transient-notice')).toBeVisible()
}

test('T-E-019 Capture frame saves the PNG beside the video, copies image and moment, and pastes as image and context chips', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  await interceptAgent(app)
  const video = await openMedia(app, 'colors.mp4')

  await test.step('two captures at 2.5 s: `colors 0-00-02.png`, then `colors 0-00-02 2.png`, and no chat changed', async () => {
    await captureAt(app, video)
    await expect.poll(() => fs.readdir(path.join(app.workspace, 'rec')).then(names => names.filter(n => n.endsWith('.png')))).toEqual(['colors 0-00-02.png'])
    expect(near(await centreOf(path.join(app.workspace, 'rec', 'colors 0-00-02.png')), [0, 0, 255])).toBe(true)
    await captureAt(app, video)
    await expect.poll(() => fs.readdir(path.join(app.workspace, 'rec')).then(names => names.filter(n => n.endsWith('.png')).sort())).toEqual(['colors 0-00-02 2.png', 'colors 0-00-02.png'])
    const flavors = await clipboardFlavors(app.electronApp)
    expect(flavors.text).toBe('@context[moment "colors.mp4 at 0:02"]')
    expect(flavors.html).toContain(`data-cate-frame-path="${path.join(app.workspace, 'rec', 'colors 0-00-02 2.png')}"`)
    expect(await app.electronApp.evaluate(({ clipboard }) => clipboard.readImage().getSize())).toEqual({ width: 320, height: 180 })
    expect(await prompts(app)).toEqual([])
  })

  const agent = await openAgentPanel(app)
  const host = app.page.locator(`[data-panel-host="${agent.panelId}"]`)

  await test.step('in the new-chat composer: an image chip and a VIDEO context chip', async () => {
    await composerOf(app, agent.panelId).click()
    await pasteFromClipboard(app.electronApp, app.page)
    await expect(host.locator('[data-testid="composer-chips"] img')).toHaveCount(1)
    const chip = host.locator('[data-testid="context-chip"]')
    await expect(chip).toHaveCount(1)
    await expect(chip.locator('.ctx-kind')).toHaveText('video')
    await expect(chip.locator('.ctx-kind')).toHaveCSS('text-transform', 'uppercase')
    await expect(chip.locator('.ctx-label')).toHaveText('colors.mp4 at 0:02')
    await composerOf(app, agent.panelId).press('Enter')
    await expect.poll(async () => (await prompts(app)).length, { timeout: 10_000 }).toBe(1)
    expect((await prompts(app))[0].images).toBe(1)
  })

  await test.step('in the ongoing chat: a VIDEO context chip and the image', async () => {
    await captureAt(app, video)
    await bringNodeIntoView(app.page, agent.nodeId, { x: 360, y: 150 })
    await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), agent.panelId)
    const box = composerOf(app, agent.panelId)
    await expect(box).toBeEnabled()
    await box.click()
    await pasteFromClipboard(app.electronApp, app.page)
    const chip = host.getByTestId('composer-chips').getByTestId('context-chip')
    await expect(chip.locator('.ctx-kind')).toHaveText('video')
    await expect(chip.locator('.ctx-label')).toHaveText('colors.mp4 at 0:02')
    await expect(host.locator('[data-reply-card]')).toHaveCount(0)
    await expect(box).toBeFocused()
    await expect(host.locator('[data-testid="composer-chips"] img')).toHaveCount(1)
  })
})

test('T-E-020 a sent capture shows as a thumbnail in the thread, and clicking it opens the PNG', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  await interceptAgent(app)
  const video = await openMedia(app, 'colors.mp4')
  await captureAt(app, video)
  const saved = path.join(app.workspace, 'rec', 'colors 0-00-02.png')
  await expect.poll(() => fs.access(saved).then(() => true, () => false)).toBe(true)
  const agent = await openAgentPanel(app)
  await composerOf(app, agent.panelId).click()
  await pasteFromClipboard(app.electronApp, app.page)
  await composerOf(app, agent.panelId).fill('What is on screen here?')
  await composerOf(app, agent.panelId).press('Enter')
  await expect.poll(async () => (await prompts(app)).length, { timeout: 10_000 }).toBe(1)
  const thumbnail = app.page.locator(`[data-panel-host="${agent.panelId}"] [data-sent-images] [data-frame-thumbnail]`)
  await expect(thumbnail).toHaveCount(1)
  await expect(thumbnail.locator('[data-frame-time]')).toHaveText('0:02')
  await thumbnail.click()
  await expect.poll(() => app.page.evaluate(file => window.__cateE2E!.panelForFile(file), saved)).not.toBeNull()
})

test('T-E-025 a reopened chat still shows the frame it sent, and the thumbnail still opens the PNG', async () => {
  test.setTimeout(180_000)
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const f = { app: app.electronApp, page: app.page, workspace: app.workspace, userData: app.userData }
  await installFauxResponder(f, "() => fauxAssistantMessage('That is the blue frame.')")
  const video = await openMedia(app, 'colors.mp4')
  await captureAt(app, video)
  const saved = path.join(app.workspace, 'rec', 'colors 0-00-02.png')
  await expect.poll(() => fs.access(saved).then(() => true, () => false)).toBe(true)

  const panelId = await app.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 900, y: 700 })
  const surface = await focusPanel(f, panelId, { x: 360, y: 150 })
  const composer = surface.locator('textarea').first()
  await expect(composer).toBeVisible({ timeout: 20_000 })
  await composer.click()
  await pasteFromClipboard(app.electronApp, app.page)
  await composer.fill('What is on screen here?')
  await composer.press('Enter')
  await expect(surface.locator('[data-pi-transcript]')).toContainText('That is the blue frame.', { timeout: 45_000 })
  const chatId = (await app.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId))!

  await expect(surface.locator('[data-sent-images] [data-frame-thumbnail]')).toHaveCount(1)

  await test.step('the image reached the agent: Pi kept it in its session, not "[Image omitted …]"', async () => {
    let sessionFile = ''
    await expect.poll(async () => {
      const saved = JSON.parse(await fs.readFile(path.join(app.workspace, '.cooperate/chats.json'), 'utf8')) as { chats: Array<{ id: string; sessionFile?: string }> }
      return (sessionFile = saved.chats.find(chat => chat.id === chatId)?.sessionFile ?? '')
    }).not.toBe('')
    // The chat list names files inside the workspace relative to its folder.
    const session = await fs.readFile(path.resolve(app.workspace, sessionFile), 'utf8')
    expect(session).toContain('"type":"image"')
    expect(session).not.toContain('Image omitted')
  })

  // Reload the thread from Pi's session file, as reopening the chat later does.
  await app.page.evaluate(id => window.__cateE2E!.cateAgentReopenChat(id), chatId)
  await expect(surface.locator('[data-pi-transcript]')).toContainText('What is on screen here?')
  const thumbnail = surface.locator('[data-sent-images] [data-frame-thumbnail]')
  await expect(thumbnail).toHaveCount(1)
  await thumbnail.click()
  await expect.poll(() => app.page.evaluate(file => window.__cateE2E!.panelForFile(file), saved)).not.toBeNull()
})
