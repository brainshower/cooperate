// Artifacts — sending changes back: the pending strip, Send, the unsent-changes question, hidden release briefs — Phase 18, stage 2-artifacts, 2b (REQ-024, REQ-028 – REQ-030)
// Test Plan: artifacts §4.7, §4.5.7
// The pending strip, Send, what the agent receives, the unsent-changes question
// on close, reload and quit, and release briefs staying out of the chat.
// The agent is real Pi on the faux provider. Artifacts come from its real
// artifact_* calls; a Send wakes it with the real brief, and it answers as the
// skill tells an agent to: artifact_changes, write the data block, artifact_show.
// One tick in T-E-033 and the first in T-E-035 are real presses through the pointer;
// the other ticks are script clicks inside the frame, to arrange (the runtime
// reports the data as it does for a pointer click). One app per test, closed in
// afterEach so a failure keeps its evidence.
import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import type { ArtifactSummary } from '../src/shared/artifacts'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { windowTab } from './fixtures/window-tabs'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { inFrame, pressInViewer, script, viewer, viewerPanels, type ScriptedCall } from './fixtures/artifact'

const TASKS = ['Book venue', 'Send invites', 'Order catering', 'Print badges', 'Confirm speakers', 'Test projector', 'Brief volunteers', 'Publish agenda']
const BLOCK = { tasks: TASKS.map(title => ({ title, done: false })) }

/** The checklist artifact for a data block. The scripted agent holds the same
 *  function (CHECKLIST below), so what it writes back is this file again. */
function checklist(data: unknown): string {
  return [
    "import { useArtifactData } from 'artifact'",
    `export const data = ${JSON.stringify(data)}`,
    'export default function Checklist() {',
    '  const [list, setList] = useArtifactData()',
    '  const toggle = index => setList({ ...list, tasks: list.tasks.map((task, at) => at === index ? { ...task, done: !task.done } : task) })',
    "  return <ul id=\"tasks\">{list.tasks.map((task, index) => <li key={index}><label><input type=\"checkbox\" id={'task-' + index} checked={task.done} onChange={() => toggle(index)} /> {task.title}</label></li>)}</ul>",
    '}',
    '',
  ].join('\n')
}

/** The scripted agent. A prompt with `SCRIPT:[…]` makes those tool calls and
 *  says "done". A release brief for an artifact makes it read what was sent
 *  (artifact_changes), find the file (artifact_list), write the changes into
 *  the data block, show the new version and say what changed; a note that
 *  says "slowly" makes it pause before writing. A board or map brief gets a
 *  plain reply, and so does anything else. */
const RESPONDER = String.raw`(context) => {
  const messages = context.messages
  let last = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { last = i; break }
  const textOf = content => typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('')
  const text = textOf(messages[last]?.content)
  const results = messages.slice(last + 1).filter(message => message.role === 'toolResult')
  const done = results.length
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args, { id: 'call-' + last + '-' + done })])
  const scripted = text.match(/SCRIPT:(\[[\s\S]*\])/)
  if (scripted) {
    const calls = JSON.parse(scripted[1])
    return done < calls.length ? call(calls[done].name, calls[done].args) : fauxAssistantMessage('done')
  }
  const brief = text.match(/^<cate-release-brief kind="(artifact|board|map)" id="([^"]+)"\/>/)
  if (!brief) return fauxAssistantMessage('I will fix it.')
  if (brief[1] !== 'artifact') return fauxAssistantMessage('I read the ' + brief[1] + ' changes.')
  const id = brief[2]
  if (done === 0) return call('artifact_changes', { artifact: id })
  const sent = JSON.parse(textOf(results[0].content)).changes
  if (!sent) return fauxAssistantMessage('Nothing was sent.')
  const data = JSON.parse(JSON.stringify(sent.baseline))
  for (const operation of sent.delta) {
    const keys = operation.path.split('/').slice(1)
    let at = data
    for (const key of keys.slice(0, -1)) at = at[key]
    at[keys[keys.length - 1]] = operation.value
  }
  const named = sent.delta.map(operation => data.tasks[Number(operation.path.split('/')[2])].title + ' is now ' + (operation.value ? 'done' : 'open')).join('; ')
  const steps = [
    () => call('artifact_list', {}),
    ...(/slowly/.test(sent.note ?? '') ? [() => call('bash', { command: 'sleep 5' })] : []),
    () => {
      const file = JSON.parse(textOf(results[1].content)).artifacts.find(item => item.id === id).file
      const source = [
        "import { useArtifactData } from 'artifact'",
        'export const data = ' + JSON.stringify(data),
        'export default function Checklist() {',
        '  const [list, setList] = useArtifactData()',
        '  const toggle = index => setList({ ...list, tasks: list.tasks.map((task, at) => at === index ? { ...task, done: !task.done } : task) })',
        "  return <ul id=\"tasks\">{list.tasks.map((task, index) => <li key={index}><label><input type=\"checkbox\" id={'task-' + index} checked={task.done} onChange={() => toggle(index)} /> {task.title}</label></li>)}</ul>",
        '}',
        '',
      ].join('\n')
      return call('write', { path: file, content: source })
    },
    () => call('artifact_show', { artifact: id }),
  ]
  if (done - 1 < steps.length) return steps[done - 1]()
  return fauxAssistantMessage('Changes applied' + (sent.note ? ' (' + sent.note + ')' : '') + ': ' + named + '.')
}`

type Running = Pick<BoardFixture, 'app' | 'page' | 'workspace' | 'userData'>
interface ChangesFile { sentAt: string; note: string | null; baseline: unknown; delta: Array<{ op: string; path: string; value?: unknown }>; delivery?: string }
interface ThreadMessage { type: string; text?: string; streaming?: boolean }

// --- Helpers over a running app ----------------------------------------------------

async function artifacts(page: Page): Promise<ArtifactSummary[]> {
  return page.evaluate(() => window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId()))
}
async function artifactNamed(page: Page, label: string): Promise<ArtifactSummary> {
  let found: ArtifactSummary | undefined
  await expect.poll(async () => (found = (await artifacts(page)).find(item => item.label === label)) !== undefined, { timeout: 30_000 }).toBe(true)
  return found!
}
const close = (page: Page, ...ids: Array<string | undefined | null>) =>
  page.evaluate(panels => { for (const id of panels) if (id && window.__cateE2E!.panelExists(id)) window.__cateE2E!.closePanel(id) }, ids)
const messagesOf = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id) as ThreadMessage[], chatId)
/** The agent's finished replies in a chat, in order. */
async function replies(page: Page, chatId: string): Promise<string[]> {
  return (await messagesOf(page, chatId)).filter(message => message.type === 'assistant' && !!message.text && !message.streaming).map(message => message.text!)
}
const repliesWith = async (page: Page, chatId: string, start: string) => (await replies(page, chatId)).filter(text => text.startsWith(start))
const waitForReplies = (page: Page, chatId: string, start: string, count: number) =>
  expect.poll(async () => (await repliesWith(page, chatId, start)).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(count)
/** The panels showing a chat. */
const showing = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.panelIdsOfType('cateAgent').filter(panel => window.__cateE2E!.activeCateAgentChatId(panel) === id), chatId)

