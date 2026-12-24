// Context Service — a context reference in the agent chat: composer paste and chips, send, thread pills, reload and title; and pasting into the focused field in an ongoing chat — Phase 7.2 (REQ-035, REQ-036, REQ-037, REQ-038); Smart Agent Replies (REQ-001, REQ-002, REQ-003)
// Test Plans: context-service §4.2, smart-agent-replies §3.1
// Each test has its own app (the context fixture), launched in beforeEach and
// closed in afterEach. The ongoing-chat test is Smart Agent Replies T-E-001
// (smart-agent-replies §3.1):
// a paste attaches a chip to the focused field in an ongoing chat. Both plans
// define a T-E-001, so that test carries a `plan` annotation; the others are
// Context Service cases.
//
// Pi itself is not started: main's session handlers are replaced so that
// `coding:create` succeeds and `coding:prompt` records what the composer sent.
// The session file for the reload leg is written in Pi's format by the test,
// with exactly the prompted text the intercepted prompt received, and loaded
// through the real `ensureDirectChatSession` → `loadSessionTranscript` path.
import { test, expect } from '@playwright/test'
import { BRAND } from '../src/shared/brand'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { bringNodeIntoView, dragMouse, waitForFirstPaint } from './fixtures/electron-app'
import { clipboardFlavors, copyChord, pasteFromClipboard } from './fixtures/context'
import { focusPanel, launchContextFixture, nodeIdOf, openPiGate, pressAndCapture, type ContextFixture } from './fixtures/context-app'

let f: ContextFixture

test.beforeEach(async () => { f = await launchContextFixture() })

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  if (f && info.status !== info.expectedStatus && !f.page.isClosed()) {
    await f.page.screenshot({ path: info.outputPath('pi-failure.png') })
      .then(() => info.attach('pi-failure', { path: info.outputPath('pi-failure.png'), contentType: 'image/png' }))
      .catch(() => undefined)
  }
  if (f) await f.close()
})

interface RecordedPrompt { panelId: string; text: string; images: number }

/** Stand in for Pi in main: sessions "start", prompts are recorded. With
 *  `models`, `coding:listModels` returns one model, which is what enables the
 *  existing-chat composer (`useCodingChat` selects `available[0]`). */
async function interceptPi(options: { models?: boolean } = {}): Promise<void> {
  await openPiGate(f.app)
  await f.app.evaluate(({ ipcMain }, withModels) => {
    const g = globalThis as unknown as { __cateE2EPrompts: RecordedPrompt[] }
    g.__cateE2EPrompts = []
    const replace = (channel: string, handler: (...args: unknown[]) => unknown): void => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, ...args) => handler(...args))
    }
    replace('coding:create', () => ({ ok: true }))
    replace('coding:prompt', (panelId, text, images) => { g.__cateE2EPrompts.push({ panelId: panelId as string, text: text as string, images: Array.isArray(images) ? images.length : 0 }) })
    replace('coding:setAutoCompaction', () => undefined)
    replace('coding:setThinkingLevel', () => undefined)
    replace('coding:getCommands', () => [])
    replace('coding:getState', () => ({}))
    replace('coding:getSessionStats', () => null)
    replace('coding:stop', () => ({ steering: [], followUp: [] }))
    replace('coding:dispose', () => undefined)
    replace('coding:listModels', () => (withModels ? [{ provider: 'scroll-fixture', id: 'fx', label: 'fx' }] : []))
  }, options.models === true)
}

async function recordedPrompts(): Promise<RecordedPrompt[]> {
  return f.app.evaluate(() => (globalThis as unknown as { __cateE2EPrompts: RecordedPrompt[] }).__cateE2EPrompts)
}

async function openPiPanel(): Promise<{ panelId: string; nodeId: string }> {
  const panelId = await f.page.evaluate((point) => window.__cateE2E!.createCateAgent(point), { x: 700, y: 620 })
  const nodeId = await nodeIdOf(f.page, panelId)
  await bringNodeIntoView(f.page, nodeId, { x: 360, y: 150 })
  await waitForFirstPaint(f.page, `[data-panel-host="${panelId}"] textarea`)
  return { panelId, nodeId }
}

