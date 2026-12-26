// NO-TRACE: Regression for extension updates disappearing from Quick Chat.
import { test, expect } from '@playwright/test'
import { appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { installFauxResponder } from './fixtures/faux-pi'
import { cateJson, closePanels, extensionPanels, extensionList, installCard, installFixture, launchExtensionFixture, type ExtensionFixture } from './fixtures/extensions'
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'

let f: ExtensionFixture

test.afterEach(async () => { await f?.close() })

test('AUX-quick-chat-cards a document quick chat can update an installed extension and open a written file', {
  annotation: [
    { type: 'requirement', description: 'REQ-011: The quick chat shall offer the replacement decision for an extension update.' },
    { type: 'requirement', description: 'REQ-009: The quick chat shall open a document from its answer card.' },
  ],
}, async () => {
  f = await launchExtensionFixture()
  const folder = await installFixture(f, 'notes-fixture')
  const item = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Launch')).item.id
  await closePanels(f.page, ...await extensionPanels(f.page))
  appendFileSync(path.join(folder, 'main.jsx'), '\n// Second version\n')
  const note = path.join(f.workspace, 'Orbit.md')
  writeFileSync(note, '# Orbit')
  await installFauxResponder(f, `ctx => {
    const n = ctx.messages.filter(m => m.role === 'toolResult').length
    if (!n) return fauxAssistantMessage([fauxToolCall('write', {path:'Brief.md',content:'# Launch plan'}, {id:'brief'})])
    if (n === 1) return fauxAssistantMessage([fauxToolCall('extension_add', {folder:${JSON.stringify(folder)}}, {id:'update'})])
    // The replacement stays in Checking until the agent verifies it and reloads.
    if (JSON.stringify(ctx.messages).includes('The user approved:')) {
      const extension = 'notes-fixture'
      const item = ${JSON.stringify(item)}
      const checks = [
        ['extension_screenshot', { extension, item, width: 480 }],
        ['extension_screenshot', { extension, item, width: 960 }],
        ['extension_logs', { extension }],
        ['extension_reload', { extension }],
      ]
      if (checks[n - 2]) return fauxAssistantMessage([fauxToolCall(...checks[n - 2], {id:'check-' + n})])
    }
    return fauxAssistantMessage('Review the update.')
  }`)
  const { page } = f
  const chat = page.getByTestId('quick-chat-floating')

  await test.step('Ask from the document', async () => {
    const doc = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 150, y: 120 }), note)
    const node = await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), doc)
    await page.getByTestId(`canvas-node-${node}`).getByTestId('quick-chat-open').click()
    const input = chat.getByTestId('chat-composer-input')
    await input.fill('Write a brief and update Notes')
    await input.press('Enter')
    await expect(chat).toContainText('Review the update.', { timeout: E2E_TIMEOUT_30000_MS })
  })

  await test.step('Decline, then approve the update', async () => {
    const card = installCard(chat, 'notes-fixture')
    await expect(card).toHaveAttribute('data-install-card-state', 'replace')
    await card.getByTestId('extension-decline').click()
    await expect(card).toHaveAttribute('data-install-card-state', 'not-replaced')
    await card.getByTestId('extension-approve').click()
    await expect.poll(async () => (await extensionList(f)).find(row => row.id === 'notes-fixture')?.version,
      { timeout: E2E_TIMEOUT_30000_MS }).toBe(2)
    await expect(chat.getByTestId('made-card').filter({ hasText: 'Notes Fixture' })).toHaveCount(1, { timeout: E2E_TIMEOUT_30000_MS })
  })

  await test.step('Open the written brief', async () => {
    await chat.getByTestId('made-card').filter({ hasText: 'Brief.md' }).click()
    await expect.poll(() => page.getByTestId('ghost-candidate').count()).toBeGreaterThan(0)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('markdown-preview').filter({ hasText: 'Launch plan' })).toBeVisible()
  })
})
