// Voice turns — conversations, context, steering, questions, status and repeated-write protection — Phase 11.2 (REQ-020, REQ-023, REQ-024, REQ-025, REQ-026, REQ-029)
// Test Plan: voice-interface §4.3
// Voice Interface Stage 11.2-A — one conversation, turn by turn (Test Plan §4.3).
import { test, expect } from '@playwright/test'
import { focusPanel } from './fixtures/context-app'
import { readMapFiles } from './fixtures/map'
import { focusPanel as focusAgentPanel, overviewOf } from './fixtures/faux-pi'
import type { BoardFixture } from './fixtures/board'
import {
  agentInput, makeMapThroughUi, card, composer, focusSnapshot, launchVoiceMode, messagesOf, selectNothing, sendRecording, sounds, speak, startRecording, strip, turnLog, view,
  VOICE_RESPONDER, voiceChats, watched, type VoiceModeFixture,
} from './fixtures/voice-mode'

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
const say = (words: string) => { f.fake.script.transcript = words }
const userMessages = () => view(f.page).locator('[data-testid="user-message-text"]')
const toolRows = (chatId: string) => messagesOf(f.page, chatId).then(messages => messages.filter(message => message.type === 'tool'))
const actorOf = async (chatId: string) => `cate-agent:${await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())}:cate-direct:${chatId}`
const statusOf = async (chatId: string) => (await overviewOf(f as unknown as BoardFixture, await actorOf(chatId)))?.status
async function launch(options: Parameters<typeof launchVoiceMode>[0] = {}) {
  f = await launchVoiceMode({ responder: VOICE_RESPONDER, ...options })
}
async function selectNode(title = 'Beta feedback triage') {
  // A seeded map another actor owns; the voice agent is not let in.
  const map = await f.showMap(NODES, 'Q4 Launch Plan')
  await face(title).click()
  await focusPanel(f.page, map.panelId)
  await expect(face(title)).toHaveAttribute('aria-selected', 'true')
  return map
}
/** The map as a user makes it — New map…, typed nodes, a click —
 *  with no participation arranged for the voice agent. */
async function mapThroughUi() {
  const map = await makeMapThroughUi(f, 'Q4 Launch Plan', 'Q4 Launch', 'Beta feedback triage')
  const beta = (await readMapFiles(map.folder)).nodes.find(node => node.frontmatter.title === 'Beta feedback triage')!.frontmatter.id as string
  return { ...map, beta }
}
/** The turn log once it holds `count` rows: a row is written after its turn settles. */
async function logged(count: number) {
  await expect.poll(() => turnLog(f).then(rows => rows.length), { timeout: 10_000 }).toBe(count)
  return turnLog(f)
}
async function finished(count: number) {
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveCount(count, { timeout: 45_000 })
}

test('T-E-017 ⌘⌃S twice while the first faux turn is slow: two voice chats, both running at once', async () => {
  test.setTimeout(180_000)
  await launch({ tokensPerSecond: 20 })
  say('SLOW first checklist')
  await speak(f, 's')
  await expect.poll(() => voiceChats(f.page).then(chats => chats.length), { timeout: 20_000 }).toBe(1)
  const first = (await voiceChats(f.page))[0].id
  await expect.poll(() => statusOf(first), { timeout: 30_000 }).toBe('working')
  say('SLOW second checklist')
  await speak(f, 's')
  await expect.poll(() => voiceChats(f.page).then(chats => chats.length), { timeout: 20_000 }).toBe(2)
  const second = (await voiceChats(f.page))[1].id
  expect(second).not.toBe(first)
  // ⌘⌃S never steers or interrupts: the first is still working when the second starts.
  await expect.poll(async () => [await statusOf(first), await statusOf(second)], { timeout: 30_000 }).toEqual(['working', 'working'])
  expect((await agentInput(f.app)).map(input => [input.kind, input.panelId])).toEqual([['prompt', `cate-direct:${first}`], ['prompt', `cate-direct:${second}`]])
  expect(await watched(f.page)).toBe(second)
  for (const chat of await voiceChats(f.page)) expect(chat).toMatchObject({ voice: { createdVia: 'key', thinkingLevel: 'off', model: { provider: 'faux', id: 'faux-1' } }, model: { provider: 'faux', model: 'faux-1' } })
  expect((await voiceChats(f.page)).every(chat => !chat.hostPanelId)).toBe(true)
})