/** Select a card and copy its reference; then bring the Pi panel back into
 *  view (showing the board moves the canvas) and focus its composer. */
async function copyCard(title: string, pi: { panelId: string; nodeId: string }): Promise<{ cardId: string; token: string; envelope: unknown }> {
  const created = await f.create('Plan')
  const card = await f.add(created.id, title)
  const { panelId } = await f.showPanel()
  await focusPanel(f.page, panelId)
  await f.boardPanel().getByRole('button', { name: title, exact: true }).click()
  const record = await pressAndCapture(f.page, copyChord())
  const flavors = await clipboardFlavors(f.app)
  expect(flavors.text).toBe(`@context[card:${card.id} "${title}"]`)
  await bringNodeIntoView(f.page, pi.nodeId, { x: 360, y: 150 })
  await focusPanel(f.page, pi.panelId)
  return { cardId: card.id, token: flavors.text, envelope: record.envelope }
}

// The message box, not a suggested-reply field above it.
const composer = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"] textarea:not([aria-label^="Reply "])`).first()
const chips = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"] [data-testid="context-chip"]`)
const pills = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"] [data-testid="context-pill"]`)
const thread = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"] [data-pi-transcript]`)

test('T-E-037 a pasted card reference appears only as a removable chip in a new chat', async () => {
  await interceptPi()
  const pi = await openPiPanel()
  await copyCard('Paste card', pi)
  const box = composer(pi.panelId)
  const chip = chips(pi.panelId).first()

  await test.step('paste into a draft and see a chip above the untouched text', async () => {
    await box.fill('Look at this')
    await pasteFromClipboard(f.app, f.page)
    await expect(chips(pi.panelId)).toHaveCount(1)
    await expect(box).toHaveValue('Look at this')
    await expect(chip).toHaveAttribute('data-attached', 'true')
    await expect(chip.locator('.ctx-kind')).toHaveText('card')
    await expect(chip.locator('.ctx-label')).toHaveText('Paste card')
    await expect(chip.locator('.ctx-icon')).toHaveAttribute('data-panel', 'kanban')
    const style = await chip.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const computed = getComputedStyle(element)
      return { height: rect.height, padding: computed.padding, radius: computed.borderRadius, fill: computed.backgroundColor }
    })
    expect(Math.round(style.height)).toBe(17)
    expect(style.padding).toBe('2px 6px 2px 4px')
    expect(style.radius).toBe('6px')
    expect(style.fill).not.toBe('rgba(0, 0, 0, 0)')
  })

  await test.step('paste the same reference again and see one chip', async () => {
    await pasteFromClipboard(f.app, f.page)
    await expect(box).toHaveValue('Look at this')
    await expect(chips(pi.panelId)).toHaveCount(1)
  })

  await test.step('remove the chip and keep the draft text', async () => {
    await chip.getByRole('button', { name: 'Remove context' }).click()
    await expect(chips(pi.panelId)).toHaveCount(0)
    await expect(box).toHaveValue('Look at this')
  })
})

