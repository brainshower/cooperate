// Voice Interface Stage 11.2-A — the Voice view (Test Plan §4.3.1, §4.3.2, §4.3.5).
import { test, expect } from '@playwright/test'
import { focusPanel } from './fixtures/context-app'
import { voiceChord } from './fixtures/voice-app'
import { card, composer, focusSnapshot, launchVoiceMode, micLive, sendRecording, sounds, startRecording, strip, view, voiceChats, watched, type VoiceModeFixture } from './fixtures/voice-mode'

let f: VoiceModeFixture
// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('voice-failure.png') })
      .then(() => info.attach('voice-failure', { path: info.outputPath('voice-failure.png'), contentType: 'image/png' })).catch(() => undefined)
  }
  await f?.close()
})

const NODES = [
  { id: 'nod_000001', title: 'Q4 Launch' },
  { id: 'nod_000002', title: 'Beta feedback triage', parent: 'nod_000001', body: 'Sort what beta users reported.' },
  { id: 'nod_000003', title: 'Partner webinar', parent: 'nod_000001' },
]
const face = (title: string) => f.mapPanel().locator('[data-node-face]').filter({ has: f.page.locator('[data-node-title]', { hasText: new RegExp(`^${title}$`) }) })

test('T-E-015 with the sidebar fully hidden, ⌃⌘V unhides it on Voice; the focused element and the map selection are unchanged', { annotation: { type: 'requirement', description: 'REQ-001: The new voice key shall reveal Voice without changing focus or the map selection.' } }, async () => {
  test.setTimeout(180_000)
  f = await launchVoiceMode()
  const map = await f.showMap(NODES, 'Q4 Launch Plan')
  // Voice lives in the right sidebar only: the left rail is gone (9ea708b0) and the sidebar layout
  // is fixed to { left: [], right: ['cateAgent'] } (normalizeSidebarLayout), so there is no left case.
  // Its view stays hidden while the flag is set, until the voice key opens it.
  await f.page.evaluate(() => { window.__cateE2E!.setSidebarHidden('right', true) })
  // Fully hidden: rail and content at width 0.
  await expect(view(f.page)).not.toBeInViewport()
  const hidden = await f.page.evaluate(() => window.__cateE2E!.sidebarState())
  expect(hidden.rightHidden).toBe(true)
  await face('Beta feedback triage').click()
  await focusPanel(f.page, map.panelId)
  await expect(face('Beta feedback triage')).toHaveAttribute('aria-selected', 'true')
  const before = await focusSnapshot(f.page)
  expect(before.active).not.toBe('none')

  await startRecording(f, 's')
  // The sidebar that holds the view is unhidden, on Voice.
  const state = await f.page.evaluate(() => window.__cateE2E!.sidebarState())
  expect([state.rightHidden, state.activeRight]).toEqual([false, 'cateAgent'])
  await expect(view(f.page)).toBeInViewport()
  await expect(view(f.page).locator('.voice-row-title')).toHaveText('Voice')
  // Nothing took focus, and the selection stayed put (INV-05).
  expect(await focusSnapshot(f.page)).toEqual(before)
  await expect(face('Beta feedback triage')).toHaveAttribute('aria-selected', 'true')
  expect(await f.page.evaluate(() => document.activeElement?.closest('[data-voice-view]') !== null)).toBe(false)
  // The capture was read before the sidebar appeared: it names the node, not the sidebar.
  const recording = (await f.page.evaluate(() => window.__cateE2E!.voiceMode())).recording!
  expect(recording.capture!.source).toBe('voice')
  expect(recording.capture!.envelope.path.at(-1)).toMatchObject({ kind: 'node', id: 'nod_000002', label: 'Beta feedback triage' })
  expect(recording.capture!.envelope.rendering.panel).toEqual({ id: map.panelId, type: 'map' })
  // The Voice button takes the recording's mode colour (REQ-018 c4). It is the
  // canvas toolbar's now, not the rail's (Toolbar and Sidebar REQ-003).
  const icon = f.page.locator('[data-toolbar-voice]').first()
  await expect(icon).toHaveAttribute('data-voice-mode', 'new')
  await expect(icon).toHaveAttribute('aria-label', 'Voice')

  await f.page.keyboard.press('Escape')
  await expect(card(f.page)).toHaveCount(0)
  await expect.poll(() => micLive(f.page)).toBe(false)
  await expect(icon).not.toHaveAttribute('data-voice-mode', /.+/)
  expect(await focusSnapshot(f.page)).toEqual(before)
  // Let the Cancelled strip go before the next recording.
  await expect(strip(f.page)).toHaveCount(0, { timeout: 8000 })

  // Voice closed by its toolbar button: ⌘⌃X brings Voice forward the same way.
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await f.page.locator('[data-toolbar-layout="horizontal"] [data-toolbar-voice]').click()
  await expect(view(f.page)).toHaveCount(0)
  expect((await f.page.evaluate(() => window.__cateE2E!.sidebarState())).activeRight).toBeNull()
  await face('Partner webinar').click()
  await focusPanel(f.page, map.panelId)
  const beforeContinue = await focusSnapshot(f.page)
  await startRecording(f, 'x')
  expect((await f.page.evaluate(() => window.__cateE2E!.sidebarState())).activeRight).toBe('cateAgent')
  expect(await focusSnapshot(f.page)).toEqual(beforeContinue)
  await f.page.keyboard.press('Escape')
  await expect(card(f.page)).toHaveCount(0)
})