test('T-E-018 with a canvas Pi panel focused, a ⌘⌃S turn goes to a new sidebar chat; the canvas panel is not prompted (INV-09)', async () => {
  test.setTimeout(180_000)
  await launch()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const panelId = await f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 500, y: 80 })
  const surface = await focusAgentPanel(f as unknown as BoardFixture, panelId)
  await surface.locator('textarea').first().fill('A typed request in the canvas panel')
  await surface.locator('textarea').first().press('Enter')
  let panelChat: string | null = null
  await expect.poll(async () => (panelChat = await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)), { timeout: 20_000 }).toBeTruthy()
  await expect.poll(() => agentInput(f.app).then(inputs => inputs.length), { timeout: 30_000 }).toBe(1)
  await expect.poll(() => messagesOf(f.page, panelChat!).then(messages => messages.some(message => message.type === 'assistant' && message.text === 'Done.')), { timeout: 30_000 }).toBe(true)
  const panelMessages = (await messagesOf(f.page, panelChat!)).length
  // The canvas Pi panel has focus, its composer the caret.
  await surface.locator('textarea').first().click()
  await focusAgentPanel(f as unknown as BoardFixture, panelId)
  say('Summarize the release notes.')
  await speak(f, 's')
  await expect.poll(() => voiceChats(f.page).then(chats => chats.length), { timeout: 20_000 }).toBe(1)
  const voice = (await voiceChats(f.page))[0]
  await finished(1)
  // The turn went to a sidebar chat of its own.
  expect(voice.id).not.toBe(panelChat)
  expect(voice.hostPanelId).toBeUndefined()
  const inputs = await agentInput(f.app)
  expect(inputs.map(input => input.panelId)).toEqual([`cate-direct:${panelChat}`, `cate-direct:${voice.id}`])
  expect(inputs[1].text).toContain('Summarize the release notes.')
  // The canvas panel: still one prompt, and its thread unchanged.
  expect(inputs.filter(input => input.panelId === `cate-direct:${panelChat}`)).toHaveLength(1)
  expect((await messagesOf(f.page, panelChat!))).toHaveLength(panelMessages)
  await expect(surface.locator('textarea').first()).toHaveValue('')
  // The canvas panel's chat is a typed chat, and the canvas keeps Idle (REQ-027 c3).
  await expect(surface.locator('[data-status-chip]')).toHaveText('Idle')
  expect((await voiceChats(f.page)).map(chat => chat.id)).toEqual([voice.id])
})

