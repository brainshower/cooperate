// Video support — the moment context (⌃⌘C, ⌃⌘E) — Phase: none, a smaller feature (REQ-029)
// Test Plan: video-support §4.7
// Each test launches its own app on a workspace holding colors.mp4 (6 s) and, where it matters,
// colors.vtt (one cue per second; cue 4, line 16, starts at 0:03). The media panel is focused the
// way a person focuses it, by clicking the picture or the control bar, then the real chords are
// pressed; assertions read the capture record through window.__cateE2E.lastContextCapture().
// The voice test (T-E-023) runs on the voice fixture: a faux agent and a fake speech endpoint.
import { test, expect } from '@playwright/test'
import type { Page } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'
import { copyChord, pressChord, readoutChord } from './fixtures/context'
import { bringNodeIntoView } from './fixtures/electron-app'
import { agentInput, card, launchVoiceMode, sendRecording, speak, startRecording, view, VOICE_RESPONDER, type VoiceModeFixture } from './fixtures/voice-mode'
import { MEDIA_FIXTURES } from './fixtures/media-app'
import { cleanupMediaApps, launchMediaApp, openMedia, panelHost, player, seekPlayer, showWholePanel } from './fixtures/media-app'

let f: VoiceModeFixture | undefined

test.afterEach(async () => {
  await f?.close()
  f = undefined
  await cleanupMediaApps()
})

interface MomentLevel { kind: string; label: string; detail: Record<string, unknown> & { transcript: Record<string, unknown> | null } }

async function lastCapture(page: Page): Promise<{ path: Array<{ kind: string; id: string | null; label: string }> } & { focus: MomentLevel }> {
  return page.evaluate(() => {
    const record = window.__cateE2E!.lastContextCapture() as { envelope: { path: Array<{ kind: string; id: string | null; label: string; detail?: unknown }> } } | null
    if (!record) throw new Error('no capture')
    const path = record.envelope.path
    return { path: path.map(({ kind, id, label }) => ({ kind, id, label })), focus: path[path.length - 1] as never }
  })
}

test('T-E-021 paused at 3.2 s and focused on the picture, ⌃⌘C captures the moment with the transcript line; ⌃⌘E shows it', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const panelId = await openMedia(app, 'colors.mp4')
  await showWholePanel(app.page, panelId)
  await seekPlayer(app.page, panelId, 3.2)
  // Click the picture's upper half: the control bar sits at the bottom.
  const box = (await player(app.page, panelId).boundingBox())!
  await app.page.mouse.click(box.x + box.width / 2, box.y + box.height / 4)
  await expect.poll(async () => (await player(app.page, panelId).evaluate((el: HTMLMediaElement) => el.paused))).toBe(true)

  await pressChord(app.page, copyChord())
  await expect.poll(() => app.page.evaluate(() => window.__cateE2E!.lastContextCapture() !== null)).toBe(true)
  const capture = await lastCapture(app.page)
  expect(capture.path.slice(-2)).toEqual([
    { kind: 'file', id: `${app.workspace}/rec/colors.mp4`, label: 'colors.mp4' },
    { kind: 'moment', id: null, label: '0:03' },
  ])
  expect(capture.focus.detail).toEqual(expect.objectContaining({
    media: 'video', timeLabel: '0:03', playing: false, text: 'Dana: Yellow means the export button broke',
    transcript: expect.objectContaining({ path: 'rec/colors.vtt', format: 'vtt', line: 16, cueIndex: 3, cueStart: 3, chosen: false }),
  }))
  expect(capture.focus.detail.time as number).toBeCloseTo(3.2, 1)
  expect(JSON.stringify(capture)).not.toMatch(/image|data:image/)

  await pressChord(app.page, readoutChord())
  const readout = app.page.locator('[data-testid="context-summary-rows"]')
  await expect(readout).toContainText('0:03 · colors.vtt, line 16 · “Dana: Yellow means the export button broke”')
})

