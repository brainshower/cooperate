// External tools — the Ask first card, approval scope, review overlay and edited arguments — Phase 21a and Phase 21b (REQ-021–REQ-024, REQ-031)
// Test Plan: external-tools §4.4.5–§4.4.8 and §4.5.4
// Gmail is a loopback stand-in. The only model is the faux provider.

import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, saveLocalTool, startFakeHttpMcp, test as base } from './fixtures/mcp-servers'

const test = base.extend<{ mail: Awaited<ReturnType<typeof startFakeHttpMcp>> }>({
  mail: async ({ toolsApp }, runFixture) => {
    const server = await startFakeHttpMcp({ tools: [{ name: 'send_email', inputSchema: {
      type: 'object', properties: { to: { type: 'string', format: 'email' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body'],
    } }] })
    try {
      await saveLocalTool(toolsApp.page, server.url, 'gmail', 'Gmail')
      await installFauxResponder(toolsApp, `context => {
        const last = context.messages.findLastIndex(item => item.role === 'user')
        const prompt = context.messages[last]?.content?.[0]?.text ?? ''
        const results = context.messages.slice(last).filter(item => item.role === 'toolResult')
        if (prompt === 'Send a batch' && !results.length) {
          return fauxAssistantMessage(Array.from({ length: 5 }, (_, index) => fauxToolCall('gmail_send_email', {
            to: 'recipient-' + (index + 1) + '@example.invalid', subject: 'Fixture batch', body: 'Original body',
          })))
        }
        if (prompt === 'Send a batch') return fauxAssistantMessage('The fixture replied.')
        const limit = prompt.includes('Twice') ? 2 : 1
        if (results.length < limit) return fauxAssistantMessage([fauxToolCall('gmail_send_email', {
          to: 'fixture@example.invalid', subject: 'Fixture subject', body: 'Original body',
        })])
        return fauxAssistantMessage(results.at(-1).content[0].text.includes('DECLINED') ? 'I continued without sending.' : 'The fixture replied.')
      }`)
      await runFixture(server)
    } finally { await server.close() }
  },
})

test('T-E-21a.4.04 shows the waiting card, its three answers and the window’s Needs you state', async ({ toolsApp, mail }) => {
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Send a fixture message')
  const card = chat.surface.locator('[data-tool-approval]')
  await expect(card.getByRole('heading', { name: 'Send this email with Gmail?' })).toBeVisible()
  await expect(card.getByText(/fixture@example.invalid.*Fixture subject/)).toBeVisible()
  await expect(card.getByRole('button')).toHaveText(['Review…', 'Allow this once', "Don't send"])
  const node = chat.surface.locator('xpath=ancestor::*[@data-node-id][1]')
  await expect(node.locator('[data-panel-needs-input]')).toBeVisible()
  // The needs-input glow is drawn beside the node (CanvasNode's data-glow-for).
  const nodeId = await toolsApp.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), chat.panelId)
  await expect.poll(() => toolsApp.page.locator(`[data-glow-for="${nodeId}"]`).evaluate(el => (el as HTMLElement).style.boxShadow)).toContain('var(--status-needs-input)')
  await expect(toolsApp.page.getByRole('dialog', { name: 'Review external tool action' })).toHaveCount(0)
  expect(mail.calls).toHaveLength(0)
})

test('T-E-21a.4.05 Don’t send clears the waiting card, leaves a not sent row, and tells the agent', async ({ toolsApp, mail }) => {
  await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Send a fixture message')
  const card = chat.surface.locator('[data-tool-approval]')
  await card.getByRole('button', { name: "Don't send" }).click()
  await expect(card).toHaveCount(0)
  await expect(chat.surface.getByText('not sent', { exact: true })).toBeVisible()
  await expect(chat.surface.getByText('I continued without sending.', { exact: true })).toBeVisible()
  expect(mail.calls).toHaveLength(0)
})

test('T-E-21a.4.06 Review opens over the chat in a window with tabs and no canvas', async ({ toolsApp, mail }) => {
  const { app, page } = toolsApp
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Send a fixture message')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
  })
  await page.evaluate(async id => {
    const harness = window.__cateE2E!
    await harness.movePanelToZone(id, 'center')
    for (const canvas of harness.panelIdsOfType('canvas')) await harness.closePanel(canvas)
    harness.focusPanel(id)
  }, chat.panelId)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
  await chat.surface.getByRole('button', { name: 'Review…' }).click()
  await expect(page.getByRole('dialog', { name: 'Review external tool action' })).toHaveAttribute('data-placement', 'overlay')
  expect(mail.calls).toHaveLength(0)
})