async function send(surface: ReturnType<Page['locator']>, prompt: string) {
  const composer = surface.locator('textarea').first()
  await composer.fill(prompt)
  await composer.press('Enter')
}
async function newViewer(page: Page, before: string[]): Promise<string> {
  await expect.poll(() => viewerPanels(page), { timeout: 30_000 }).toHaveLength(before.length + 1)
  return (await viewerPanels(page)).find(id => !before.includes(id))!
}
const makeChecklist = (label: string, folder: string): ScriptedCall[] => [
  { name: 'artifact_create', args: { label, folder } },
  { name: 'write', args: { path: `.cooperate/artifacts/${folder}/artifact.jsx`, content: checklist(BLOCK) } },
  { name: 'artifact_open', args: { artifact: folder } },
]
/** A chat whose agent makes a checklist artifact and opens it. */
async function chatWithChecklist(f: BoardFixture, label: string, folder: string, say = '') {
  const before = await viewerPanels(f.page)
  const chat = await startPiPanel(f, { x: 60, y: 520 }, `${say}${script(makeChecklist(label, folder))}`)
  const viewerId = await newViewer(f.page, before)
  await waitForReplies(f.page, chat.chatId, 'done', 1)
  const artifact = await artifactNamed(f.page, label)
  // An empty frame also has no checked boxes. Wait for the actual checklist
  // before treating an empty checked-list as the fixture's initial state.
  await expect.poll(() => inFrame<number>(f.app, f.page, viewerId,
    "document.querySelectorAll('#tasks input').length").catch(() => null), { timeout: 15_000 }).toBe(TASKS.length)
  await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([])
  return { ...chat, viewerId, artifact, folder: path.join(f.workspace, artifact.folder) }
}

/** The indexes of the ticked tasks, as the viewer's frame shows them. */
const ticked = (r: Running, viewerId: string) => inFrame<number[]>(r.app, r.page, viewerId,
  `[...document.querySelectorAll('#tasks input')].flatMap((box, index) => box.checked ? [index] : [])`)
/** Tick or untick a task: a script click on its checkbox inside the frame (arrange only: a user's tick is pressInViewer). */
const toggle = (r: Running, viewerId: string, index: number) => inFrame(r.app, r.page, viewerId, `document.getElementById('task-${index}').click()`)
const strip = (page: Page, viewerId: string) => viewer(page, viewerId).locator('[data-pending-strip="outgoing"]')
const unsentDialog = (page: Page) => page.locator('[data-artifact-unsent-dialog]')
const readChanges = (folder: string): ChangesFile | null => { try { return JSON.parse(readFileSync(path.join(folder, 'changes.json'), 'utf8')) as ChangesFile } catch { return null } }
/** Changes the agent has received: written, and no longer marked as on their way. */
const sentChanges = (folder: string) => { const file = readChanges(folder); return file && !file.delivery ? file : null }
const notice = (page: Page) => page.locator('[data-testid="transient-notice"][data-state="error"]')

/** Press ⌘⇧⏎ (Ctrl+Shift+Enter elsewhere) inside the viewer's frame, where the user has just been clicking. */
async function pressSendKeyInFrame(r: Running, viewerId: string) {
  const id = await r.page.evaluate(panel => (document.querySelector(`[data-artifact-viewer="${panel}"] webview`) as unknown as { getWebContentsId(): number }).getWebContentsId(), viewerId)
  await r.app.evaluate(({ webContents }, { id, modifier }) => {
    const frame = webContents.fromId(id)!
    // eslint-disable-next-line playwright/prefer-locator -- `frame` is the guest's webContents in main, not a Page
    frame.focus()
    for (const type of ['keyDown', 'keyUp'] as const) frame.sendInputEvent({ type, keyCode: 'Enter', modifiers: [modifier, 'shift'] })
  }, { id, modifier: process.platform === 'darwin' ? 'meta' as const : 'control' as const })
}

/** Open a viewer's ⋯ menu as the user does (the node focused, then ⋯ on its tab clicked) and pick `id`. */
async function viewerMenu(f: BoardFixture, viewerId: string, id: string) {
  await focusPanel(f, viewerId)
  const shown = (await menusShown(f.app)).length
  await pickNextMenuItem(f.app, id)
  await f.page.locator(`[data-panel-more="${viewerId}"]`).click()
  await expect.poll(async () => (await menusShown(f.app)).length).toBe(shown + 1)
}
/** The close button on a viewer's own window on the canvas. */
async function closeButton(f: BoardFixture, viewerId: string) {
  await focusPanel(f, viewerId)
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), viewerId)
  return f.page.getByTestId(`canvas-node-${nodeId}`).getByTestId('window-close')
}
/** Every saved session (a .jsonl) under the workspace and the profile, as text. */
function savedSessions(r: Running): string[] {
  const found: string[] = []
  const walk = (folder: string, depth: number) => {
    if (depth > 8) return
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.name.endsWith('.jsonl') && statSync(full).size < 20_000_000) found.push(readFileSync(full, 'utf8'))
    }
  }
  for (const folder of [r.workspace, r.userData]) walk(folder, 0)
  return found
}
/** What the chat shows (its thread, as text). */
const threadText = (page: Page, chatPanel: string) => page.locator(`[data-panel-host="${chatPanel}"]`).innerText()
async function expectNoBrief(page: Page, chatPanel: string) {
  const text = await threadText(page, chatPanel)
  for (const part of ['review-released', 'cate-release-brief', 'artifact_changes({']) expect(text, `the chat shows “${part}”`).not.toContain(part)
}
/** Drop the chat's loaded messages and read them again from its saved session. */
const reloadFromHistory = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.cateAgentReopenChat(id), chatId)

// =====================================================================================

let f: BoardFixture

test.beforeEach(async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, RESPONDER)
  await answerNativeMenus(f.app)
})

test.afterEach(async () => { await f?.close() })