test('T-E-022 focused through the control bar while playing, ⌃⌘C is not swallowed and says it is playing', async () => {
  const app = await launchMediaApp(['colors.mp4', 'colors.vtt'])
  const panelId = await openMedia(app, 'colors.mp4')
  await showWholePanel(app.page, panelId)
  await player(app.page, panelId).evaluate((el: HTMLMediaElement) => { el.currentTime = 1; return el.play() })
  // The control bar's timeline, about 20 px above the picture's bottom edge: the click lands inside
  // the <video> element's own controls, which take keyboard focus.
  const box = (await player(app.page, panelId).boundingBox())!
  await app.page.mouse.click(box.x + box.width * 0.4, box.y + box.height - 20)
  // The chord is pressed until it lands: focus leaves the control a moment after the click.
  await expect.poll(async () => { await pressChord(app.page, copyChord()); return (await lastCapture(app.page).catch(() => null))?.focus.kind }).toBe('moment')
  expect((await lastCapture(app.page)).focus.detail.playing).toBe(true)
})

test('T-E-028 with only refused files beside the video the moment says its transcript is unusable', async () => {
  const app = await launchMediaApp([['colors.mp4', 'nomatch/colors.mp4'], 'nomatch/notes.md'])
  const panelId = await openMedia(app, 'nomatch/colors.mp4')
  await showWholePanel(app.page, panelId)
  await player(app.page, panelId).click()
  await pressChord(app.page, copyChord())
  await expect.poll(async () => (await lastCapture(app.page).catch(() => null))?.focus.kind).toBe('moment')
  const { detail } = (await lastCapture(app.page)).focus
  expect([detail.transcript, detail.transcriptStatus, detail.text]).toEqual([null, 'unusable', undefined])
})

test('T-E-029 an audio file\'s moment is captured as audio', async () => {
  // The AUDIO chip itself is checked in T-I-028; the capture carries the media it reads.
  const app = await launchMediaApp(['tone.m4a'])
  const panelId = await openMedia(app, 'tone.m4a')
  await showWholePanel(app.page, panelId)
  // Chromium's audio player is all control bar: this click lands on one of its controls.
  await panelHost(app.page, panelId).locator('audio').click()
  await expect.poll(async () => { await pressChord(app.page, copyChord()); return (await lastCapture(app.page).catch(() => null))?.focus.kind }).toBe('moment')
  const capture = await lastCapture(app.page)
  expect(capture.focus.detail.media).toBe('audio')
  expect(capture.path.at(-2)).toEqual({ kind: 'file', id: `${app.workspace}/rec/tone.m4a`, label: 'tone.m4a' })
})

test('T-E-023 a ⌃⌘X voice message with the video focused offers the moment and sends it as "+ context"', async () => {
  test.setTimeout(240_000)
  f = await launchVoiceMode({ responder: VOICE_RESPONDER })
  await fs.mkdir(path.join(f.workspace, 'rec'))
  for (const name of ['colors.mp4', 'colors.vtt']) await fs.copyFile(path.join(MEDIA_FIXTURES, name), path.join(f.workspace, 'rec', name))

  // A conversation to continue.
  f.fake.script.transcript = 'Summarize the call.'
  await speak(f, 's')
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(1, { timeout: 45_000 })

  const panelId = await f.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 200, y: 160 }), path.join(f.workspace, 'rec', 'colors.mp4'))
  const video = f.page.locator(`[data-panel-host="${panelId}"] video`)
  await expect.poll(() => video.evaluate((el: HTMLMediaElement) => el.readyState)).toBeGreaterThan(0)
  await video.evaluate((el: HTMLMediaElement) => { el.currentTime = 3.2 })
  const node = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await bringNodeIntoView(f.page, node, { x: 420, y: 120 })
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  const box = (await video.boundingBox())!
  await f.page.mouse.click(box.x + box.width / 2, box.y + box.height / 4)

  f.fake.script.transcript = 'What went wrong here?'
  await startRecording(f, 'x')
  // The video was just clicked, so the moment is offered already included.
  const chip = card(f.page).locator('[data-voice-include]')
  await expect(chip).toHaveText('✓videocolors.mp4 at 0:03')
  await expect(chip).toHaveAttribute('data-included', 'true')
  await sendRecording(f, 'x')
  await expect(view(f.page).locator('[data-voice-context-marker]')).toHaveText('+ context', { timeout: 15_000 })
  const voiceApp = f.app
  await expect.poll(async () => (await agentInput(voiceApp)).at(-1)?.text ?? '', { timeout: 30_000 }).toContain('What went wrong here?')
  const sent = (await agentInput(voiceApp)).at(-1)!.text
  expect(sent.startsWith('@context[moment "colors.mp4 at 0:03"] What went wrong here?')).toBe(true)
  expect(sent).toContain('rec/colors.vtt')
  expect(sent).toContain('Yellow means the export button broke')
})