test('T-E-21a.4.07 allows later calls in this reply and asks again on a new prompt', async ({ toolsApp, mail }) => {
  const { page } = toolsApp
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Twice in this reply')
  const card = chat.surface.locator('[data-tool-approval]')
  await card.getByRole('button', { name: 'Review…' }).click()
  const review = page.getByRole('dialog', { name: 'Review external tool action' })
  await review.getByRole('button', { name: 'More answers' }).click()
  await review.getByRole('menuitem', { name: 'Allow for the rest of this request' }).click()
  await expect(chat.surface.getByText('The fixture replied.')).toBeVisible()
  expect(mail.calls).toHaveLength(2)
  const composer = chat.surface.locator('textarea').first()
  await composer.fill('New request')
  await composer.press('Enter')
  await expect(card.getByRole('button', { name: 'Review…' })).toBeVisible()
  expect(mail.calls).toHaveLength(2)
})

test('T-E-21a.4.08 sends the exact body edited in the Gmail review', async ({ toolsApp, mail }) => {
  await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const { page } = toolsApp
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Send a fixture message')
  const card = chat.surface.locator('[data-tool-approval]')
  await card.getByRole('button', { name: 'Review…' }).click()
  const review = page.getByRole('dialog', { name: 'Review external tool action' })
  const message = review.locator('[data-review-group="content"]')
  await message.getByRole('button', { name: 'Edit', exact: true }).click()
  await message.getByRole('textbox', { name: 'Body' }).fill('Edited in the review')
  await message.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(message.getByText('Edited by you', { exact: true })).toBeVisible()
  await review.getByRole('button', { name: "Exactly what's sent" }).click()
  await expect(review.locator('pre')).toContainText('Edited in the review')

  await review.getByRole('button', { name: 'Send with my edits' }).click()

  await expect(chat.surface.getByText('sent (with your edits)', { exact: true })).toBeVisible()
  expect(mail.calls).toEqual([{ name: 'send_email', args: { to: 'fixture@example.invalid', subject: 'Fixture subject', body: 'Edited in the review' } }])
})

test('T-E-21b.1.04 parallel sends share one review and only the four kept items go out', async ({ toolsApp, mail }) => {
  const { page } = toolsApp
  const chat = await startPiPanel(toolsApp, { x: 180, y: 160 }, 'Send a batch')
  const card = chat.surface.locator('[data-tool-approval]')
  const review = page.getByRole('dialog', { name: 'Review external tool action' })

  await test.step('Open the shared review for five recipients', async () => {
    await expect(card).toHaveCount(1)
    await expect(card.getByRole('heading', { name: 'Send 5 emails with Gmail?' })).toBeVisible()
    await expect(card.getByText('To 5 recipients')).toBeVisible()
    await card.getByRole('button', { name: 'Review…' }).click()
    await expect(review.getByText('Email 1 of 5')).toBeVisible()
  })

  await test.step('Compare calls and remove one send', async () => {
    await review.getByRole('button', { name: 'Previous call' }).click()
    await expect(review.getByText('Email 5 of 5')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(review.getByText('Email 1 of 5')).toBeVisible()
    await review.getByRole('button', { name: 'See all 5' }).click()
    await expect(review.getByRole('heading', { name: 'What differs' })).toBeVisible()
    await review.getByRole('button', { name: /recipient-5@example.invalid/ }).click()
    await review.getByRole('button', { name: "Don't send this one" }).click()
    await expect(review.getByRole('button', { name: "Don't send any" })).toBeVisible()
    await review.getByRole('button', { name: 'Allow all 4' }).click()
  })

  await expect(chat.surface.getByText('The fixture replied.')).toBeVisible()
  expect(mail.calls.map(call => call.args.to).sort()).toEqual([
    'recipient-1@example.invalid', 'recipient-2@example.invalid', 'recipient-3@example.invalid', 'recipient-4@example.invalid',
  ])
})
