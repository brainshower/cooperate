// Voice mode e2e fixture (Voice Interface Test Plan §2.3): the built app with a
// fake microphone fed a committed WAV, the fake speech service, and faux Pi as
// the voice agent. Nothing here reaches a real service.
import { expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Chat } from '../../src/shared/types'
import type { CodingMessage } from '../../src/agent/renderer/codingStore'
import type { VoiceTurnRow } from '../../src/shared/voice'
import { installFauxResponder } from './faux-pi'
import { chooseNativeMenu } from './board-test'
import type { BoardFixture } from './board'
import type { SpeechScript } from './voiceFakes'
import { launchVoiceFixture, voiceChord } from './voice-app'

export type VoiceModeFixture = Awaited<ReturnType<typeof launchVoiceFixture>>

/** The faux model as Settings → Voice would list it: a connected model that
 *  accepts `off`. A live session's own list is left to the real handler. */
export async function offerFauxVoiceModel(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get('coding:listModels')!
    ipcMain.removeHandler('coding:listModels')
    ipcMain.handle('coding:listModels', (event, panelId?: string) => panelId ? original(event, panelId)
      : [{ provider: 'faux', id: 'faux-1', label: 'Faux 1', contextWindow: 128000, reasoning: true, thinkingLevels: ['off', 'minimal', 'low', 'medium', 'high'] }])
  })
}

/** Record every prompt and steer main receives, then let it through. */
export async function recordAgentInput(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const root = globalThis as unknown as { __voiceAgentInput?: { kind: string; panelId: string; text: string }[] }
    if (root.__voiceAgentInput) return
    root.__voiceAgentInput = []
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    for (const [channel, kind] of [['coding:prompt', 'prompt'], ['coding:steer', 'steer']] as const) {
      const original = handlers.get(channel)!
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (event, panelId: string, text: string, images?: unknown) => {
        root.__voiceAgentInput!.push({ kind, panelId, text })
        return original(event, panelId, text, images)
      })
    }
  })
}
export function agentInput(app: ElectronApplication): Promise<{ kind: string; panelId: string; text: string }[]> {
  return app.evaluate(() => [...((globalThis as unknown as { __voiceAgentInput?: { kind: string; panelId: string; text: string }[] }).__voiceAgentInput ?? [])])
}

/** Voice set up and ready: a speech key (the fixture's), the microphone
 *  granted, and the faux model connected. */
export async function launchVoiceMode(options: { script?: SpeechScript; wav?: string; responder?: string; tokensPerSecond?: number; model?: boolean } = {}): Promise<VoiceModeFixture> {
  const f = await launchVoiceFixture(options.script ?? { transcript: 'Add a bugs child under this node.' }, { wav: options.wav ?? 'add-bugs.wav' })
  try {
    await installFauxResponder(f as unknown as BoardFixture, options.responder ?? "() => fauxAssistantMessage('Done.')", options.tokensPerSecond ?? 100)
    if (options.model !== false) await offerFauxVoiceModel(f.app)
    await recordAgentInput(f.app)
    return f
  } catch (error) { await f.close(); throw error }
}

export const view = (page: Page) => page.locator('[data-voice-view]')
export const card = (page: Page) => page.locator('[data-voice-card]')
export const strip = (page: Page) => page.locator('[data-voice-strip]')
export const composer = (page: Page) => page.locator('[data-voice-composer] textarea')

export const micLive = (page: Page) => page.evaluate(() => window.__cateE2E!.voiceMicLive())
export const sounds = (page: Page) => page.evaluate(() => window.__cateE2E!.voiceSounds())
export const voiceChats = (page: Page): Promise<Chat[]> => page.evaluate(() => window.__cateE2E!.voiceChats())
export const watched = (page: Page) => page.evaluate(() => window.__cateE2E!.voiceWatchedChatId())
export const messagesOf = (page: Page, chatId: string): Promise<CodingMessage[]> => page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id), chatId)