test('T-E-038 sending a pasted reference carries its capture and a token entered without a payload sends as text only', async () => {
  await interceptPi()
  const pi = await openPiPanel()
  const { cardId, token, envelope } = await copyCard('Send card', pi)

  await test.step('send a draft and its pasted chip', async () => {
    await composer(pi.panelId).fill('What blocks this?')
    await pasteFromClipboard(f.app, f.page)
    await expect(chips(pi.panelId)).toHaveCount(1)
    await composer(pi.panelId).press('Enter')
  })

  await expect.poll(async () => (await recordedPrompts()).length, { timeout: 10_000 }).toBe(1)
  const [prompt] = await recordedPrompts()
  const typed = `What blocks this? ${token}`
  expect(prompt.text.startsWith(`${typed}\n\n<cate-context ref="card:${cardId}" capturedAt="`)).toBe(true)
  expect(prompt.text).toContain(`Context: what the user had selected in ${BRAND.name} when they pressed the capture key (captured `)
  expect(prompt.text.endsWith('\n</cate-context>')).toBe(true)
  const lines = prompt.text.split('\n')
  expect(JSON.parse(lines[lines.length - 2])).toEqual(envelope)
  expect(prompt.images).toBe(0)

  // The thread holds the same prompted text (what a reload would replay).
  const chatId = await f.page.evaluate((id) => window.__cateE2E!.activeCateAgentChatId(id), pi.panelId)
  expect(chatId).toBeTruthy()
  await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.cateAgentChatMessages(id).filter((message) => message.type === 'user').map((message) => (message as { text: string }).text), chatId!)).toEqual([prompt.text])

  // A token with no payload behind it (typed by hand) is sent as text only —
  // from a second new-chat composer (the first panel now shows its chat).
  await test.step('send a token without a capture from another new chat', async () => {
    const second = await openPiPanel()
    await focusPanel(f.page, second.panelId)
    const orphan = '@context[card:k-orphan "Nine"]'
    await composer(second.panelId).fill(`see ${orphan}`)
    await expect(chips(second.panelId)).toHaveCount(1)
    await expect(chips(second.panelId).first()).toHaveAttribute('data-attached', 'false')
    await expect(chips(second.panelId).first().locator('.ctx-label')).toHaveText('Nine · sends as text')
    await composer(second.panelId).press('Enter')
    await expect.poll(async () => (await recordedPrompts()).length, { timeout: 10_000 }).toBe(2)
    expect((await recordedPrompts())[1].text).toBe(`see ${orphan}`)
    await expect(pills(second.panelId)).toHaveCount(1)
    await expect(pills(second.panelId).first()).toHaveAttribute('data-attached', 'false')
    await expect(pills(second.panelId).first().locator('.ctx-kind')).toHaveText('text only')
  })
})

