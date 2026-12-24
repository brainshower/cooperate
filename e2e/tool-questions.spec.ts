// External tools — automatic tool questions and the answer sent to the service — Phase 21b (REQ-036, REQ-039)
// Test Plan: external-tools §4.7.2
// The fake service asks over MCP while a real terminal or a faux-model chat waits for the call.

import { cate, readyActorTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, saveLocalTool, startFakeHttpMcp, test as base } from './fixtures/mcp-servers'
import { relationChord } from './fixtures/show-related'

const test = base.extend<{ questionService: { answers: { action: string; content?: Record<string, unknown> }[] } }>({
  questionService: async ({ toolsApp }, runFixture) => {
    const answers: { action: string; content?: Record<string, unknown> }[] = []
    const server = await startFakeHttpMcp({
      tools: [{ name: 'read_sample', title: 'Read a sample issue', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
      async onCall(server, _params, requestId) {
        const answer = await server.elicitInput({
          message: 'Choose the issue project.',
          requestedSchema: {
            type: 'object',
            properties: { project: { type: 'string', title: 'Project', enum: ['Product', 'Documentation'] } },
            required: ['project'],
          },
        }, { relatedRequestId: requestId })
        answers.push(answer)
        return { content: [{ type: 'text', text: answer.action === 'accept' ? 'Fixture answer received.' : 'Fixture answer declined.' }],
          isError: answer.action !== 'accept' }
      },
    })
    try {
      await saveLocalTool(toolsApp.page, server.url, 'issue', 'Issue Finder')
      await runFixture({ answers })
    } finally { await server.close() }
  },
})

test('T-E-21b.3.02 a tool question opens automatically, holds the line and sends the selected answer', async ({ toolsApp, questionService }) => {
  const { page } = toolsApp
  const terminal = await readyActorTerminal(page, { x: 130, y: 90 })
  await page.keyboard.press(relationChord)
  const call = runInCateTerminal(page, terminal, cate('tool', 'call', 'issue', 'read_sample', '--json', '{}'), 45_000)
  void call.catch(() => {})
  const dialog = page.getByRole('dialog', { name: 'External tool question' })

  await expect(dialog.getByText('Issue Finder is asking', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/While running “Read a sample issue” for .+\. Your answer goes to Issue Finder\./)).toBeVisible()
  await expect(page.locator('[data-tool-id="issue"]')).toHaveAttribute('data-tool-state', 'waiting-question')
  await expect(page.locator('[data-tool-line]')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Send' })).toBeDisabled()

  await dialog.getByRole('radio', { name: 'Documentation' }).click()
  await dialog.getByRole('button', { name: 'Send' }).click()

  expect((await call).code).toBe(0)
  expect(questionService.answers).toEqual([expect.objectContaining({ action: 'accept', content: { project: 'Documentation' } })])
  await expect(dialog).toHaveCount(0)
})

test('T-E-21b.3.03 declining a tool question tells the service and shows a muted outcome in the chat', async ({ toolsApp, questionService }) => {
  await toolsApp.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(toolsApp, `context => context.messages.some(message => message.role === 'toolResult')
    ? fauxAssistantMessage('The fixture finished.')
    : fauxAssistantMessage([fauxToolCall('issue_read_sample', {})])`)
  const chat = await startPiPanel(toolsApp, { x: 110, y: 100 }, 'Find a sample issue')
  const { page } = toolsApp
  const dialog = page.getByRole('dialog', { name: 'External tool question' })

  await expect(dialog.getByText('Issue Finder is asking', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Decline', exact: true }).click()

  await expect(chat.surface.getByText('The fixture finished.')).toBeVisible()
  const row = chat.surface.locator('[data-external-tool-row="issue"]')
  await expect(row.getByText("You declined Issue Finder's question.", { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Open in External tools' })).toHaveCount(0)
  expect(questionService.answers).toEqual([expect.objectContaining({ action: 'decline' })])
})