/** Press a voice key and wait for the recording card and a live microphone
 *  that is sending audio (INV-03). */
export async function startRecording(f: VoiceModeFixture, key: 's' | 'x'): Promise<void> {
  const before = f.fake.messages.filter(Buffer.isBuffer).length
  await f.page.keyboard.press(voiceChord(key))
  await expect(card(f.page)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => micLive(f.page)).toBe(true)
  await expect.poll(() => f.fake.messages.filter(Buffer.isBuffer).length, { timeout: 15_000 }).toBeGreaterThan(before)
}

/** Press the key again: the card goes, and the microphone with it. */
export async function sendRecording(f: VoiceModeFixture, key: 's' | 'x'): Promise<void> {
  await f.page.keyboard.press(voiceChord(key))
  await expect(card(f.page)).toHaveCount(0)
  await expect.poll(() => micLive(f.page)).toBe(false)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.voiceState().kind), { timeout: 15_000 }).toBe('idle')
}

/** Nothing selected and nothing focused: the bare canvas. */
export async function selectNothing(page: Page): Promise<void> {
  await page.evaluate(() => { window.__cateE2E!.clearPanelFocus(); (document.activeElement as HTMLElement | null)?.blur() })
}

export async function speak(f: VoiceModeFixture, key: 's' | 'x'): Promise<void> {
  await startRecording(f, key)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Hold the real fake-mic recording for this utterance duration; the duration is user input, not a readiness delay.
  await f.page.waitForTimeout(300)
  await sendRecording(f, key)
}

export async function turnLog(f: { workspace: string }): Promise<VoiceTurnRow[]> {
  const text = await readFile(path.join(f.workspace, '.cooperate/voice/turns.jsonl'), 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as VoiceTurnRow)
}

/** The selection and the focused element, as the user left them. */
export function focusSnapshot(page: Page): Promise<{ active: string; selection: string; nodes: string[] }> {
  return page.evaluate(() => {
    const element = document.activeElement
    const describeElement = (target: Element | null): string => !target ? 'none' : `${target.tagName.toLowerCase()}${target.id ? `#${target.id}` : ''}[${[...target.attributes].filter(attribute => attribute.name.startsWith('data-') || attribute.name === 'role' || attribute.name === 'aria-label').map(attribute => `${attribute.name}=${attribute.value}`).join(',')}]`
    return {
      active: describeElement(element),
      selection: window.getSelection()?.toString() ?? '',
      nodes: [...document.querySelectorAll('[data-node-face][aria-selected="true"], [data-card-id][aria-selected="true"], [data-card-id][data-selected="true"]')]
        .map(node => node.getAttribute('data-node-id') ?? node.getAttribute('data-card-id') ?? node.textContent ?? ''),
    }
  })
}

/** A map made the way the user makes one: the canvas Map
 *  menu's New map…, a name, a spot, then its first node and a child typed in
 *  the Map panel. Nothing is seeded and no agent is let in: a voice agent acts
 *  with the human's own access (REQ-020 c10). Returns the map's folder and the
 *  panel, with the child selected. */