test('T-E-020 a map node selected, ⌘⌃S with add-bugs.wav: the message shows the node pill, and the agent received the capture', async () => {
  test.setTimeout(180_000)
  await launch()
  const map = await selectNode()
  say('Add a bugs child under this node.')
  await startRecording(f, 's')
  // The card shows what was selected, as a pill; ⌘⌃S has no chip to click.
  const pill = card(f.page).locator('[data-testid="context-pill"]')
  await expect(pill).toHaveText('nodeBeta feedback triage')
  await expect(card(f.page).locator('[data-voice-include]')).toHaveCount(0)
  await sendRecording(f, 's')
  const message = userMessages()
  await expect(message).toHaveCount(1, { timeout: 15_000 })
  await expect(message.locator('[data-testid="context-pill"]')).toHaveText('nodeBeta feedback triage')
  await expect(message.locator('[data-testid="context-pill"]')).toHaveAttribute('data-ref', 'node:nod_000002')
  await expect(message).toHaveText(/Add a bugs child under this node\.$/)
  // ⌘⌃S carries its capture without the continue marker.
  await expect(view(f.page).locator('[data-voice-context-marker]')).toHaveCount(0)
  await finished(1)
  const [prompt] = await agentInput(f.app)
  expect(prompt.kind).toBe('prompt')
  expect(prompt.text.startsWith('@context[node:nod_000002 "Beta feedback triage"] Add a bugs child under this node.')).toBe(true)
  expect(prompt.text).toContain('<cate-context ref="node:nod_000002"')
  const envelope = JSON.parse(prompt.text.split('\n').find(line => line.startsWith('{"capturedAt"'))!)
  expect(envelope.path.map((level: { kind: string }) => level.kind)).toEqual(['workspace', 'map', 'node', 'node'])
  expect(envelope.path.at(-1)).toMatchObject({ kind: 'node', id: 'nod_000002', label: 'Beta feedback triage', detail: { body: 'Sort what beta users reported.' } })
  expect(envelope.rendering.panel).toEqual({ id: map.panelId, type: 'map' })
  // The agent acted on what was selected.
  const nodes = (await readMapFiles(map.folder)).nodes.map(node => node.frontmatter)
  expect(nodes.filter(node => node.title === 'Bugs').map(node => node.parent)).toEqual(['nod_000002'])
  const [row] = await logged(1)
  expect(row).toMatchObject({ mode: 'new', contextSent: true, transcript: 'Add a bugs child under this node.', outcome: 'finished', service: 'deepgram' })
  expect(row.context?.path.at(-1)).toMatchObject({ kind: 'node', id: 'nod_000002' })
})

test('T-E-021 a selected card is included by default on continue; excluding it keeps it out of the prompt, and toggling preserves focus and selection', async () => {
  test.setTimeout(240_000)
  await launch()
  const board = await f.create('Launch board')
  const item = await f.add(board.id, 'Draft release notes')
  // A conversation to continue.
  say('Summarize the release notes.')
  await speak(f, 's')
  await finished(1)
  const chat = (await voiceChats(f.page))[0].id
  const { panelId } = await f.showPanel()
  const select = async () => {
    await focusPanel(f.page, panelId)
    await f.boardPanel().locator(`[data-card-id="${item.id}"]`).click()
    await focusPanel(f.page, panelId)
  }
  // Explicitly excluded: capture is still logged, but not sent.
  await select()
  say('Move it to done.')
  await startRecording(f, 'x')
  const chip = card(f.page).locator('[data-voice-include]')
  await expect(card(f.page).locator('[data-voice-mode-label]')).toHaveText('Continuing')
  await expect(chip).toHaveText('✓cardDraft release notes')
  await expect(chip).toHaveAttribute('data-included', 'true')
  const excludedFocus = await focusSnapshot(f.page)
  await chip.click()
  await expect(chip).toHaveText('+cardDraft release notes')
  await expect(chip).toHaveAttribute('data-included', 'false')
  expect(await focusSnapshot(f.page)).toEqual(excludedFocus)
  await expect(card(f.page).locator('[data-testid="context-pill"]')).toHaveCount(0)
  await sendRecording(f, 'x')
  await expect(userMessages()).toHaveCount(2, { timeout: 15_000 })
  await finished(2)
  let inputs = await agentInput(f.app)
  expect(inputs.at(-1)).toEqual({ kind: 'prompt', panelId: `cate-direct:${chat}`, text: 'Move it to done.' })
  await expect(userMessages().nth(1).locator('[data-testid="context-pill"]')).toHaveCount(0)
  await expect(view(f.page).locator('[data-voice-context-marker]')).toHaveCount(0)
  let rows = await logged(2)
  expect(rows.at(-1)).toMatchObject({ mode: 'continue', contextSent: false, transcript: 'Move it to done.', chatId: chat })
  expect(rows.at(-1)!.context?.path.at(-1)).toMatchObject({ kind: 'card', id: item.id, label: 'Draft release notes' })

  // Included by default on the next turn; toggling preserves focus and selection.
  await select()
  say('Move this one to done.')
  await startRecording(f, 'x')
  const before = await focusSnapshot(f.page)
  await chip.hover()
  await expect(chip).toHaveAttribute('data-included', 'true')
  await expect(chip).toHaveText('✓cardDraft release notes')
  expect(await focusSnapshot(f.page)).toEqual(before)
  expect(await f.page.evaluate(() => document.activeElement?.closest('[data-voice-view]') !== null)).toBe(false)
  // Exclude and include again without changing the captured target.
  await chip.click()
  await expect(chip).toHaveAttribute('data-included', 'false')
  await chip.click()
  await expect(chip).toHaveAttribute('data-included', 'true')
  expect(await focusSnapshot(f.page)).toEqual(before)
  await sendRecording(f, 'x')
  await expect(userMessages()).toHaveCount(3, { timeout: 15_000 })
  await expect(userMessages().nth(2).locator('[data-testid="context-pill"]')).toHaveText('cardDraft release notes')
  await expect(view(f.page).locator('[data-voice-context-marker]')).toHaveCount(1, { timeout: 15_000 })
  await expect(view(f.page).locator('[data-voice-context-marker]')).toHaveText('+ context')
  await finished(3)
  inputs = await agentInput(f.app)
  expect(inputs.at(-1)!.text.startsWith(`@context[card:${item.id} "Draft release notes"] Move this one to done.`)).toBe(true)
  expect(inputs.at(-1)!.text).toContain(`<cate-context ref="card:${item.id}"`)
  rows = await logged(3)
  expect(rows.at(-1)).toMatchObject({ mode: 'continue', contextSent: true, transcript: 'Move this one to done.' })
  // The marker is on the message that carried the capture, and stays after the turn.
  const marked = await f.page.evaluate(() => [...document.querySelectorAll('[data-voice-view] [data-testid="user-message-text"]')].map(message => !!message.parentElement?.querySelector('[data-voice-context-marker]')))
  expect(marked).toEqual([false, false, true])
})