test('T-E-001 a reference pasted into an ongoing chat attaches to the focused message or reply field',
  { annotation: { type: 'plan', description: 'smart-agent-replies' } },
  async () => {
    await interceptPi({ models: true })
    const pi = await openPiPanel()
    const { cardId, token, envelope } = await copyCard('Ongoing card', pi)
    const host = f.page.locator(`[data-panel-host="${pi.panelId}"]`)
    const cards = host.locator('[data-reply-card]')
    const mainChips = host.getByTestId('composer-chips').getByTestId('context-chip')
    const box = composer(pi.panelId)
    const send = host.getByRole('button', { name: 'Send', exact: true })
    const passage = 'First passage to quote.'

    await test.step('Start an ongoing chat with a passage that can be quoted', async () => {
      await box.fill('First message')
      await box.press('Enter')
      await expect.poll(async () => (await recordedPrompts()).length).toBe(1)
      await expect(box).toBeEnabled()
      await f.page.evaluate(({ panelId, passage }) => {
        const app = window.__cateE2E!
        const id = app.activeCateAgentChatId(panelId)!
        app.setCateAgentChatMessages(id, [
          ...app.cateAgentChatMessages(id),
          { id: 'answer', type: 'assistant', text: passage, streaming: false },
        ])
      }, { panelId: pi.panelId, passage })
    })

    await test.step('Paste into the main message field and remove the pill', async () => {
      await box.fill('and now')
      await pasteFromClipboard(f.app, f.page)
      await expect(mainChips).toHaveCount(1)
      await expect(mainChips.first().locator('.ctx-label')).toHaveText('Ongoing card')
      await expect(cards).toHaveCount(0)
      await expect(box).toBeFocused()
      await expect(box).toHaveValue('and now')
      await mainChips.first().getByRole('button', { name: 'Remove context' }).click()
      await expect(mainChips).toHaveCount(0)
      await expect(box).toHaveValue('and now')
    })

    await test.step('Quote a passage and paste into its reply field', async () => {
      const bounds = await thread(pi.panelId).getByText(passage, { exact: true }).evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return range.getBoundingClientRect().toJSON()
      })
      const y = bounds.top + bounds.height / 2
      await dragMouse(f.page, { x: bounds.left + 1, y }, { x: bounds.right - 1, y })
      await f.page.getByRole('toolbar').getByRole('button', { name: 'Reply', exact: true }).click()
      const draft = f.page.getByRole('toolbar').getByPlaceholder('Add your reply')
      await expect(draft).toBeFocused()
      await draft.fill('Check the totals')
      await f.page.getByRole('button', { name: 'Add to replies' }).click()
      const reply = host.getByRole('textbox', { name: 'Reply 1' })
      await expect(reply).toBeFocused()
      await pasteFromClipboard(f.app, f.page)
      await expect(cards).toHaveCount(1)
      await expect(cards.first().getByTestId('context-chip').locator('.ctx-label')).toHaveText('Ongoing card')
      await expect(reply).toBeFocused()
      await expect(reply).toHaveValue('Check the totals')
      await expect(mainChips).toHaveCount(0)
      await expect(box).toHaveValue('and now')
      await expect(send).toHaveText('Send 1 reply')
    })

    await test.step('Switch back to the main field and paste without creating another reply', async () => {
      await box.click()
      await pasteFromClipboard(f.app, f.page)
      await expect(mainChips).toHaveCount(1)
      await expect(box).toBeFocused()
      await expect(cards).toHaveCount(1)
      await expect(cards.first().getByTestId('context-chip')).toHaveCount(1)
      await mainChips.first().getByRole('button', { name: 'Remove context' }).click()
    })

    await test.step('Send the quoted reply, its context, and the main draft together', async () => {
      await send.click()
      await expect.poll(async () => (await recordedPrompts()).length).toBe(2)
      const [first, prompt] = await recordedPrompts()
      expect(prompt.panelId).toBe(first.panelId)
      // The main draft follows the reply under a "General comments" heading (replyCards.ts encodeReplies).
      expect(prompt.text).toContain(`> ${passage}\n\nCheck the totals\n\n${token}\n\n---\n\n## General comments\n\nand now\n\n<cate-context ref="card:${cardId}" capturedAt="`)
      expect(prompt.text.match(/<cate-context /g)).toHaveLength(1)
      expect(JSON.parse(prompt.text.split('\n').at(-2)!)).toEqual(envelope)
      await expect(cards).toHaveCount(0)
      await expect(box).toHaveValue('')
      await expect(thread(pi.panelId)).toContainText('Check the totals')
      await expect(thread(pi.panelId)).not.toContainText('cate-context')
    })
  })