export async function makeMapThroughUi(f: { app: ElectronApplication; page: Page; workspace: string }, name: string, root: string, child: string): Promise<{ folder: string; panelId: string }> {
  await chooseNativeMenu(f as unknown as BoardFixture, 'New map…')
  await f.page.getByRole('button', { name: 'Map', exact: true }).first().click()
  const form = f.page.getByRole('form', { name: 'New map', exact: true })
  await form.getByRole('textbox', { name: 'New map name' }).fill(name)
  await form.getByRole('button', { name: 'Create map', exact: true }).click()
  await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
  await f.page.keyboard.press('1')
  const panel = f.page.getByRole('region', { name: 'Map', exact: true })
  await expect(panel).toBeVisible({ timeout: 15_000 })
  await panel.getByRole('button', { name: 'Add the first node' }).click()
  await panel.getByRole('textbox', { name: 'New node title' }).fill(root)
  await panel.getByRole('textbox', { name: 'New node title' }).press('Enter')
  const face = (title: string) => panel.locator('[data-node-face]').filter({ has: f.page.locator('[data-node-title]', { hasText: new RegExp(`^${title}$`) }) })
  await expect(face(root)).toBeVisible()
  await panel.getByRole('button', { name: `Add a child to ${root}`, exact: true }).click()
  await panel.getByRole('textbox', { name: 'New node title' }).fill(child)
  await panel.getByRole('textbox', { name: 'New node title' }).press('Enter')
  await expect(face(child)).toBeVisible()
  await face(child).click()
  await expect(face(child)).toHaveAttribute('aria-selected', 'true')
  const panelId = await panel.evaluate(element => element.closest('[data-node-id]')?.getAttribute('data-node-id') ?? '')
    .then(nodeId => f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId ?? '', nodeId))
  const maps = path.join(f.workspace, '.cooperate', 'maps')
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const folder = (await readdir(maps)).find(entry => entry.startsWith(`${slug}-`))
  if (!folder) throw new Error(`No folder for map ${name}`)
  return { folder: path.join(maps, folder), panelId }
}

/** Give every voice agent a capability as its session starts — what a person
 *  does by granting it — so a first turn that spawns is not refused. */
export async function grantVoiceAgents(app: ElectronApplication, capability: 'spawn' | 'terminate' | 'observe' | 'task'): Promise<void> {
  await app.evaluate(({ ipcMain }, capability) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const create = handlers.get('coding:create')!
    const grant = handlers.get('e2e:actorCapabilityGrant')!
    ipcMain.removeHandler('coding:create')
    ipcMain.handle('coding:create', async (event, options: { panelId: string; workspaceId: string; voice?: unknown }) => {
      const result = await create(event, options) as { ok: boolean }
      if (result?.ok && options.voice) await grant(event, `cate-agent:${options.workspaceId}:${options.panelId}`, capability)
      return result
    })
  }, capability)
}

/** One scripted voice agent for every flow; it answers by what was said last. */
export const VOICE_RESPONDER = `(context) => {
  const textOf = (message) => typeof message?.content === 'string' ? message.content : (message?.content ?? []).map(part => part.text ?? '').join('')
  const users = context.messages.filter(message => message.role === 'user')
  const last = users.at(-1)
  const said = textOf(last)
  const after = context.messages.slice(context.messages.lastIndexOf(last) + 1)
  const results = after.filter(message => message.role === 'toolResult')
  const everything = JSON.stringify(context.messages.filter(message => message.role !== 'system'))
  const map = everything.match(/map_[a-z0-9]+/i)?.[0]
  const node = everything.match(/nod_[0-9a-f]+/)?.[0] ?? null
  const hasGoal = everything.includes('"name":"set_goal"')
  const goal = (text) => hasGoal ? [] : [fauxToolCall('set_goal', { goal: text }, { id: 'goal-' + users.length })]
  // Fails the first time it is asked, so that Retry has something to recover.
  if (/FAIL/.test(said)) {
    const asked = users.filter(message => /FAIL/.test(textOf(message))).length
    return asked > 1 ? fauxAssistantMessage('Recovered on the second try.') : fauxAssistantMessage('', { stopReason: 'error', errorMessage: '500 Internal Server Error {"trace":"upstream-7731"}' })
  }
  if (/SLOW/.test(said)) {
    if (results.length === 0 && !hasGoal) return fauxAssistantMessage(goal('Work through the launch checklist'))
    return fauxAssistantMessage('Working through the checklist carefully. '.repeat(90))
  }
  if (/ASK/.test(said)) {
    if (results.length === 0) return fauxAssistantMessage([...goal('Pick the first launch region'), fauxToolCall('ask_user', { questions: [{ question: 'Which region should I check first?' }] }, { id: 'ask-' + users.length })])
    if (results.length === 1 && !hasGoal) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which region should I check first?' }] }, { id: 'ask-' + users.length })])
    return fauxAssistantMessage('Thanks, starting there.')
  }
  if (/Split this/i.test(said)) {
    if (results.length === 0) return fauxAssistantMessage([...goal('Split Beta feedback triage into bugs and feature requests'),
      fauxToolCall('map_apply', { map, ops: [{ op: 'add', parent: node, title: 'Bugs' }] }, { id: 'apply-bugs' }),
      fauxToolCall('map_apply', { map, ops: [{ op: 'add', parent: node, title: 'Feature requests' }] }, { id: 'apply-features' })])
    return fauxAssistantMessage('Added two children under Beta feedback triage: Bugs and Feature requests.')
  }
  if (/bugs child/i.test(said)) {
    const applied = results.filter(message => JSON.stringify(message).includes('apply-'))
    if (applied.length === 0) return fauxAssistantMessage([...goal('Add a Bugs child under Beta feedback triage'),
      fauxToolCall('map_apply', { ops: [{ title: 'Bugs', op: 'add', parent: node }], map }, { id: 'apply-' + users.length })])
    return fauxAssistantMessage(JSON.stringify(applied.at(-1)).includes('identical to your previous call')
      ? "That's the same as the last change, so I skipped it. Ask again if you want a second one."
      : 'Added Bugs under Beta feedback triage.')
  }
  return fauxAssistantMessage('Done.')
}`