test('T-E-022 send immediately off: after ⌘⌃S again the transcript waits in the composer; Enter sends it; no timing is shown in the thread', async () => {
  test.setTimeout(180_000)
  await launch()
  await selectNode()
  await f.page.evaluate(() => window.__cateE2E!.setVoiceSettings({ voiceSendImmediately: false }))
  say('Add a bugs child under this node.')
  await speak(f, 's')
  await expect(composer(f.page)).toHaveValue('@context[node:nod_000002 "Beta feedback triage"] Add a bugs child under this node.', { timeout: 15_000 })
  // Unsent: nothing in the thread, nothing prompted, and the pill waits with the words.
  await expect(userMessages()).toHaveCount(0)
  await expect(view(f.page).locator('[data-voice-transcribing]')).toHaveCount(0)
  expect(await agentInput(f.app)).toEqual([])
  const chip = f.page.locator('[data-voice-composer] [data-testid="context-chip"]')
  await expect(chip).toHaveAttribute('data-attached', 'true')
  await expect(chip).toContainText('Beta feedback triage')
  expect(await turnLog(f)).toEqual([])
  // The user fixes a word and sends.
  await composer(f.page).click()
  await composer(f.page).fill('@context[node:nod_000002 "Beta feedback triage"] Add a Bugs child under this node.')
  await composer(f.page).press('Enter')
  await expect(userMessages()).toHaveCount(1, { timeout: 15_000 })
  await expect(userMessages().first()).toHaveText(/Add a Bugs child under this node\.$/)
  await expect(userMessages().first().locator('[data-testid="context-pill"]')).toHaveText('nodeBeta feedback triage')
  await finished(1)
  const [prompt] = await agentInput(f.app)
  expect(prompt.text).toContain('<cate-context ref="node:nod_000002"')
  await expect(composer(f.page)).toHaveValue('')
  // No timing in the thread but the Finished row's own duration.
  const thread = await view(f.page).locator('[data-voice-conversation]').innerText()
  expect(thread).not.toMatch(/\d\s?ms\b|first (word|action)|send.to|latency|transcribed in/i)
  const durations = thread.match(/\d+\.\d s/g) ?? []
  expect(durations).toHaveLength(1)
  await expect(view(f.page).locator('[data-voice-finished-duration]')).toHaveText(durations[0]!)
  // It is in the log instead.
  const [row] = await logged(1)
  expect(row).toMatchObject({ mode: 'new', outcome: 'finished', contextSent: true, transcript: 'Add a Bugs child under this node.' })
  expect(row.timings.turnMs).toBeGreaterThan(0)
  expect(row.timings.sendToFirstActionMs).toBeGreaterThanOrEqual(0)
})