test('T-E-016 ⌃⌘V with no Deepgram key: no recording, the failed tone, and the sidebar opens on the not-set-up state', { annotation: { type: 'requirement', description: 'REQ-001: The voice key shall explain missing setup without starting a recording.' } }, async () => {
  f = await launchVoiceMode()
  await f.page.evaluate(() => window.electronAPI.voiceKeyClear({ service: 'deepgram' }))
  await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('right', true))
  const before = (await sounds(f.page)).length
  const requests = f.fake.requests.length
  await f.page.keyboard.press(voiceChord('s'))
  const state = view(f.page).locator('[data-voice-setup]')
  await expect(state).toBeVisible({ timeout: 15_000 })
  await expect(state).toHaveAttribute('data-voice-setup', 'no-key')
  await expect(state).toHaveText('Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models.Set up in Connections')
  await expect.poll(async () => (await sounds(f.page)).slice(before)).toEqual(['failed'])
  // No recording: no card, no microphone, no start tone, nothing sent to the service.
  await expect(card(f.page)).toHaveCount(0)
  expect(await micLive(f.page)).toBe(false)
  expect(await f.page.evaluate(() => window.__cateE2E!.voiceState().kind)).toBe('idle')
  expect(f.fake.requests.length).toBe(requests)
  expect(await voiceChats(f.page)).toEqual([])
  // Neither interim surface of 11.1 shows for a voice-mode key.
  await expect(f.page.getByTestId('dictation-pill')).toHaveCount(0)
  await expect(f.page.getByTestId('dictation-popup')).toHaveCount(0)
  // No composer and no header in a setup state.
  await expect(view(f.page).locator('textarea')).toHaveCount(0)
  // The one action opens Global Settings → Connections on the Voice group.
  await state.getByRole('button', { name: 'Set up in Connections', exact: true }).click()
  const dialog = f.page.locator('[data-settings-dialog]')
  await expect(dialog).toHaveAttribute('data-settings-screen', 'global')
  await expect(dialog.locator('[data-section-id]')).toHaveAttribute('data-section-id', 'connections')
  await expect(dialog.locator('[data-anchor="voice"]'))
    .toHaveAttribute('data-settings-highlight', '', { timeout: 2000 })
  // ⌘⌃X is refused the same way.
  await f.page.evaluate(() => window.__cateE2E!.closeSettings())
  const again = (await sounds(f.page)).length
  await f.page.keyboard.press(voiceChord('x'))
  await expect.poll(async () => (await sounds(f.page)).slice(again)).toEqual(['failed'])
  await expect(card(f.page)).toHaveCount(0)
})