test('T-E-033 a checklist: tick and untick shows no strip; two ticks show it; Release, a note and Send reach the agent, which writes both changes and shows them', async () => {
  const { viewerId, artifact, folder, chatId, panelId: chat } = await chatWithChecklist(f, 'Launch checklist', 'launch-checklist')
  const file = path.join(f.workspace, artifact.file)
  const outgoing = strip(f.page, viewerId)
  const note = outgoing.locator('input[aria-label="Release note"]')

  await test.step('a tick taken back is no change: no strip', async () => {
    // REQ-028.1: ticked and unticked again, there is no change. Reports are debounced, so give them time to arrive.
    await toggle(f, viewerId, 2)
    await toggle(f, viewerId, 2)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the frame's data report (250 ms debounce) has no visible form; this waits past it before checking no strip came
    await f.page.waitForTimeout(1200)
    await expect(outgoing).toHaveCount(0)
    // A tick alone is a change, and taking it back removes the strip again (REQ-029.2).
    await toggle(f, viewerId, 2)
    await expect(outgoing).toBeVisible()
    await toggle(f, viewerId, 2)
    await expect(outgoing).toHaveCount(0)
  })

  await test.step('two ticks, one pressed by the user: the strip, with its sentence and Release, below the frame', async () => {
    // REQ-028.2 / REQ-029.1: two ticks, the strip, with nothing but its sentence and Release.
    const frameHeight = await inFrame<number>(f.app, f.page, viewerId, 'window.innerHeight')
    await pressInViewer(f, viewerId, '#task-1')
    await toggle(f, viewerId, 4)
    await expect(outgoing).toBeVisible()
    await expect(outgoing.locator('[data-pending-summary]')).toHaveText('Changes since the agent last lookedRelease')
    await expect(outgoing.getByRole('button')).toHaveCount(1)
    await expect(outgoing.locator('[data-pending-breakdown]')).toHaveCount(0)
    // The pressed tick is in the frame (the send below carries it too).
    await expect.poll(() => ticked(f, viewerId)).toEqual([1, 4])
    // The frame shrank to make room: the strip covers nothing of the artifact.
    await expect.poll(() => inFrame<number>(f.app, f.page, viewerId, 'window.innerHeight')).toBeLessThan(frameHeight)
    const [frameBox, stripBox] = await Promise.all([viewer(f.page, viewerId).locator('webview').boundingBox(), outgoing.boundingBox()])
    expect(frameBox!.y + frameBox!.height).toBeLessThanOrEqual(stripBox!.y + 1)
  })

  await test.step('Release opens the note field and Escape closes it again', async () => {
    // REQ-029.3: Release opens the note field and the button becomes Send; Escape closes it again.
    await focusPanel(f, viewerId)
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await expect(note).toBeFocused()
    await expect(note).toHaveAttribute('placeholder', 'Anything to add? (optional)')
    await expect(outgoing.locator('kbd')).toHaveText('⌘⇧⏎')
    await expect(outgoing.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
    await note.press('Escape')
    await expect(note).toHaveCount(0)
    await expect(outgoing.getByRole('button', { name: 'Release', exact: true })).toBeVisible()
    expect(existsSync(path.join(folder, 'changes.json'))).toBe(false)
    // Escape closed the note field and nothing else: the viewer is still the window in use.
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(viewerId)
    expect(await viewer(f.page, viewerId).evaluate(element => {
      const overlay = element.closest('[data-node-id]')?.querySelector('[data-unfocused-overlay]')
      return !overlay || getComputedStyle(overlay).pointerEvents === 'none'
    })).toBe(true)
  })

  const [textBefore, modifiedBefore] = [readFileSync(file, 'utf8'), statSync(file).mtimeMs]

  await test.step('Send with a note writes changes.json and nothing into the artifact', async () => {
    // REQ-029.4: Send. The agent is asked to go slowly, so what Send itself did can be seen first.
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await note.fill('Ravi confirmed these, slowly please')
    await outgoing.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(outgoing).toHaveCount(0, { timeout: 20_000 })
    await expect(notice(f.page)).toHaveCount(0)
    // §7.3: changes.json holds when, the note, the baseline and a two-operation patch.
    await expect.poll(() => sentChanges(folder), { timeout: 20_000 }).not.toBeNull()
    const sent = sentChanges(folder)!
    expect(Object.keys(sent).sort()).toEqual(['baseline', 'delta', 'note', 'sentAt'])
    expect(sent.note).toBe('Ravi confirmed these, slowly please')
    expect(sent.baseline).toEqual(BLOCK)
    expect(sent.delta).toEqual([{ op: 'replace', path: '/tasks/1/done', value: true }, { op: 'replace', path: '/tasks/4/done', value: true }])
    expect(Date.parse(sent.sentAt)).toBeGreaterThan(Date.now() - 60_000)
    // INV-02: Send wrote nothing into the artifact's own file; the agent has not written yet.
    expect((await replies(f.page, chatId)).some(text => text.startsWith('Changes applied'))).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(textBefore)
    expect(statSync(file).mtimeMs).toBe(modifiedBefore)
    // What the user ticked is still what they see while the agent works.
    expect(await ticked(f, viewerId)).toEqual([1, 4])
  })

  await test.step('the agent reads the changes, writes both and shows the new version, which is the baseline', async () => {
    // The agent: artifact_changes, then both changes named, written and shown (REQ-029.5).
    await waitForReplies(f.page, chatId, 'Changes applied', 1)
    const [reply] = await repliesWith(f.page, chatId, 'Changes applied')
    expect(reply).toContain('Send invites is now done')
    expect(reply).toContain('Confirm speakers is now done')
    expect(reply).toContain('Ravi confirmed these')
    const tools = (await f.page.evaluate(id => (window.__cateE2E!.cateAgentChatMessages(id) as Array<{ type: string; name?: string }>).filter(message => message.type === 'tool').map(message => message.name), chatId))
    expect(tools.slice(-5)).toEqual(['artifact_changes', 'artifact_list', 'bash', 'write', 'artifact_show'])
    const written = readFileSync(file, 'utf8')
    expect(written).not.toBe(textBefore)
    expect(written).toBe(checklist({ tasks: BLOCK.tasks.map((task, index) => ({ ...task, done: index === 1 || index === 4 })) }))
    // The new version shows both ticked, and it is the baseline: no strip.
    await expect.poll(async () => (await artifacts(f.page)).find(item => item.id === artifact.id)?.updatedAt).not.toBe(artifact.updatedAt)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([1, 4])
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the new frame's data report has no visible form; this waits past it before checking no strip came
    await f.page.waitForTimeout(1200)
    await expect(outgoing).toHaveCount(0)
    await expect(unsentDialog(f.page)).toHaveCount(0)
  })

  await test.step('closed and opened again from its card, both are ticked', async () => {
    // The changes live in the file now.
    await (await closeButton(f, viewerId)).click()
    await expect.poll(() => viewerPanels(f.page)).not.toContain(viewerId)
    await expect(unsentDialog(f.page)).toHaveCount(0)
    const before = await viewerPanels(f.page)
    await focusPanel(f, chat)
    await f.page.locator(`[data-panel-host="${chat}"] button[data-made-card="artifact"][data-artifact-card="${artifact.id}"]`).last().click()
    const reopened = await newViewer(f.page, before)
    await expect.poll(() => ticked(f, reopened).catch(() => null), { timeout: 15_000 }).toEqual([1, 4])
    await expect(strip(f.page, reopened)).toHaveCount(0)
  })
})

test('T-E-041 ⌘⇧⏎ pressed inside the artifact does nothing with no change, opens the note field with one, and pressed again sends', async () => {
  const { viewerId, folder, chatId } = await chatWithChecklist(f, 'Keyboard checklist', 'keyboard-checklist')
  const outgoing = strip(f.page, viewerId)
  const note = outgoing.locator('input[aria-label="Release note"]')

  await test.step('with nothing changed the key does nothing', async () => {
    await pressSendKeyInFrame(f, viewerId)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a key that does nothing leaves no signal; this gives a forwarded key time to arrive
    await f.page.waitForTimeout(500)
    await expect(viewer(f.page, viewerId).locator('input[aria-label="Release note"]')).toHaveCount(0)
    await expect(outgoing).toHaveCount(0)
    expect(readChanges(folder)).toBeNull()
  })

  await test.step('with a change the key opens the note field, which takes the keyboard', async () => {
    await toggle(f, viewerId, 0)
    await expect(outgoing).toBeVisible()
    await pressSendKeyInFrame(f, viewerId)
    await expect(note).toBeVisible()
    // The field has the keyboard: what the user types next is the note.
    await expect(note).toBeFocused()
    await f.page.keyboard.type('From the keyboard')
    await expect(note).toHaveValue('From the keyboard')
    expect(readChanges(folder)).toBeNull()
    // The key reached the viewer, not the artifact: nothing in it changed.
    expect(await ticked(f, viewerId)).toEqual([0])
  })

  await test.step('pressed again, it sends the change and the note', async () => {
    await pressSendKeyInFrame(f, viewerId)
    await expect(outgoing).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(() => sentChanges(folder), { timeout: 20_000 }).not.toBeNull()
    expect(sentChanges(folder)).toMatchObject({ note: 'From the keyboard', delta: [{ op: 'replace', path: '/tasks/0/done', value: true }] })
    await waitForReplies(f.page, chatId, 'Changes applied', 1)
    expect((await repliesWith(f.page, chatId, 'Changes applied'))[0]).toContain('Book venue is now done')
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([0])
  })
})

test('T-E-035 closing or reloading a viewer with unsent changes asks: Cancel keeps the viewer and the changes, Discard goes on without sending, Send sends first', async () => {
  const { viewerId, artifact, folder, chatId, panelId: chat, surface } = await chatWithChecklist(f, 'Guarded checklist', 'guarded-checklist')
  const outgoing = strip(f.page, viewerId)
  const dialog = unsentDialog(f.page)
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })

  await test.step('the user ticks a task: the strip', async () => {
    await pressInViewer(f, viewerId, '#task-3')
    await expect(outgoing).toBeVisible()
    await expect.poll(() => ticked(f, viewerId)).toEqual([3])
    await inFrame(f.app, f.page, viewerId, 'window.__stillHere = true')
  })

  await test.step('close asks, with Cancel focused; Escape keeps the viewer and the change', async () => {
    // The question, with Cancel, Discard, Send in that order and Cancel focused (REQ-030.1).
    await (await closeButton(f, viewerId)).click()
    await expect(dialog).toBeVisible()
    await expect(f.page.locator('[role="dialog"]').filter({ has: dialog })).toHaveCount(1)
    await expect(dialog.locator('h3')).toHaveText('Send your changes to the agent?')
    await expect(dialog.locator('[data-artifact-unsent-text]')).toHaveText("“Guarded checklist” has changes you haven't sent.")
    await expect(dialog.getByRole('button')).toHaveText(['Cancel', 'Discard', 'Send'])
    await expect(button('Cancel')).toBeFocused()
    // Escape is Cancel: the viewer and the change stay as they were.
    await f.page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await viewerPanels(f.page)).toContain(viewerId)
    await expect(outgoing).toBeVisible()
    expect(await ticked(f, viewerId)).toEqual([3])
    expect(readChanges(folder)).toBeNull()
  })

  await test.step('Reload from the ⋯ menu asks the same; Cancel keeps the frame as it is', async () => {
    await viewerMenu(f, viewerId, 'reload')
    await expect(dialog).toBeVisible()
    await expect(button('Cancel')).toBeFocused()
    await button('Cancel').click()
    await expect(dialog).toHaveCount(0)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a reload that should not happen has no signal; this gives one time to start before the frame is checked
    await f.page.waitForTimeout(600)
    expect(await inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true')).toBe(true)
    expect(await ticked(f, viewerId)).toEqual([3])
    await expect(outgoing).toBeVisible()
  })

  await test.step('Reload, Discard: the frame starts again from the file, and nothing was sent', async () => {
    await viewerMenu(f, viewerId, 'reload')
    await button('Discard').click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true').catch(() => true), { timeout: 10_000 }).toBe(false)
    // An empty frame also has no checked boxes. Wait for the actual checklist
    // before treating an empty checked-list as the fixture's initial state.
    await expect.poll(() => inFrame<number>(f.app, f.page, viewerId,
      "document.querySelectorAll('#tasks input').length").catch(() => null), { timeout: 15_000 }).toBe(TASKS.length)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([])
    await expect(outgoing).toHaveCount(0)
    expect(readChanges(folder)).toBeNull()
    expect(await repliesWith(f.page, chatId, 'Changes applied')).toEqual([])
  })

  await test.step('Reload, Send: sent first, then reloaded; the agent\'s version shows it ticked', async () => {
    await toggle(f, viewerId, 5)
    await expect(outgoing).toBeVisible()
    await inFrame(f.app, f.page, viewerId, 'window.__stillHere = true')
    await viewerMenu(f, viewerId, 'reload')
    await button('Send').click()
    await expect(dialog).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(() => sentChanges(folder), { timeout: 20_000 }).not.toBeNull()
    expect(sentChanges(folder)).toMatchObject({ note: null, delta: [{ op: 'replace', path: '/tasks/5/done', value: true }] })
    await expect.poll(() => inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true').catch(() => true), { timeout: 10_000 }).toBe(false)
    await waitForReplies(f.page, chatId, 'Changes applied', 1)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([5])
    await expect(outgoing).toHaveCount(0)
    expect(await viewerPanels(f.page)).toContain(viewerId)
  })

  const firstSend = sentChanges(folder)!.sentAt

  await test.step('Close, Discard: the viewer closes and nothing more was sent', async () => {
    await toggle(f, viewerId, 6)
    await expect(outgoing).toBeVisible()
    await (await closeButton(f, viewerId)).click()
    await button('Discard').click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => viewerPanels(f.page)).not.toContain(viewerId)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a send that should not happen has no signal; this gives one time to be written before changes.json is checked
    await f.page.waitForTimeout(1500)
    expect(readChanges(folder)).toMatchObject({ sentAt: firstSend })
    expect(await repliesWith(f.page, chatId, 'Changes applied')).toHaveLength(1)
  })

  await test.step('Close, Send: sent, then closed; reopened, the discarded tick is not there and the sent one is', async () => {
    const before = await viewerPanels(f.page)
    await focusPanel(f, chat)
    await send(surface, script([{ name: 'artifact_open', args: { artifact: 'guarded-checklist' } }]))
    const again = await newViewer(f.page, before)
    await expect.poll(() => ticked(f, again).catch(() => null), { timeout: 15_000 }).toEqual([5])
    await waitForReplies(f.page, chatId, 'done', 2)
    await toggle(f, again, 7)
    await expect(strip(f.page, again)).toBeVisible()
    await (await closeButton(f, again)).click()
    await expect(dialog).toBeVisible()
    await button('Send').click()
    await expect(dialog).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(() => viewerPanels(f.page)).not.toContain(again)
    await expect.poll(() => sentChanges(folder)?.sentAt, { timeout: 20_000 }).not.toBe(firstSend)
    expect(sentChanges(folder)!.delta).toEqual([{ op: 'replace', path: '/tasks/7/done', value: true }])
    await waitForReplies(f.page, chatId, 'Changes applied', 2)
    expect((await repliesWith(f.page, chatId, 'Changes applied'))[1]).toContain('Publish agenda is now done')
    await expect(notice(f.page)).toHaveCount(0)
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)?.creatorChat).toBe(artifact.creatorChat)
  })
})