test('T-E-039 the sent message shows a pill and no framing line or JSON — live, and again after the chat is reloaded from its session file; the chat title is the typed text with the reference read as its label', async () => {
  await interceptPi()
  const pi = await openPiPanel()
  const { cardId, token } = await copyCard('Pill card', pi)
  // The chat title is the typed text with the reference read as its label (REQ-038 AC3,
  // as changed by Video support B on 2026-11-16). It is under 60 characters, so the app's
  // cut at 60 does not apply.
  const typed = `Explain ${token}`
  const title = 'Explain Pill card'
  expect(title.length).toBeLessThan(60)

  const assertPill = async (): Promise<void> => {
    await expect(pills(pi.panelId)).toHaveCount(1)
    const pill = pills(pi.panelId).first()
    await expect(pill).toHaveAttribute('data-attached', 'true')
    await expect(pill).toHaveAttribute('data-ref', `card:${cardId}`)
    await expect(pill.locator('.ctx-kind')).toHaveText('card')
    await expect(pill.locator('.ctx-label')).toHaveText('Pill card')
    const text = (await thread(pi.panelId).textContent()) ?? ''
    expect(text).toContain('Explain ')
    expect(text).not.toContain('cate-context')
    expect(text).not.toContain(`Format: ${BRAND.name} context capture`)
    expect(text).not.toContain('"capturedAt"')
    expect(text).not.toContain(token)
    const box = await pill.evaluate((element) => {
      const style = getComputedStyle(element)
      return { height: element.getBoundingClientRect().height, padding: style.padding, radius: style.borderRadius, cursor: style.cursor, border: style.borderStyle }
    })
    expect(Math.round(box.height)).toBe(20)
    expect(box.padding).toBe('0px 7px 0px 5px')
    expect(box.radius).toBe('6px')
    expect(box.cursor).toBe('default')
    expect(box.border).toBe('solid')
    // Hover: the C-12 tooltip with "Context attached", the time and the breadcrumb.
    await pill.hover()
    const tooltip = f.page.getByTestId('context-pill-tooltip')
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toContainText('Context attached')
    await expect(tooltip).toContainText(/captured \d\d:\d\d:\d\d/)
    await expect(tooltip.getByTestId('context-pill-breadcrumb')).toContainText('Pill card')
    expect(await tooltip.evaluate((element) => getComputedStyle(element).width)).toBe('300px')
    await f.page.mouse.move(5, 5)
    await expect(tooltip).toHaveCount(0)
  }

  const prompt = await test.step('the person sends a pasted reference: the thread shows a pill and no block', async () => {
    await composer(pi.panelId).click()
    await composer(pi.panelId).type('Explain ')
    await pasteFromClipboard(f.app, f.page)
    await composer(pi.panelId).press('Enter')
    await expect.poll(async () => (await recordedPrompts()).length, { timeout: 10_000 }).toBe(1)
    await assertPill()
    return (await recordedPrompts())[0]
  })

  await test.step('the person presses Copy message: the typed text is copied, with no block (REQ-037 AC5)', async () => {
    await f.page.locator(`[data-panel-host="${pi.panelId}"] [aria-label="Copy message"]`).first().click()
    await expect.poll(async () => (await clipboardFlavors(f.app)).text).toBe(typed)
  })

  const chatId = await test.step('the chat is reloaded from its session file: the same pill, no block', async () => {
    // The chat's Pi session file (written in Pi's format with the prompted
    // text) is loaded through ensureDirectChatSession → loadSessionTranscript.
    const id = (await f.page.evaluate((panelId) => window.__cateE2E!.activeCateAgentChatId(panelId), pi.panelId))!
    const sessionDir = path.join(f.workspace, '.cooperate', 'agent', 'sessions', 'e2e')
    mkdirSync(sessionDir, { recursive: true })
    const sessionFile = path.join(sessionDir, 'context-pill.jsonl')
    writeFileSync(sessionFile, [
      JSON.stringify({ type: 'session', id: 'context-pill', cwd: f.workspace, timestamp: '2026-09-22T10:00:00Z' }),
      JSON.stringify({ type: 'message', id: 'e-1', timestamp: '2026-09-22T10:00:01Z', message: { role: 'user', content: [{ type: 'text', text: prompt.text }] } }),
      JSON.stringify({ type: 'message', id: 'e-2', timestamp: '2026-09-22T10:00:02Z', message: { role: 'assistant', content: [{ type: 'text', text: 'It blocks nothing.' }], stopReason: 'stop' } }),
    ].join('\n') + '\n')
    await f.page.evaluate(({ chat, file }) => window.__cateE2E!.cateAgentSetSessionFile(chat, file), { chat: id, file: sessionFile })
    const reloaded = await f.page.evaluate((chat) => window.__cateE2E!.cateAgentReopenChat(chat), id)
    expect(reloaded).toBe(2)
    const messages = await f.page.evaluate((chat) => window.__cateE2E!.cateAgentChatMessages(chat), id) as CodingMessage[]
    expect(messages.map((message) => message.type)).toEqual(['user', 'assistant'])
    expect((messages[0] as { text: string }).text).toBe(prompt.text)
    await assertPill()
    await expect(f.page.locator(`[data-panel-host="${pi.panelId}"]`)).toContainText('It blocks nothing.')
    return id
  })

  await test.step('the chat title is the typed text with the reference as its label, never the raw token, the framing line or JSON (REQ-038)', async () => {
    const shown = await f.page.evaluate((chat) => window.__cateE2E!.cateAgentChatTitle(chat), chatId)
    expect(shown).toBe(title)
    expect(shown).not.toContain('@context[')
    expect(shown).not.toContain('cate-context')
  })
})