/** A voice agent for several conversations at once (Stage 11.2-B). Words in
 *  capitals steer it; the rest of what was said becomes the goal.
 *    SLOW, SLOWx3 — a long reply (three times as long)
 *    ASK          — an `ask_user` question, after the reply so far
 *    QUESTION     — a question at the end of the turn, with no dialog
 *    FAIL         — the provider fails
 *    SPAWN        — hands the work to a sub-agent (role `voice-worker`) and waits for it
 *  Anything else: "Done." */
export const STACK_RESPONDER = `(context) => {
  const textOf = (message) => typeof message?.content === 'string' ? message.content : (message?.content ?? []).map(part => part.text ?? '').join('')
  const users = context.messages.filter(message => message.role === 'user')
  const last = users.at(-1)
  const said = textOf(last)
  const after = context.messages.slice(context.messages.lastIndexOf(last) + 1)
  const results = after.filter(message => message.role === 'toolResult')
  const hasGoal = JSON.stringify(context.messages.filter(message => message.role !== 'system')).includes('"name":"set_goal"')
  const goal = said.split('\\n')[0].replace(/@context\\[[^\\]]*\\]\\s*/g, '').replace(/\\b(SLOW(x\\d+)?|ASK|QUESTION|FAIL|SPAWN)\\b\\s*/g, '').trim().slice(0, 108)
  if (!hasGoal && results.length === 0 && goal) return fauxAssistantMessage([fauxToolCall('set_goal', { goal }, { id: 'goal-' + users.length })])
  const times = /SLOW/.test(said) ? Number((said.match(/SLOWx(\\d+)/) ?? [])[1] ?? 1) * 40 : 0
  const slow = 'Working through the checklist carefully. '.repeat(times)
  if (/FAIL/.test(said)) return fauxAssistantMessage('', { stopReason: 'error', errorMessage: '500 Internal Server Error {"trace":"upstream-7731"}' })
  if (/SPAWN/.test(said)) {
    if (after.some(message => JSON.stringify(message).includes('"spawn-'))) return fauxAssistantMessage('The board is summarised.')
    return fauxAssistantMessage([fauxText(slow || 'Handing this over.'), fauxToolCall('spawn_agent', { workers: [
      { name: 'Board summariser', role: 'voice-worker', goal: 'Summarise the launch board', task: 'SLOWx60 Summarise the launch board' },
    ] }, { id: 'spawn-' + users.length })])
  }
  if (/ASK/.test(said)) {
    if (after.some(message => JSON.stringify(message).includes('"ask-'))) return fauxAssistantMessage('Thanks, starting there.')
    return fauxAssistantMessage([fauxText(slow || 'One thing first.'), fauxToolCall('ask_user', { questions: [{ question: 'Which region should I check first?' }] }, { id: 'ask-' + users.length })])
  }
  if (/QUESTION/.test(said)) return fauxAssistantMessage(slow + 'Which region should I check first?')
  return fauxAssistantMessage(slow || 'Done.')
}`