test('T-E-043 clicking another window on the canvas and then the artifact again keeps its frame and the unsent changes; a frame that reloads by itself starts from them', async () => {
  const { viewerId, folder, panelId: chat } = await chatWithChecklist(f, 'Refocused checklist', 'refocused-checklist')
  const outgoing = strip(f.page, viewerId)
  await toggle(f, viewerId, 0)
  await toggle(f, viewerId, 4)
  await expect(outgoing).toBeVisible()
  await inFrame(f.app, f.page, viewerId, 'window.__stillHere = true')
  const frameId = () => f.page.evaluate(panel => (document.querySelector(`[data-artifact-viewer="${panel}"] webview`) as unknown as { getWebContentsId(): number }).getWebContentsId(), viewerId)
  const guest = await frameId()

  await test.step('the chat and the viewer focused in turn, three times: the same frame and the same changes', async () => {
    // Back and forth, as a user reading the chat does. Each focus raises a window;
    // the second round is the one that used to move the viewer and reload its frame.
    const active = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
    for (const round of [1, 2, 3]) {
      await focusPanel(f, chat)
      await expect.poll(active, `round ${round}: the chat is the window in use`).toBe(chat)
      // eslint-disable-next-line playwright/no-wait-for-timeout -- a frame reload that should not follow the raise has no signal; this gives one time to start
      await f.page.waitForTimeout(300)
      expect(await inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true'), `round ${round}: the frame after the chat was focused`).toBe(true)
      await focusPanel(f, viewerId)
      await expect.poll(active, `round ${round}: the viewer is the window in use`).toBe(viewerId)
      // eslint-disable-next-line playwright/no-wait-for-timeout -- as above, after the viewer is raised
      await f.page.waitForTimeout(300)
      expect(await inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true'), `round ${round}: the frame after the viewer was focused`).toBe(true)
      expect(await ticked(f, viewerId)).toEqual([0, 4])
      await expect(outgoing).toBeVisible()
    }
    expect(await frameId()).toBe(guest)
    await expect(unsentDialog(f.page)).toHaveCount(0)
    expect(readChanges(folder)).toBeNull()
    // The raised window is on top although no window moved in the page.
    const stacking = await f.page.evaluate(([viewerPanel, chatPanel]) => {
      const z = (panel: string) => Number(getComputedStyle(document.querySelector<HTMLElement>(`[data-node-id="${window.__cateE2E!.nodeForPanel(panel)}"]`)!).zIndex)
      return { viewer: z(viewerPanel), chat: z(chatPanel) }
    }, [viewerId, chat])
    expect(stacking.viewer).toBeGreaterThan(stacking.chat)
  })

  await test.step('a frame that starts again by itself starts from the unsent changes, against the same baseline', async () => {
    // The ticks and the strip are back, and nothing was sent or asked.
    await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.reload(), guest)
    await expect.poll(() => inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true').catch(() => true), { timeout: 10_000 }).toBe(false)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([0, 4])
    await expect(outgoing).toBeVisible()
    await expect(unsentDialog(f.page)).toHaveCount(0)
    // The baseline is still the version's data block: undoing both ticks clears the strip.
    await toggle(f, viewerId, 0)
    await expect(outgoing).toBeVisible()
    await toggle(f, viewerId, 4)
    await expect(outgoing).toHaveCount(0)
  })

  await test.step('still asked about on close; Discard closes without sending', async () => {
    await toggle(f, viewerId, 1)
    await expect(outgoing).toBeVisible()
    await (await closeButton(f, viewerId)).click()
    await expect(unsentDialog(f.page)).toBeVisible()
    await unsentDialog(f.page).getByRole('button', { name: 'Discard', exact: true }).click()
    await expect.poll(() => viewerPanels(f.page)).not.toContain(viewerId)
    expect(readChanges(folder)).toBeNull()
  })
})

test('T-E-044 unsent changes survive another workspace being shown: the viewer comes back with the ticks and the strip, still asked about', async () => {
  const { viewerId, folder } = await chatWithChecklist(f, 'Travelling checklist', 'travelling-checklist')
  await toggle(f, viewerId, 2)
  await toggle(f, viewerId, 5)
  await expect(strip(f.page, viewerId)).toBeVisible()
  expect(await ticked(f, viewerId)).toEqual([2, 5])
  const home = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

  await test.step('another workspace is shown: the viewer is unmounted, with no question', async () => {
    // The whole shell remounts and the viewer is unmounted, with no close.
    const other = await f.page.evaluate(() => window.__cateE2E!.addWorkspace('Elsewhere'))
    await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(other)
    await expect(viewer(f.page, viewerId)).toHaveCount(0)
    await expect(unsentDialog(f.page)).toHaveCount(0)
  })

  await test.step('back: the same ticks in the frame, and the strip, without a question', async () => {
    await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), home)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(home)
    await expect(strip(f.page, viewerId)).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 20_000 }).toEqual([2, 5])
    await expect(unsentDialog(f.page)).toHaveCount(0)
    expect(readChanges(folder)).toBeNull()
  })

  await test.step('still asked about: closing it asks, and Discard lets it close', async () => {
    await (await closeButton(f, viewerId)).click()
    await expect(unsentDialog(f.page)).toBeVisible()
    await unsentDialog(f.page).getByRole('button', { name: 'Discard', exact: true }).click()
    await expect.poll(() => viewerPanels(f.page)).not.toContain(viewerId)
    expect(readChanges(folder)).toBeNull()
  })
})