test('T-E-019 the card replaces the composer, becomes the user message in place on send, and the composer returns on cancel; the continue key then records into the same conversation', { annotation: { type: 'requirement', description: 'REQ-001: The continue key shall record into the conversation that received the first turn.' } }, async () => {
  test.setTimeout(180_000)
  f = await launchVoiceMode({ script: { transcript: 'Add a bugs child under this node.', firstWordDelay: 50 } })
  await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
  await expect(composer(f.page)).toBeVisible({ timeout: 15_000 })
  await expect(composer(f.page)).toHaveAttribute('placeholder', 'Message…')
  // The composer's own box, inside its slot's margins.
  const slot = await f.page.locator('[data-voice-composer] > *').first().boundingBox()

  // Cancel: the composer returns.
  await startRecording(f, 's')
  await expect(f.page.locator('[data-voice-composer]')).toHaveCount(0)
  await expect(card(f.page)).toHaveAttribute('data-voice-mode', 'new')
  await expect(card(f.page).locator('[data-voice-mode-label]')).toHaveText('New conversation')
  await expect(card(f.page).locator('[data-recording-dot]')).toBeVisible()
  await expect(card(f.page).locator('[data-voice-level-bar]')).toHaveCount(15)
  await expect(card(f.page).locator('[data-voice-send] kbd')).toHaveText(process.platform === 'darwin' ? '⌃⌘V' : 'Ctrl+Alt+V')
  await expect(card(f.page).locator('[data-voice-cancel] kbd')).toHaveText('Esc')
  // It sits where the composer sat: at the bottom of the view.
  const box = (await card(f.page).boundingBox())!
  expect(Math.abs(box.y + box.height - (slot!.y + slot!.height))).toBeLessThanOrEqual(2)
  expect(Math.abs(box.x - slot!.x)).toBeLessThanOrEqual(2)
  expect(Math.abs(box.width - slot!.width)).toBeLessThanOrEqual(2)
  // Never any words while recording.
  await f.page.waitForTimeout(400)
  expect(await card(f.page).innerText()).not.toMatch(/bugs|child|interim|node\./i)
  await card(f.page).locator('[data-voice-cancel]').click()
  await expect(card(f.page)).toHaveCount(0)
  await expect(composer(f.page)).toBeVisible()
  expect(await micLive(f.page)).toBe(false)
  await expect(strip(f.page)).toHaveAttribute('data-voice-strip', 'cancelled')
  expect(await voiceChats(f.page)).toEqual([])

  // Send: the card becomes the message in the same place.
  await startRecording(f, 's')
  await card(f.page).locator('[data-voice-send]').click()
  await expect(card(f.page)).toHaveCount(0)
  const message = view(f.page).locator('[data-testid="user-message-text"]')
  await expect(message).toHaveCount(1)
  await expect(message).toHaveText(/Add a bugs child under this node\.$/, { timeout: 15_000 })
  await expect(view(f.page).locator('[data-voice-transcribing]')).toHaveCount(0)
  await expect(composer(f.page)).toBeVisible()
  await expect.poll(() => voiceChats(f.page).then(chats => chats.length)).toBe(1)
  expect(await watched(f.page)).toBe((await voiceChats(f.page))[0].id)
  await expect(view(f.page).locator('[data-voice-finished]')).toBeVisible({ timeout: 30_000 })

  // The continue key: the card is in the view again, for the same conversation.
  // (History, which a recording used to close, left the Voice view: Voice Chats in Nav REQ-011.)
  await expect(view(f.page).locator('[data-voice-history-button]')).toHaveCount(0)
  await startRecording(f, 'x')
  await expect(card(f.page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
  await sendRecording(f, 'x')
  await expect(message).toHaveCount(2, { timeout: 15_000 })

  // INV-03: whatever hides the card mid-recording ends the recording —
  // the sidebar hidden, another rail view. The mic is released
  // and the Cancelled strip offers Restore.
  const hides: [string, () => Promise<unknown>][] = [
    ['sidebar hidden', () => f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('right', true))],
    ['another rail view', () => f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('git' as 'cateAgent'))],
  ]
  for (const [what, hide] of hides) {
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    await startRecording(f, 'x')
    await hide()
    await expect.poll(() => micLive(f.page), { message: what }).toBe(false)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.voiceState().kind), { message: what }).toBe('idle')
    await f.page.evaluate(() => window.__cateE2E!.showRightSidebarView('cateAgent'))
    await expect(card(f.page)).toHaveCount(0)
    await expect(strip(f.page), what).toHaveAttribute('data-voice-strip', 'cancelled')
  }
  expect(await voiceChats(f.page).then(chats => chats.length)).toBe(1)
})

test('T-E-016 with no voice conversations, the sidebar names the key that starts one, in light and dark', { annotation: { type: 'requirement', description: 'REQ-001: The empty Voice sidebar shall display the new conversation key in both themes.' } }, async () => {
  f = await launchVoiceMode()
  await f.page.evaluate(() => window.__cateE2E!.openSidebarView('cateAgent'))
  const hint = view(f.page).locator('[data-voice-start-hint]')
  // The default key for a new voice conversation (⌃⌘V on macOS).
  await expect(hint).toHaveText(/^Press .+ to start a voice conversation$/)
  await expect(hint.locator('kbd')).toHaveText(process.platform === 'darwin' ? '⌃⌘V' : 'Ctrl+Alt+V')
  for (const theme of ['dark-warm', 'one-light']) {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    await expect(hint).toBeVisible()
    await view(f.page).screenshot({ path: test.info().outputPath(`voice-start-hint-${theme}.png`) })
  }
  // A recording takes the empty area; the hint returns when it is cancelled.
  await startRecording(f, 's')
  await expect(hint).toHaveCount(0)
  await f.page.keyboard.press('Escape')
  await expect(hint).toBeVisible({ timeout: 10_000 })
})