/** Stage 11.2-C: a voice agent (and a Pi panel's) for the overview: words in capitals steer it.
 *    SPAWN — hands work to a sub-agent (role `voice-worker`)
 *    TOUCH — reads alpha.md and opens it in an editor: a file and a resource
 *  The first reply of a conversation sets the goal from what was said. */
export const OVERVIEW_RESPONDER = `(context) => {
  const textOf = (message) => typeof message?.content === 'string' ? message.content : (message?.content ?? []).map(part => part.text ?? '').join('')
  const users = context.messages.filter(message => message.role === 'user')
  const last = users.at(-1)
  const said = textOf(last)
  const after = context.messages.slice(context.messages.lastIndexOf(last) + 1)
  const done = (id) => after.some(message => JSON.stringify(message).includes('"' + id))
  const hasGoal = JSON.stringify(context.messages.filter(message => message.role !== 'system')).includes('"name":"set_goal"')
  const goal = said.split('\\n')[0].replace(/@context\\[[^\\]]*\\]\\s*/g, '').replace(/\\b(SPAWN|TOUCH|SLOWx\\d+)\\b\\s*/g, '').trim().slice(0, 108)
  if (!hasGoal && !done('goal-') && goal) return fauxAssistantMessage([fauxToolCall('set_goal', { goal }, { id: 'goal-' + users.length })])
  if (/SLOWx/.test(said)) return fauxAssistantMessage('Working through the checklist carefully. '.repeat(Number(said.match(/SLOWx(\\d+)/)[1]) * 40))
  if (/TOUCH/.test(said)) {
    if (!done('read-')) return fauxAssistantMessage([fauxToolCall('read', { path: 'alpha.md' }, { id: 'read-' + users.length })])
    if (!done('editor-')) return fauxAssistantMessage([fauxToolCall('bash', { command: 'cooperate editor open alpha.md' }, { id: 'editor-' + users.length })])
    if (/SPAWN/.test(said) && !done('spawn-')) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [{ name: 'Board summariser ' + Math.random().toString(36).slice(2, 6), role: 'voice-worker', goal: 'Summarise the launch board', task: 'Summarise the launch board' }] }, { id: 'spawn-' + users.length })])
    return fauxAssistantMessage('Read the notes and opened the editor.')
  }
  if (/SPAWN/.test(said)) {
    if (done('spawn-')) return fauxAssistantMessage('The board is summarised.')
    // Worker names are unique across the workspace: a random suffix each time.
    return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [{ name: 'Board summariser ' + Math.random().toString(36).slice(2, 6), role: 'voice-worker', goal: 'Summarise the launch board', task: 'Summarise the launch board' }] }, { id: 'spawn-' + users.length })])
  }
  return fauxAssistantMessage('Done.')
}`

/** The same set-up on a workspace and user data that outlive the app, for a
 *  quit and relaunch. No terminal actor: only what voice needs. */