test('T-E-036 a new version from the agent replaces unsent changes: it is shown, the strip goes, and nothing asks', async () => {
  const { viewerId, folder, chatId, panelId: chat, surface } = await chatWithChecklist(f, 'Replaced checklist', 'replaced-checklist')
  await toggle(f, viewerId, 2)
  await toggle(f, viewerId, 3)
  await expect(strip(f.page, viewerId)).toBeVisible()

  await test.step('the agent writes and shows a version of its own: it is shown, the strip goes, nothing asks', async () => {
    // The agent's version has the first task done.
    const next = { tasks: BLOCK.tasks.map((task, index) => ({ ...task, done: index === 0 })) }
    await focusPanel(f, chat)
    await send(surface, script([
      { name: 'write', args: { path: '.cooperate/artifacts/replaced-checklist/artifact.jsx', content: checklist(next) } },
      { name: 'artifact_show', args: { artifact: 'replaced-checklist' } },
    ]))
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 30_000 }).toEqual([0])
    await expect(strip(f.page, viewerId)).toHaveCount(0)
    await expect(unsentDialog(f.page)).toHaveCount(0)
    await waitForReplies(f.page, chatId, 'done', 2)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the new frame's data report has no visible form; this waits past it before checking no strip came back
    await f.page.waitForTimeout(1200)
    await expect(strip(f.page, viewerId)).toHaveCount(0)
    await expect(unsentDialog(f.page)).toHaveCount(0)
    // Nothing was sent.
    expect(readChanges(folder)).toBeNull()
  })

  await test.step('the new version is the baseline, and the viewer closes without a question', async () => {
    // A tick on it is a change against it alone.
    await toggle(f, viewerId, 2)
    await expect(strip(f.page, viewerId)).toBeVisible()
    await toggle(f, viewerId, 2)
    await expect(strip(f.page, viewerId)).toHaveCount(0)
    await (await closeButton(f, viewerId)).click()
    await expect.poll(() => viewerPanels(f.page)).not.toContain(viewerId)
    await expect(unsentDialog(f.page)).toHaveCount(0)
  })
})

