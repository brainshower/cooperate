// External tools — calling and reviewing from a terminal — Phase 21b (REQ-028–REQ-030)
// Test Plan: external-tools §4.5
// Each test starts a real off-screen terminal and uses a loopback tool server.

import { cate, readyActorTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { expect, saveLocalTool, startFakeHttpMcp, test as base } from './fixtures/mcp-servers'

const test = base.extend<{ terminalTools: { nodeId: string } }>({
  terminalTools: async ({ toolsApp }, runFixture) => {
    const tool = await startFakeHttpMcp({
      tools: [
        { name: 'read_sample', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
        { name: 'send_email', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
      ],
    })
    try {
      await saveLocalTool(toolsApp.page, tool.url, 'gmail', 'Gmail')
      const nodeId = await readyActorTerminal(toolsApp.page, { x: 120, y: 120 })
      await toolsApp.page.evaluate(id => {
        const harness = window.__cateE2E!
        harness.setSidebarHidden('left', true)
        harness.resetViewport()
        harness.moveNode(id, { x: 120, y: 110 })
        harness.resizeNode(id, { width: 580, height: 410 })
      }, nodeId)
      await runFixture({ nodeId })
    } finally {
      await tool.close()
    }
  },
})

test('T-E-21b.1.01 a terminal lists, describes and calls a tool until Control is disabled', async ({ toolsApp, terminalTools }) => {
  const { page } = toolsApp
  const { nodeId } = terminalTools

  await test.step('Inspect the tool and call its read action', async () => {
    const list = await runInCateTerminal(page, nodeId, cate('tool', 'list'))
    expect(list.code).toBe(0)
    expect(list.output).toContain('Gmail (gmail) · connected')
    const describe = await runInCateTerminal(page, nodeId, cate('tool', 'describe', 'gmail'))
    expect(describe.code).toBe(0)
    expect(describe.output).toContain('read_sample · on · reads')
    const result = await runInCateTerminal(page, nodeId, cate('tool', 'call', 'gmail', 'read_sample', '--json', '{"sample":"CLI_OK"}'))
    expect(result.code).toBe(0)
    expect(result.output).toContain('CLI_OK')
  })

  await test.step('Disable External tools Control and retry the call', async () => {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'terminal-agents' }))
    const control = page.locator('[data-cli-permission="cliToolsControlEnabled"]')
    await expect(control).toHaveAttribute('data-cli-permission-checked', 'true')
    await control.click()
    await expect(control).toHaveAttribute('data-cli-permission-checked', 'false')
    await page.evaluate(() => window.__cateE2E!.closeSettings())

    const result = await runInCateTerminal(page, nodeId, cate('tool', 'call', 'gmail', 'read_sample', '--json', '{}'))
    expect(result.code).toBe(2)
    expect(result.output).toContain('cli-tools-control-disabled')
  })
})

test('T-E-21b.1.02 a waiting terminal presents a review beside its window and continues after Allow', async ({ toolsApp, terminalTools }) => {
  const { page } = toolsApp
  const { nodeId } = terminalTools
  const node = page.locator(`[data-node-id="${nodeId}"]`)
  const review = page.getByRole('dialog', { name: 'Review external tool action' })

  // Start the shell command without awaiting its result, since it waits for the review.
  const pending = runInCateTerminal(page, nodeId, cate('tool', 'call', 'gmail', 'send_email', '--json', '{"to":"sample@example.invalid"}'), 45_000)
  void pending.catch(() => {})
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalText(id), nodeId))
    .toContain('Waiting for approval in')
  await expect(review).toHaveCount(0)

  await node.locator('[data-window-title] [data-panel-needs-input]').click()
  await expect(review).toHaveAttribute('data-placement', 'outside')
  await expect(review.getByText('Claude Code wants to send an email', { exact: true })).toBeVisible()
  await review.getByRole('button', { name: 'Allow', exact: true }).click()

  expect(await pending).toMatchObject({ code: 0, output: expect.stringContaining('sample@example.invalid') })
})

test('T-E-21b.1.03 the terminal receives exit 2 and the refusal reason when the user chooses Don’t send', async ({ toolsApp, terminalTools }) => {
  const { page } = toolsApp
  const { nodeId } = terminalTools
  const pending = runInCateTerminal(page, nodeId, cate('tool', 'call', 'gmail', 'send_email', '--json', '{}'), 45_000)
  void pending.catch(() => {})

  await page.locator(`[data-node-id="${nodeId}"]`).locator('[data-window-title] [data-panel-needs-input]').click()
  await page.getByRole('dialog', { name: 'Review external tool action' }).getByRole('button', { name: "Don't send", exact: true }).click()

  expect(await pending).toMatchObject({ code: 2, output: expect.stringMatching(/Gmail refused 1 send:\s+not allowed by you\./) })
})
