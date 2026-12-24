// External tools — the registered agent action, live setting changes and rejection of stale calls — Phase 21a (REQ-017–REQ-020)
// Test Plan: external-tools §4.4.1–§4.4.4
// The agent runs the faux provider and calls only the shared loopback server fixture.

import type { Locator } from '@playwright/test'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, openExternalTools, saveLocalTool, startFakeHttpMcp, test } from './fixtures/mcp-servers'

async function send(surface: Locator, prompt: string) {
  const composer = surface.locator('textarea').first()
  await composer.fill(prompt)
  await composer.press('Enter')
}

const callSample = `context => {
  const previousUser = context.messages.findLastIndex(message => message.role === 'user')
  const results = context.messages.slice(previousUser).filter(message => message.role === 'toolResult')
  if (results.length === 0) return fauxAssistantMessage([fauxToolCall('sample_read_sample', { query: 'fixture payload' })])
  return fauxAssistantMessage(results.map(result => result.content.map(item => item.text ?? '').join('')).join('\\n'))
}`

test('T-E-21a.4.01 the agent calls a registered service action and receives its result', async ({ toolsApp }) => {
  await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  const server = await startFakeHttpMcp()
  try {
    await saveLocalTool(toolsApp.page, server.url)
    await installFauxResponder(toolsApp, callSample)

    const chat = await startPiPanel(toolsApp, { x: 160, y: 160 }, 'Read one sample')

    await expect(chat.surface.getByText('Sample · read sample', { exact: true })).toBeVisible()
    await expect(chat.surface.getByText('{"query":"fixture payload"}', { exact: true })).toBeVisible()
    expect(server.calls).toEqual([{ name: 'read_sample', args: { query: 'fixture payload' } }])
  } finally { await server.close() }
})

test('T-E-21a.4.02 changing the setting to Ask first affects the next call in the same chat', async ({ toolsApp }) => {
  const { page } = toolsApp
  const server = await startFakeHttpMcp()
  try {
    await saveLocalTool(page, server.url)
    await installFauxResponder(toolsApp, callSample)
    const chat = await startPiPanel(toolsApp, { x: 160, y: 160 }, 'Read before the change')
    await expect(chat.surface.getByText('{"query":"fixture payload"}', { exact: true })).toBeVisible()
    await openExternalTools(page)
    await page.getByRole('button', { name: /^Sample/ }).click()
    await page.getByRole('group', { name: 'read_sample' }).getByRole('button', { name: 'Ask first', exact: true }).click()
    await expect(page.getByRole('group', { name: 'read_sample' }).getByRole('button', { name: 'Ask first', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await focusPanel(toolsApp, chat.panelId)

    await send(chat.surface, 'Read after the change')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('button', { name: 'Review…' })).toBeVisible()
    expect(server.calls).toHaveLength(1)
    await card.getByRole('button', { name: 'Allow this once' }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(() => server.calls.length).toBe(2)
  } finally { await server.close() }
})

test('T-E-21a.4.03 removing a tool mid-turn refuses the pending turn’s call and removes it from the next prompt', async ({ toolsApp }) => {
  const { page } = toolsApp
  const server = await startFakeHttpMcp()
  try {
    await saveLocalTool(page, server.url)
    await installFauxResponder(toolsApp, `context => {
      const last = context.messages.findLastIndex(message => message.role === 'user')
      const prompt = context.messages[last]?.content?.[0]?.text ?? ''
      const results = context.messages.slice(last).filter(item => item.role === 'toolResult')
      if (prompt.includes('Inventory')) return fauxAssistantMessage(getCurrentTools(context.messages).some(t => t.name === 'sample_read_sample') ? 'Still offered' : 'No longer offered')
      if (results.length === 0) return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Continue with the sample?' }] })])
      if (results.length === 1) return fauxAssistantMessage([fauxToolCall('sample_read_sample', {})])
      return fauxAssistantMessage(results.at(-1).content[0].text)
    }`)
    const chat = await startPiPanel(toolsApp, { x: 160, y: 160 }, 'Wait, then try the sample')
    const question = page.locator('[data-question-slideout]')
    await expect(question.getByText('Continue with the sample?')).toBeVisible()
    await page.evaluate(() => window.electronAPI.externalTools.remove('sample'))
    await question.getByRole('textbox').fill('Continue')
    await question.getByRole('button', { name: 'Send', exact: true }).click()

    // REQ-019 AC3: a removed tool is refused as unknown, with this sentence for the agent.
    await expect(chat.surface.getByText(/UNKNOWN_TOOL: This tool was removed\./)).toBeVisible()
    expect(server.calls).toHaveLength(0)
    await send(chat.surface, 'Inventory now')
    await expect(chat.surface.getByText('No longer offered', { exact: true })).toBeVisible()
  } finally { await server.close() }
})