test('T-E-023 ⌘⌃X while the faux turn is working: the agent receives a steer, shown as the Pi chat shows a steer', async () => {
  test.setTimeout(180_000)
  await launch({ tokensPerSecond: 15 })
  await selectNothing(f.page)
  say('SLOW launch checklist')
  await speak(f, 's')
  const chat = await expect.poll(() => voiceChats(f.page).then(chats => chats[0]?.id), { timeout: 20_000 }).toBeTruthy().then(async () => (await voiceChats(f.page))[0].id)
  await expect.poll(() => statusOf(chat), { timeout: 30_000 }).toBe('working')
  await expect(view(f.page).locator('[data-status-chip]')).toHaveText('Working', { timeout: 15_000 })
  say('Actually, start with the pricing page.')
  await speak(f, 'x')
  await expect.poll(() => agentInput(f.app).then(inputs => inputs.map(input => input.kind)), { timeout: 20_000 }).toEqual(['prompt', 'steer'])
  const steer = (await agentInput(f.app))[1]
  expect(steer).toEqual({ kind: 'steer', panelId: `cate-direct:${chat}`, text: 'Actually, start with the pricing page.' })
  await expect(userMessages()).toHaveCount(2)
  // a68a6ccb replaced the "(steer) " text prefix with a delivery badge beside the message.
  await expect(userMessages().nth(1)).toHaveText('Actually, start with the pricing page.')
  const badge = view(f.page).locator('[data-steering-delivery]')
  await expect(badge).toHaveCount(1)
  await expect(badge).toHaveAttribute('data-steering-delivery', /^(sending|queued|delivered)$/)
  await expect(badge).toHaveText(/^(Sending|Queued|Delivered)$/)
  // No second conversation, and the turn was not stopped.
  expect(await voiceChats(f.page)).toHaveLength(1)
  expect(await statusOf(chat)).toBe('working')
})

test('T-E-024 the faux agent asks a free-text question; a ⌘⌃X answer submits it; the Needs You pill clears', async () => {
  test.setTimeout(180_000)
  await launch()
  await selectNothing(f.page)
  say('ASK about the launch regions')
  await speak(f, 's')
  const pill = view(f.page).locator('[data-panel-needs-input]')
  await expect(pill).toBeVisible({ timeout: 45_000 })
  const chat = (await voiceChats(f.page))[0].id
  await expect.poll(() => statusOf(chat)).toBe('needs-input')
  await expect.poll(async () => (await sounds(f.page)).includes('needs-you'), { timeout: 10_000 }).toBe(true)
  const prompts = (await agentInput(f.app)).length
  say('Start with Europe.')
  await speak(f, 'x')
  await expect(pill).toHaveCount(0, { timeout: 30_000 })
  await expect(view(f.page).getByText('Thanks, starting there.')).toBeVisible({ timeout: 30_000 })
  // Answered, not prompted or steered: the dialog took the words.
  expect((await agentInput(f.app))).toHaveLength(prompts)
  const ask = (await messagesOf(f.page, chat)).find(message => message.type === 'tool' && message.name === 'ask_user') as { result?: string } | undefined
  expect(ask?.result ?? '').toContain('Start with Europe.')
  await expect.poll(() => statusOf(chat), { timeout: 30_000 }).toBe('idle')
  expect(await voiceChats(f.page)).toHaveLength(1)
  await expect(strip(f.page)).toHaveCount(0)
})