test('T-E-037 no release brief shows in the chat after an artifact Send or a board release, live or reopened from its saved history; the agent\'s reply does', async () => {
  const { viewerId, artifact, chatId, panelId: chat, surface } = await chatWithChecklist(f, 'Quiet checklist', 'quiet-checklist', 'Make a checklist. ')
  const thread = f.page.locator(`[data-panel-host="${chat}"]`)

  await test.step('an artifact Send: the reply shows, the brief does not, and the agent received it whole', async () => {
    await toggle(f, viewerId, 1)
    await focusPanel(f, viewerId)
    await strip(f.page, viewerId).getByRole('button', { name: 'Release', exact: true }).click()
    await strip(f.page, viewerId).locator('input[aria-label="Release note"]').fill('Invites went out')
    await strip(f.page, viewerId).locator('input[aria-label="Release note"]').press('Enter')
    await expect(strip(f.page, viewerId)).toHaveCount(0, { timeout: 20_000 })
    await waitForReplies(f.page, chatId, 'Changes applied', 1)
    await expect(thread).toContainText('Changes applied (Invites went out): Send invites is now done.')
    await expect(thread).toContainText('Make a checklist.')
    await expectNoBrief(f.page, chat)
    // The agent did receive the whole brief: its saved session holds it, marker first.
    const artifactBrief = new RegExp(`<cate-release-brief kind=\\\\"artifact\\\\" id=\\\\"${artifact.id}\\\\"/>\\\\nreview-released\\\\nartifact: +${artifact.id}  \\(Quiet checklist\\)\\\\nby: +\\S+\\\\nat: +\\S+\\\\nnote: +Invites went out\\\\nnext: +artifact_changes\\(\\{ artifact: \\\\"${artifact.id}\\\\" \\}\\)`)
    await expect.poll(() => savedSessions(f).some(text => artifactBrief.test(text)), { timeout: 15_000 }).toBe(true)
  })

  await test.step('a board release, into the same chat: the reply shows, the brief and its note do not', async () => {
    const boards = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))
    await focusPanel(f, chat)
    await send(surface, script([{ name: 'board_create', args: { name: 'Launch board' } }]))
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban')), { timeout: 30_000 }).toHaveLength(boards.length + 1)
    const boardPanel = (await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))).find(id => !boards.includes(id))!
    await waitForReplies(f.page, chatId, 'done', 2)
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const boardList = await f.page.evaluate(id => window.electronAPI.boardOp({ workspaceId: id, operation: 'list', args: {} } as never), workspaceId) as unknown
    const boardId = (JSON.stringify(boardList).match(/"id":"(brd_[^"]+)"/) ?? JSON.stringify(boardList).match(/"id":"([^"]+)"/))![1]
    await send(surface, script([{ name: 'board_add', args: { board: boardId, title: 'Book the hall' } }]))
    await waitForReplies(f.page, chatId, 'done', 3)
    const board = await focusPanel(f, boardPanel)
    await board.locator('[data-card-id]').filter({ hasText: 'Book the hall' }).click()
    await board.getByRole('textbox', { name: 'Comment', exact: true }).fill('Hall is booked for the 12th')
    await board.getByRole('button', { name: 'Post', exact: true }).click()
    const outgoing = board.locator('[data-pending-strip="outgoing"]')
    await expect(outgoing).toContainText('1 change')
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await board.getByRole('textbox', { name: 'Release note' }).fill('Please check the date')
    await f.page.keyboard.press('Enter')
    await expect(outgoing).toHaveCount(0)
    await waitForReplies(f.page, chatId, 'I read the board changes.', 1)
    await expect(thread).toContainText('I read the board changes.')
    await expectNoBrief(f.page, chat)
    await expect(thread).not.toContainText('Please check the date')
    const boardBrief = new RegExp(`<cate-release-brief kind=\\\\"board\\\\" id=\\\\"${boardId}\\\\"/>\\\\nreview-released\\\\n`)
    await expect.poll(() => savedSessions(f).some(text => boardBrief.test(text) && text.includes('Please check the date')), { timeout: 15_000 }).toBe(true)
  })

  await test.step('read back from the saved session in the open window: both briefs in the history, neither in the thread', async () => {
    expect(await reloadFromHistory(f.page, chatId)).toBeGreaterThan(0)
    const loaded = await messagesOf(f.page, chatId)
    // The history holds both briefs as the agent's input; the thread leaves them out.
    expect(loaded.filter(message => message.type === 'user' && /^<cate-release-brief kind="(artifact|board)"/.test(message.text ?? ''))).toHaveLength(2)
    await expect(thread).toContainText('Changes applied (Invites went out): Send invites is now done.')
    await expect(thread).toContainText('I read the board changes.')
    await expectNoBrief(f.page, chat)
    await expect(thread).not.toContainText('Please check the date')
  })

  await test.step('the chat\'s window closed and the chat opened again: the replies, no brief', async () => {
    await close(f.page, chat)
    await expect.poll(() => showing(f.page, chatId)).toEqual([])
    expect(await f.page.evaluate(id => window.__cateE2E!.openChat(id), chatId)).toBeTruthy()
    // With the canvas in view a chat opens through the numbered spots; Return takes the first.
    await f.page.keyboard.press('Enter')
    await expect.poll(() => showing(f.page, chatId), { timeout: 20_000 }).toHaveLength(1)
    const [reopened] = await showing(f.page, chatId)
    const again = f.page.locator(`[data-panel-host="${reopened}"]`)
    await expect(again).toContainText('Changes applied (Invites went out): Send invites is now done.', { timeout: 20_000 })
    await expect(again).toContainText('I read the board changes.')
    await expect(again).toContainText('Make a checklist.')
    await expectNoBrief(f.page, reopened)
    await expect(again).not.toContainText('Please check the date')
  })
})

test('T-E-049 Send with the creator chat closed reopens it and the agent receives the brief', async () => {
  const { viewerId, artifact, folder, chatId, panelId: chat } = await chatWithChecklist(f, 'Closed chat checklist', 'closed-chat-checklist', 'Track the launch. ')
  const outgoing = strip(f.page, viewerId)

  await test.step('the creator chat\'s window is closed, and a change is sent', async () => {
    await close(f.page, chat)
    await expect.poll(() => showing(f.page, chatId)).toEqual([])
    await toggle(f, viewerId, 2)
    await focusPanel(f, viewerId)
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await outgoing.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(outgoing).toHaveCount(0, { timeout: 30_000 })
    await expect(notice(f.page)).toHaveCount(0)
  })

  await test.step('the same chat is in a window again, with its earlier turn and the agent\'s answer to the brief', async () => {
    await expect.poll(() => showing(f.page, chatId), { timeout: 20_000 }).toHaveLength(1)
    const [reopened] = await showing(f.page, chatId)
    expect(reopened).not.toBe(chat)
    await waitForReplies(f.page, chatId, 'Changes applied', 1)
    const thread = f.page.locator(`[data-panel-host="${reopened}"]`)
    await expect(thread).toContainText('Changes applied: Order catering is now done.', { timeout: 20_000 })
    await expect(thread).toContainText('Track the launch.')
    await expectNoBrief(f.page, reopened)
    expect(sentChanges(folder)).toMatchObject({ note: null, delta: [{ op: 'replace', path: '/tasks/2/done', value: true }] })
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)?.creatorChat).toBe(artifact.creatorChat)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([2])
  })
})