export async function launchVoiceAt(folders: { userData: string; workspace: string }, options: { script?: SpeechScript; wav?: string; responder?: string; tokensPerSecond?: number; install?: boolean } = {}) {
  const { startVoiceFake } = await import('./voiceFakes')
  const { launchApp, closeApp } = await import('./electron-app')
  const fake = await startVoiceFake(options.script ?? { transcript: 'Add a bugs child under this node.' })
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: folders.userData,
    chromiumArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve(__dirname, 'voice', options.wav ?? 'add-bugs.wav')}`],
    env: { CATE_E2E_SPEECH_ENDPOINT: fake.endpoint, PI_OFFLINE: '1' },
  })
  const close = async () => { await closeApp(app); await fake.close() }
  try {
    const native = await app.browserWindow(page)
    await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), folders.workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    await app.evaluate(({ ipcMain }) => {
      for (const channel of ['voice:micAccess', 'voice:requestMicAccess']) { ipcMain.removeHandler(channel); ipcMain.handle(channel, () => 'granted') }
    })
    await page.evaluate(async () => {
      await window.electronAPI.voiceKeySet({ id: 'deepgram', key: 'fixture-speech-key', skipCheck:true })
      await window.electronAPI.workspaceConfigChange(window.__cateE2E!.selectedWorkspaceId(),{section:'voice',value:{keepLog:true}})
    })
    const f = { app, page, workspace: folders.workspace, userData: folders.userData, fake, close }
    if (options.install !== false) await installFauxResponder(f as unknown as BoardFixture, options.responder ?? VOICE_RESPONDER, options.tokensPerSecond ?? 100)
    else {
      const { openFauxGate } = await import('./faux-pi')
      await openFauxGate(f as unknown as BoardFixture)
    }
    await offerFauxVoiceModel(app)
    await recordAgentInput(app)
    const { focusWindowOf } = await import('./context-app')
    await focusWindowOf(app, page)
    return f
  } catch (error) { await close(); throw error }
}

/** Voice set up in an app launched by another fixture: a speech key, the
 *  microphone granted, the faux model connected. The Voice view shows its
 *  conversation only once voice can work (REQ-019 c2). */
export async function readyVoice(f: { app: ElectronApplication; page: Page }): Promise<void> {
  await f.app.evaluate(({ ipcMain }) => {
    for (const channel of ['voice:micAccess', 'voice:requestMicAccess']) { ipcMain.removeHandler(channel); ipcMain.handle(channel, () => 'granted') }
  })
  expect(await f.page.evaluate(() => window.electronAPI.voiceKeySet({ id: 'deepgram', key: 'fixture-speech-key', skipCheck:true })),
    'the fake speech key must be saved before using the Voice UI').toEqual({ result: 'saved' })
  await offerFauxVoiceModel(f.app)
}

// ---- Stage 11.2-B: the stack and the deck -------------------------------------

export interface ShownCard { id: string; status: string; place: string; text: string }
const readCards = (page: Page, within: string): Promise<ShownCard[]> => page.locator(`${within} [data-voice-conversation-card]`).evaluateAll(cards => cards.map(card => ({
  id: card.getAttribute('data-voice-conversation-card')!, status: card.getAttribute('data-status')!, place: card.getAttribute('data-place')!,
  text: card.querySelector('[data-voice-card-goal]')?.textContent ?? '',
})))
/** The open stack's cards, top to bottom: the last is nearest the watched conversation. */
export const stackCards = (page: Page) => readCards(page, '[data-voice-stack]')
export const stack = (page: Page) => page.locator('[data-voice-stack]')
export const deck = (page: Page) => page.locator('[data-voice-deck]')
export const conversationCard = (page: Page, chatId: string) => page.locator(`[data-voice-conversation-card="${chatId}"]`)

/** Say `words` with ⌘⌃S, sent: a new conversation, watched. Returns its id. */
export async function newConversationBySpeech(f: VoiceModeFixture, words: string): Promise<string> {
  const before = (await voiceChats(f.page)).map(chat => chat.id)
  const started = await f.page.evaluate(() => Date.now())
  f.fake.script.transcript = words
  await selectNothing(f.page)
  await speak(f, 's')
  let created: string | undefined
  // The newest: chats seeded on disk load with the first recording.
  await expect.poll(async () => (created = (await voiceChats(f.page)).filter(chat => !before.includes(chat.id) && chat.createdAt >= started).sort((a, b) => b.createdAt - a.createdAt)[0]?.id), { timeout: 20_000 }).toBeTruthy()
  await expect.poll(() => watched(f.page)).toBe(created)
  return created!
}