test('T-E-025 a faux turn with two map_apply calls shows two tool rows, a short reply, the Finished row, the header chip Finished, and the finished chime', async () => {
  test.setTimeout(180_000)
  await launch()
  // A map the user made through the UI; the edits land in this one turn, with no join.
  const map = await mapThroughUi()
  const before = (await sounds(f.page)).length
  say('Split this into bugs and feature requests and add a child for each.')
  await speak(f, 's')
  await finished(1)
  const chat = (await voiceChats(f.page))[0].id
  const tools = (await toolRows(chat)).filter(row => row.type === 'tool' && row.name === 'map_apply')
  expect(tools.map(row => row.type === 'tool' && row.status)).toEqual(['success', 'success'])
  // Rendered by the Pi chat's own ToolCard: one row for each call, between the message and the reply.
  const rendered = await view(f.page).locator('[data-voice-conversation]').innerText()
  // Each map_apply call is one row naming the card it added and its parent;
  // the tool's name is not printed.
  const mapRows = view(f.page).locator('[data-voice-conversation] [data-activity-family="map"]')
  await expect(mapRows).toHaveText([/^Added card\s*“Bugs”\s*under\s*Beta feedback triage$/, /^Added card\s*“Feature requests”\s*under\s*Beta feedback triage$/])
  expect(rendered.indexOf('Added card')).toBeGreaterThan(rendered.indexOf('add a child for each.'))
  expect(rendered.lastIndexOf('Added card')).toBeLessThan(rendered.indexOf('Added two children'))
  await expect(view(f.page).getByText('Added two children under Beta feedback triage: Bugs and Feature requests.')).toBeVisible()
  // Finished: the row with its duration, the sky-blue chip, the chime.
  await expect(view(f.page).locator('[data-voice-finished]')).toHaveText(/^Finished\d+\.\d s$/)
  await expect(view(f.page).locator('[data-voice-header] [data-header-goal]')).toHaveText('Split Beta feedback triage into bugs and feature requests')
  const chip = view(f.page).locator('[data-voice-header] [data-status-chip]')
  await expect(chip).toHaveText('Finished')
  const colours = await chip.locator('[data-status-display="finished"]').first().evaluate((element) => {
    const probe = document.createElement('span'); probe.style.color = 'var(--status-finished)'; document.body.append(probe)
    const token = getComputedStyle(probe).color; probe.remove()
    return { chip: getComputedStyle(element).color, token }
  })
  expect(colours.chip).toBe(colours.token)
  // The focus bar marks the watched conversation's header.
  await expect(view(f.page).locator('[data-voice-header]')).toHaveCSS('box-shadow', /inset/)
  expect((await sounds(f.page)).slice(before)).toEqual(['start', 'stop', 'finished'])
  // The derived status is untouched.
  expect(await statusOf(chat)).toBe('idle')
  const nodes = (await readMapFiles(map.folder)).nodes.map(node => node.frontmatter)
  expect(nodes.filter(node => node.parent === map.beta).map(node => node.title).sort()).toEqual(['Bugs', 'Feature requests'])
  // No participation was asked for or granted: the agent acted with the human's access.
  expect(await f.page.evaluate(() => window.electronAPI.interruptState().then(state => state.pending.filter(record => record.reason === 'join-request').length))).toBe(0)
  expect((await readMapFiles(map.folder)).map.participants).not.toContain(await actorOf(chat))
  const [row] = await logged(1)
  expect(row.toolCalls?.map(call => [call.name, call.outcome])).toEqual([['set_goal', 'ok'], ['map_apply', 'ok'], ['map_apply', 'ok']])
  expect(row.timings.sendToFirstActionMs).toBeGreaterThanOrEqual(0)
  expect(row.timings.turnMs).toBeGreaterThan(row.timings.sendToFirstActionMs!)
  // The goal is kept as the conversation's title.
  await expect.poll(() => voiceChats(f.page).then(chats => chats[0].title)).toBe('Split Beta feedback triage into bugs and feature requests')
})