test('T-E-050 Send with the creator chat deleted starts a new chat, which becomes the creator chat and receives the brief', async () => {
  const { viewerId, artifact, folder, chatId } = await chatWithChecklist(f, 'Orphan checklist', 'orphan-checklist')
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const outgoing = strip(f.page, viewerId)
  let chatsBefore: string[] = []

  await test.step('the creator chat is deleted; the viewer and a change in it are untouched', async () => {
    await f.page.evaluate(id => window.__cateE2E!.deleteChat(id), chatId)
    await expect.poll(async () => (await f.page.evaluate(() => window.__cateE2E!.chatList())).some(item => item.id === chatId)).toBe(false)
    chatsBefore = (await f.page.evaluate(() => window.__cateE2E!.chatList())).map(item => item.id)
    // The viewer and what the user changes in it are untouched by the delete (INV-04).
    await toggle(f, viewerId, 6)
    await expect(outgoing).toBeVisible()
  })

  await test.step('Send with a note: a new chat becomes the creator chat and receives the brief', async () => {
    await focusPanel(f, viewerId)
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await outgoing.locator('input[aria-label="Release note"]').fill('The first chat is gone')
    await outgoing.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(outgoing).toHaveCount(0, { timeout: 30_000 })
    await expect(notice(f.page)).toHaveCount(0)
    let fresh: { id: string } | undefined
    await expect.poll(async () => (fresh = (await f.page.evaluate(() => window.__cateE2E!.chatList())).find(item => !chatsBefore.includes(item.id))) !== undefined, { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => (await artifacts(f.page)).find(item => item.id === artifact.id)?.creatorChat).toBe(`cate-agent:${workspaceId}:cate-direct:${fresh!.id}`)
    await expect.poll(() => showing(f.page, fresh!.id), { timeout: 20_000 }).toHaveLength(1)
    const [host] = await showing(f.page, fresh!.id)
    await waitForReplies(f.page, fresh!.id, 'Changes applied', 1)
    await expect(f.page.locator(`[data-panel-host="${host}"]`)).toContainText('Changes applied (The first chat is gone): Brief volunteers is now done.', { timeout: 20_000 })
    await expectNoBrief(f.page, host)
    expect(sentChanges(folder)).toMatchObject({ note: 'The first chat is gone', delta: [{ op: 'replace', path: '/tasks/6/done', value: true }] })
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([6])
  })
})

test.describe('in a detached window', () => {
  test('T-E-045 closing the window of a viewer with unsent changes asks there; Cancel keeps the window, Discard closes it', async () => {
    const { viewerId, folder } = await chatWithChecklist(f, 'Detached checklist', 'detached-checklist')
    const opened = f.app.waitForEvent('window')
    expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), viewerId)).toBe(true)
    const detached = await opened
    const own: Running = { app: f.app, page: detached, workspace: f.workspace, userData: f.userData }
    const native = await f.app.browserWindow(detached)
    const dialog = unsentDialog(detached)

    await test.step('a change in the detached viewer: the strip', async () => {
      await expect(viewer(detached, viewerId)).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => ticked(own, viewerId).catch(() => null), { timeout: 20_000 }).toEqual([])
      await toggle(own, viewerId, 4)
      await expect(strip(detached, viewerId)).toBeVisible()
    })

    await test.step('the window\'s own close asks there; Cancel keeps the window and the change', async () => {
      await native.evaluate(window => window.close())
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-artifact-unsent-text]')).toHaveText("“Detached checklist” has changes you haven't sent.")
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      expect(detached.isClosed()).toBe(false)
      await expect(strip(detached, viewerId)).toBeVisible()
      expect(await ticked(own, viewerId)).toEqual([4])
    })

    await test.step('closed again, Discard closes the window and nothing was sent', async () => {
      const closed = detached.waitForEvent('close')
      await native.evaluate(window => window.close())
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
      await closed
      expect(readChanges(folder)).toBeNull()
    })
  })

  test('T-E-046 a viewer moved into a new window takes its unsent changes with it: the ticks and the strip are there, the old window no longer asks, and Send from there reaches the agent', async () => {
    const { viewerId, folder, chatId } = await chatWithChecklist(f, 'Moving checklist', 'moving-checklist')
    await toggle(f, viewerId, 1)
    await toggle(f, viewerId, 6)
    await expect(strip(f.page, viewerId)).toBeVisible()
    const opened = f.app.waitForEvent('window')
    expect(await f.page.evaluate(id => window.__cateE2E!.detachPanel(id), viewerId)).toBe(true)
    const detached = await opened
    const own: Running = { app: f.app, page: detached, workspace: f.workspace, userData: f.userData }
    const native = await f.app.browserWindow(detached)

    await test.step('in the new window: the same ticks and the strip, without a question anywhere', async () => {
      await expect(viewer(detached, viewerId)).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => ticked(own, viewerId).catch(() => null), { timeout: 20_000 }).toEqual([1, 6])
      await expect(strip(detached, viewerId)).toBeVisible()
      await expect(unsentDialog(detached)).toHaveCount(0)
      await expect(unsentDialog(f.page)).toHaveCount(0)
      expect(readChanges(folder)).toBeNull()
      // It left the old window (which no longer holds or asks about its changes: removePanelFromWindow.test.ts).
      await expect(viewer(f.page, viewerId)).toHaveCount(0)
    })

    await test.step('the baseline came along too: undoing one tick leaves one change, undoing both clears the strip', async () => {
      await toggle(own, viewerId, 6)
      await expect(strip(detached, viewerId)).toBeVisible()
      await toggle(own, viewerId, 1)
      await expect(strip(detached, viewerId)).toHaveCount(0)
    })

    await test.step('with a new change, closing the window asks there, and Send delivers exactly that change', async () => {
      // With no change, closing the window would ask nothing.
      await toggle(own, viewerId, 3)
      await expect(strip(detached, viewerId)).toBeVisible()
      const closed = detached.waitForEvent('close')
      await native.evaluate(window => window.close())
      const dialog = unsentDialog(detached)
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-artifact-unsent-text]')).toHaveText("“Moving checklist” has changes you haven't sent.")
      await dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await closed
      await expect.poll(() => sentChanges(folder), { timeout: 20_000 }).not.toBeNull()
      expect(sentChanges(folder)).toMatchObject({ note: null, delta: [{ op: 'replace', path: '/tasks/3/done', value: true }] })
      await waitForReplies(f.page, chatId, 'Changes applied', 1)
      expect((await repliesWith(f.page, chatId, 'Changes applied'))[0]).toContain('Print badges is now done')
      await expect(unsentDialog(f.page)).toHaveCount(0)
    })
  })
})

