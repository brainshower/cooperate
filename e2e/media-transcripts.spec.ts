// Video support — choosing and searching transcripts — Phase: none, a smaller feature (REQ-013, REQ-014, REQ-015, REQ-016)
// Test Plan: video-support §4.3.4, §4.3.5
// Each test launches its own app on a workspace holding colors.mp4 (6 s) and transcript fixtures.
// The native file picker is replaced in main so it returns a chosen path without a dialog; the
// `cooperate` CLI runs in a real terminal and reaches the renderer through the reverse API, as the
// agent's media tools do.
import { test, expect } from '@playwright/test'
import { seedTerminal } from './fixtures/electron-app'
import { detachToWindow } from './fixtures/context-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { captionStrip, cleanupMediaApps, launchMediaApp, openCaptionsMenu, openMedia, seekPlayer, showWholePanel, stubTranscriptPicker } from './fixtures/media-app'

test.afterEach(async () => {
  await cleanupMediaApps()
})

test('T-E-006 Choose transcript… uses the picked file, keeps it across reopening, and refuses a file that is not a transcript', async () => {
  const app = await launchMediaApp([['colors.mp4', 'nomatch/colors.mp4'], 'nomatch/notes.md', 'colors.vtt'])
  const panelId = await openMedia(app, 'nomatch/colors.mp4')
  await expect(captionStrip(app.page, panelId)).toHaveCount(0)
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })

  await test.step('pick colors.vtt: captions turn on', async () => {
    await stubTranscriptPicker(app, `${app.workspace}/rec/colors.vtt`)
    await showWholePanel(app.page, panelId)
    const menu = await openCaptionsMenu(app.page, panelId)
    await expect(menu).toContainText('No transcript found')
    await menu.getByRole('menuitem', { name: 'Choose transcript…' }).click()
    await seekPlayer(app.page, panelId, 1.5)
    await expect(captionStrip(app.page, panelId)).toHaveText('Dana: Now it turns green')
    const state = JSON.parse(await runCate(app.page, terminal, 'media', 'state', 'rec/nomatch/colors.mp4', '--json')) as { transcript: unknown }
    expect(state.transcript).toEqual({ path: `${app.workspace}/rec/colors.vtt`, chosen: true, usable: true, sparse: false })
  })

  const reopened = await test.step('the choice survives closing and reopening the panel', async () => {
    await app.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
    const panel = await openMedia(app, 'nomatch/colors.mp4')
    await seekPlayer(app.page, panel, 4.5)
    await expect(captionStrip(app.page, panel)).toHaveText('Sam: Magenta follows')
    return panel
  })

  await test.step('pick notes.md: the reason shows and nothing changes', async () => {
    await showWholePanel(app.page, reopened)
    const menu = await openCaptionsMenu(app.page, reopened)
    await expect(menu.locator('[data-transcript-name]')).toHaveText('colors.vtt')
    await expect(menu.getByRole('menuitem', { name: 'Use automatic match' })).toBeVisible()
    await stubTranscriptPicker(app, `${app.workspace}/rec/nomatch/notes.md`)
    await menu.getByRole('menuitem', { name: 'Choose transcript…' }).click()
    await expect(app.page.getByTestId('transient-notice')).toHaveAttribute('aria-label', "Can't use that transcript. It has no timestamps a transcript would have.")
    await expect(captionStrip(app.page, reopened)).toHaveText('Sam: Magenta follows')
    const state = JSON.parse(await runCate(app.page, terminal, 'media', 'state', 'rec/nomatch/colors.mp4', '--json')) as { transcript: { path: string } }
    expect(state.transcript.path).toBe(`${app.workspace}/rec/colors.vtt`)
  })

  await test.step('in a window of its own the video keeps the choice; clearing it there clears it everywhere', async () => {
    const dock = await detachToWindow(app.electronApp, app.page, reopened)
    await seekPlayer(dock, reopened, 1.5)
    await expect(captionStrip(dock, reopened)).toHaveText('Dana: Now it turns green')
    const menu = await openCaptionsMenu(dock, reopened)
    await menu.getByRole('menuitem', { name: 'Use automatic match' }).click()
    await expect(captionStrip(dock, reopened)).toHaveCount(0)
    // Back in the main window, which saves the workspace, the video has no transcript either.
    await dock.close()
    const again = await openMedia(app, 'nomatch/colors.mp4')
    await seekPlayer(app.page, again, 1.5)
    await showWholePanel(app.page, again)
    const menuHere = await openCaptionsMenu(app.page, again)
    await expect(menuHere).toContainText('No transcript found')
  })
})

test('T-E-007 `cooperate media transcript --query` returns the window that says it, with its time, speakers and line', async () => {
  // colors.vtt is 6 s long, so it is one ~30 s window: the hit starts at its first cue, 0:00, and
  // its snippet holds the matching words from cue 4 (0:03).
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const terminal = await readyTerminal(app.page, seedTerminal, { x: 900, y: 200 })
  const output = await runCate(app.page, terminal, 'media', 'transcript', 'rec/colors.mp4', '--query', 'export')
  const [first] = output.trim().split('\n')
  expect(first).toMatch(/^\[0:00\] Sam, Dana · .*export button.* \(line 4\)$/)
  const json = JSON.parse(await runCate(app.page, terminal, 'media', 'transcript', 'rec/colors.mp4', '--query', 'exports', '--json')) as { hits: Array<{ start: number; firstCueIndex: number; snippet: string }> }
  // Stemming: "exports" finds "export".
  expect(json.hits).toHaveLength(1)
  expect(json.hits[0]).toEqual(expect.objectContaining({ start: 0, firstCueIndex: 0 }))
  expect(json.hits[0].snippet).toContain('export button')
  const none = JSON.parse(await runCate(app.page, terminal, 'media', 'transcript', 'rec/colors.mp4', '--query', 'zebra', '--json')) as { hits: unknown[] }
  expect(none.hits).toEqual([])
})