test('T-E-026 said twice: the thread shows the Skipped line in the tool call\'s place; said a third time: the tool runs', async () => {
  test.setTimeout(240_000)
  await launch()
  // A map made through the UI, no participation arranged.
  const map = await mapThroughUi()
  const bugs = async () => (await readMapFiles(map.folder)).nodes.filter(node => node.frontmatter.title === 'Bugs').length
  say('Add a bugs child under this node.')
  await speak(f, 's')
  await finished(1)
  expect(await bugs()).toBe(1)
  const chat = (await voiceChats(f.page))[0].id
  await expect(view(f.page).locator('[data-voice-skipped]')).toHaveCount(0)

  // Said again: the same call, skipped, and shown as skipped.
  await face('Beta feedback triage').click()
  say('Add a bugs child under Beta feedback triage.')
  await speak(f, 'x')
  await finished(2)
  const skipped = view(f.page).locator('[data-voice-skipped]')
  await expect(skipped).toHaveCount(1)
  await expect(skipped).toHaveText('Skippedmap_apply— same as the previous call')
  await expect(skipped.locator('.voice-skipped-tool')).toHaveCSS('text-decoration-line', 'line-through')
  expect(await bugs()).toBe(1)
  await expect(view(f.page).getByText("That's the same as the last change, so I skipped it. Ask again if you want a second one.")).toBeVisible()
  // In the call's place: after the second message, before the reply; and the blocked call's error row is not shown.
  const order = await f.page.evaluate(() => [...document.querySelectorAll('[data-voice-view] [data-testid="user-message-text"], [data-voice-view] [data-voice-skipped], [data-voice-view] [data-voice-finished]')]
    .map(element => element.hasAttribute('data-voice-skipped') ? 'skipped' : element.hasAttribute('data-voice-finished') ? 'finished' : 'user'))
  expect(order).toEqual(['user', 'finished', 'user', 'skipped', 'finished'])
  const thread = await view(f.page).locator('[data-voice-conversation]').innerText()
  expect(thread).not.toContain('identical to your previous call')
  const blocked = (await toolRows(chat)).filter(row => row.type === 'tool' && row.name === 'map_apply')
  expect(blocked).toHaveLength(2)
  // Neutral: not red, not a failure. The conversation finished.
  const colour = await skipped.evaluate(element => [...element.querySelectorAll('*'), element].map(node => getComputedStyle(node).color))
  const failed = await f.page.evaluate(() => { const probe = document.createElement('span'); probe.style.color = 'var(--status-failed)'; document.body.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value })
  expect(colour).not.toContain(failed)
  await expect(view(f.page).locator('[data-status-chip]')).toHaveText('Finished')
  await expect(strip(f.page)).toHaveCount(0)
  let rows = await logged(2)
  expect(rows.at(-1)!.toolCalls?.filter(call => call.name === 'map_apply').map(call => call.outcome)).toEqual(['skipped'])

  // Asked again: it runs.
  say('Add a bugs child under Beta feedback triage.')
  await speak(f, 'x')
  await finished(3)
  expect(await bugs()).toBe(2)
  await expect(skipped).toHaveCount(1)
  rows = await logged(3)
  expect(rows.at(-1)!.toolCalls?.filter(call => call.name === 'map_apply').map(call => call.outcome)).toEqual(['ok'])
  // The record is kept on the conversation, for a restart.
  expect((await voiceChats(f.page))[0].voice?.lastGuardedCall).toMatchObject({ toolName: 'map_apply' })
})