test.describe('with no canvas', () => {
  test('T-E-042 in a window of tabs only: the strip, Send, and the question on closing the artifact\'s tab', async () => {
    const { panelId: chat, chatId, surface } = await startPiPanel(f, { x: 60, y: 520 }, 'hello')

    await test.step('the chat becomes a tab and the canvas is closed: the window is tabs only', async () => {
      // This app's canvas closes without its question; the handler goes with the app.
      await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), chat)
      for (const canvas of await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, chat)).toBe('dock')
      await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), chat)
    })

    await send(surface, script(makeChecklist('Tabbed checklist', 'tabbed-checklist')))
    const viewerId = await newViewer(f.page, [])
    expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), viewerId))?.kind).toBe('dock')
    await waitForReplies(f.page, chatId, 'done', 1)
    const artifact = await artifactNamed(f.page, 'Tabbed checklist')
    const folder = path.join(f.workspace, artifact.folder)
    // An empty frame also has no checked boxes. Wait for the actual checklist
    // before treating an empty checked-list as the fixture's initial state.
    await expect.poll(() => inFrame<number>(f.app, f.page, viewerId,
      "document.querySelectorAll('#tasks input').length").catch(() => null), { timeout: 15_000 }).toBe(TASKS.length)
    await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([])
    const outgoing = strip(f.page, viewerId)
    const dialog = unsentDialog(f.page)
    const tab = windowTab(f.page, viewerId)
    const closeTab = async () => {
      await pickNextMenuItem(f.app, 'close')
      await tab.click({ button: 'right' })
    }

    await test.step('the strip, and the question on closing the tab: Cancel keeps both', async () => {
      await toggle(f, viewerId, 0)
      await toggle(f, viewerId, 7)
      await expect(outgoing).toBeVisible()
      await expect(outgoing.locator('[data-pending-summary]')).toContainText('Changes since the agent last looked')
      await closeTab()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
      await f.page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      expect(await viewerPanels(f.page)).toEqual([viewerId])
      expect(await ticked(f, viewerId)).toEqual([0, 7])
    })

    await test.step('Send from the strip: the agent, in its tab, gets both changes and shows them', async () => {
      await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
      await outgoing.locator('input[aria-label="Release note"]').fill('Tabs only')
      await outgoing.locator('input[aria-label="Release note"]').press('Enter')
      await expect(outgoing).toHaveCount(0, { timeout: 20_000 })
      await waitForReplies(f.page, chatId, 'Changes applied', 1)
      expect((await repliesWith(f.page, chatId, 'Changes applied'))[0]).toBe('Changes applied (Tabs only): Book venue is now done; Publish agenda is now done.')
      expect(sentChanges(folder)!.delta).toHaveLength(2)
      await expect.poll(() => ticked(f, viewerId).catch(() => null), { timeout: 15_000 }).toEqual([0, 7])
      expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      await expectNoBrief(f.page, chat)
    })

    await test.step('closing the tab with a new change: Send sends it and then closes the tab', async () => {
      const firstSend = sentChanges(folder)!.sentAt
      await toggle(f, viewerId, 3)
      await expect(outgoing).toBeVisible()
      await closeTab()
      await dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(dialog).toHaveCount(0, { timeout: 20_000 })
      await expect.poll(() => viewerPanels(f.page)).toEqual([])
      await expect.poll(() => sentChanges(folder)?.sentAt, { timeout: 20_000 }).not.toBe(firstSend)
      expect(sentChanges(folder)!.delta).toEqual([{ op: 'replace', path: '/tasks/3/done', value: true }])
      await waitForReplies(f.page, chatId, 'Changes applied', 2)
      expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    })
  })
})

// --- Quit ------------------------------------------------------------------------------

/** Quit as the user does, any other question (a running terminal) answered Quit; resolves with the exit code, or fails after 30 s with `why`. */
async function quitAnsweringQuit(f: BoardFixture, why: string): Promise<number | null> {
  const exited = new Promise<number | null>(resolve => f.app.process().once('exit', code => resolve(code)))
  await f.app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
  await f.app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
  return Promise.race([exited, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(why)), 30_000))])
}

test('T-E-047 an artifact deleted while its viewer is away takes its unsent changes with it: quitting asks nothing', async () => {
  test.setTimeout(240_000)
  const { viewerId } = await chatWithChecklist(f, 'Deleted checklist', 'deleted-checklist')
  await toggle(f, viewerId, 1)
  await expect(strip(f.page, viewerId)).toBeVisible()
  const home = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const saved = () => {
    const registry = JSON.parse(readFileSync(path.join(f.workspace, '.cooperate/artifacts/registry.json'), 'utf8')) as Record<string, { path: string }>
    return Object.keys(registry).find(id => registry[id].path.endsWith('deleted-checklist')) ?? null
  }
  await expect.poll(() => { try { return saved() } catch { return null } }, { timeout: 15_000 }).not.toBeNull()
  const artifactId = saved()!

  await test.step('another workspace is shown, and the artifact is deleted while its viewer is away', async () => {
    // The viewer is away, and its changes are held.
    const other = await f.page.evaluate(() => window.__cateE2E!.addWorkspace('Elsewhere'))
    await f.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
    await expect(viewer(f.page, viewerId)).toHaveCount(0)
    expect(await f.page.evaluate(request => window.electronAPI.artifactDelete(request), { workspaceId: home, artifactId })).toMatchObject({ ok: true })
    expect(existsSync(path.join(f.workspace, '.cooperate/artifacts/deleted-checklist'))).toBe(false)
  })

  await test.step('quitting asks nothing about it: the app quits cleanly', async () => {
    expect(await quitAnsweringQuit(f, 'the app did not quit: it still asked about the deleted artifact'), 'the app quits cleanly').toBe(0)
  })
})

test('T-E-048 quitting with unsent changes asks once, naming every affected artifact; Cancel keeps the app open, Discard lets it quit', async () => {
  test.setTimeout(240_000)
  const first = await chatWithChecklist(f, 'Quit checklist one', 'quit-checklist-one')
  const before = await viewerPanels(f.page)
  await focusPanel(f, first.panelId)
  await send(first.surface, script(makeChecklist('Quit checklist two', 'quit-checklist-two')))
  const second = await newViewer(f.page, before)
  await waitForReplies(f.page, first.chatId, 'done', 2)
  await expect.poll(() => ticked(f, second).catch(() => null), { timeout: 15_000 }).toEqual([])
  await toggle(f, first.viewerId, 1)
  await toggle(f, second, 2)
  await expect(strip(f.page, first.viewerId)).toBeVisible()
  await expect(strip(f.page, second)).toBeVisible()
  // Any other question a quit may ask (a running terminal) is answered Quit.
  await f.app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox })
  const dialog = unsentDialog(f.page)

  await test.step('quitting asks once, naming both artifacts; Cancel keeps the app open with both changes', async () => {
    await f.app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await expect(dialog).toHaveCount(1)
    await expect(dialog.locator('h3')).toHaveText('Send your changes to the agent?')
    expect((await dialog.locator('[data-artifact-unsent-label]').allTextContents()).sort()).toEqual(['Quit checklist one', 'Quit checklist two'])
    await expect(dialog.locator('[data-artifact-unsent-more]')).toHaveCount(0)
    await expect(dialog.getByRole('button')).toHaveText(['Cancel', 'Discard', 'Send'])
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    // The app is still open, with both viewers and their changes.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a quit that should not go on has no signal; this gives it time to go on before the app is checked
    await f.page.waitForTimeout(1500)
    expect(f.page.isClosed()).toBe(false)
    expect(await ticked(f, first.viewerId)).toEqual([1])
    expect(await ticked(f, second)).toEqual([2])
    await expect(strip(f.page, first.viewerId)).toBeVisible()
    await expect(strip(f.page, second)).toBeVisible()
  })

  await test.step('asked again on the next quit; Discard lets it quit cleanly, and nothing was sent', async () => {
    const exited = new Promise<number | null>(resolve => f.app.process().once('exit', code => resolve(code)))
    await f.app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await dialog.getByRole('button', { name: 'Discard', exact: true }).click()
    const code = await Promise.race([exited, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the app did not quit after Discard')), 30_000))])
    expect(code, 'the app quits cleanly').toBe(0)
    expect(readChanges(first.folder)).toBeNull()
    expect(readChanges(path.join(f.workspace, '.cooperate/artifacts/quit-checklist-two'))).toBeNull()
  })
})
