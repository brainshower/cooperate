// External tools — canvas badges for terminal and embedded agent scripts — Phase 21b (REQ-021, REQ-033, REQ-034, REQ-035, REQ-036, REQ-037)
// Test Plan: external-tools §4.6
// Calls reach a loopback MCP service from a real off-screen terminal or a scripted-model chat.

import fs from 'node:fs/promises'
import path from 'node:path'
import { cate, readyActorTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { expect, saveLocalTool, startFakeHttpMcp, test as base } from './fixtures/mcp-servers'
import { relationChord } from './fixtures/show-related'

const test = base.extend<{ terminal: string; serviceName: string; zoomResponse: ReturnType<typeof Promise.withResolvers<void>> }>({
  serviceName: ['Gmail', { option: true }],
  zoomResponse: async ({}, runFixture) => { await runFixture(Promise.withResolvers<void>()) },
  terminal: async ({ toolsApp, serviceName, zoomResponse }, runFixture) => {
    const server = await startFakeHttpMcp({
      tools: [{ name: 'send_email', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } }],
      async onCall(_server, { arguments: args }) {
        if (args?.to === 'zoom@example.invalid') await zoomResponse.promise
        return { content: [{ type: 'text', text: 'Complete' }] }
      },
    })
    try {
      const { page } = toolsApp
      await saveLocalTool(page, server.url, 'gmail', serviceName)
      const terminal = await readyActorTerminal(page, { x: 130, y: 90 })
      await page.evaluate(node => {
        const harness = window.__cateE2E!
        harness.setSidebarHidden('left', true)
        harness.setZoom(1)
        harness.setViewport({ x: 0, y: 0 })
        harness.moveNode(node, { x: 130, y: 90 })
        harness.resizeNode(node, { width: 480, height: 380 })
      }, terminal)
      await runFixture(terminal)
    } finally {
      zoomResponse.resolve()
      await server.close()
    }
  },
})

const sendEmail = cate('tool', 'call', 'gmail', 'send_email', '--json', '{"to":"fixture@example.invalid"}')

test('T-E-21b.2.01 a pending badge sits beside the calling terminal or agent window only while activity is on', async ({ toolsApp, terminal }) => {
  const { page, workspace } = toolsApp
  const badge = page.getByRole('button', { name: 'Open Gmail request' })

  await test.step('Show and hide the badge beside a terminal call', async () => {
    const pending = runInCateTerminal(page, terminal, sendEmail, 45_000)
    void pending.catch(() => {})

    await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalText(id), terminal)).toContain('Waiting for approval')
    await expect(badge).toHaveCount(0)

    await page.keyboard.press(relationChord)
    await expect(badge).toBeVisible()
    await expect(badge).toHaveAttribute('data-tool-side', 'right')
    await expect(badge).toHaveAttribute('data-tool-state', 'waiting-approval')
    const panel = (await page.locator(`[data-node-id="${terminal}"]`).boundingBox())!
    const bounds = (await badge.boundingBox())!
    expect(bounds.x).toBeGreaterThan(panel.x + panel.width)
    expect(bounds.y).toBeLessThan(panel.y + panel.height)
    expect(bounds.y + bounds.height).toBeGreaterThan(panel.y)

    await page.keyboard.press(relationChord)
    await expect(badge).toHaveCount(0)
    await page.locator(`[data-node-id="${terminal}"] [data-window-title] [data-panel-needs-input]`).click()
    await page.getByRole('button', { name: "Don't send", exact: true }).click()
    expect((await pending).code).toBe(2)
  })

  await test.step('Show the badge beside an agent running a shell script', async () => {
    await fs.writeFile(path.join(workspace, 'send-sample.sh'), `${sendEmail}\n`)
    await installFauxResponder(toolsApp, `context => context.messages.some(message => message.role === 'toolResult')
      ? fauxAssistantMessage('The script finished.')
      : fauxAssistantMessage([fauxToolCall('bash', { command: 'sh ./send-sample.sh' })])`)
    const chat = await startPiPanel(toolsApp, { x: 95, y: 75 }, 'Run the sample script')
    const agentBadge = badge.and(page.locator(`[data-tool-badge="tool:gmail:${chat.actorId}"]`))
    const agentNode = await page.evaluate(({ panelId, terminal }) => {
      const harness = window.__cateE2E!
      const node = harness.nodeForPanel(panelId)!
      harness.setViewport({ x: 0, y: 0 })
      harness.moveNode(terminal, { x: -700, y: 90 })
      harness.moveNode(node, { x: 95, y: 75 })
      harness.resizeNode(node, { width: 460, height: 360 })
      return node
    }, { panelId: chat.panelId, terminal })

    await page.keyboard.press(relationChord)
    await expect(agentBadge).toHaveAttribute('data-tool-state', 'waiting-approval')
    const panel = (await page.locator(`[data-node-id="${agentNode}"]`).boundingBox())!
    const mark = (await agentBadge.boundingBox())!
    const gap = Math.max(mark.x - (panel.x + panel.width), panel.x - (mark.x + mark.width))
    expect(gap, 'badge sits outside the agent window').toBeGreaterThan(0)
    expect(mark.y, 'badge starts above the bottom of the agent window').toBeLessThan(panel.y + panel.height)
    expect(mark.y + mark.height, 'badge ends below the top of the agent window').toBeGreaterThan(panel.y)
    expect(gap / mark.width, 'the horizontal gap is about one badge width').toBeGreaterThanOrEqual(0.8)
    expect(gap / mark.width, 'the horizontal gap is about one badge width').toBeLessThanOrEqual(1.2)

    await page.keyboard.press(relationChord)
    await expect(agentBadge).toHaveCount(0)
    await page.keyboard.press(relationChord)
    await agentBadge.click()
    await page.getByRole('dialog', { name: 'Review external tool action' }).getByRole('button', { name: "Don't send", exact: true }).click()
    await expect(chat.surface.getByText('The script finished.')).toBeVisible()
  })
})

test('T-E-21b.2.03 clicking a glowing badge opens the review before any line is drawn', async ({ toolsApp, terminal }) => {
  const { page } = toolsApp
  const pending = runInCateTerminal(page, terminal, sendEmail, 45_000)
  void pending.catch(() => {})
  await page.keyboard.press(relationChord)
  const badge = page.getByRole('button', { name: 'Open Gmail request' })
  await expect(badge).toHaveAttribute('data-tool-state', 'waiting-approval')
  await expect(page.locator('[data-tool-line]')).toBeHidden()
  const review = page.getByRole('dialog', { name: 'Review external tool action' })
  await expect(review).toHaveCount(0)

  await badge.click()
  await expect(review).toBeVisible()
  await review.getByRole('button', { name: "Don't send", exact: true }).click()
  expect((await pending).code).toBe(2)
})

test.describe('A service with room for its route label', () => {
  // The longer service name widens the badge and the route enough for a label at 100%.
  test.use({ serviceName: 'Gmail Mail Service' })

  test('T-E-21b.2.02 zooming out keeps the badge at 48 pixels and drops the short route label', async ({ toolsApp, terminal, zoomResponse }) => {
    const { page } = toolsApp
    const badge = page.getByRole('button', { name: 'Open Gmail Mail Service request' })
    const label = page.locator('[data-tool-label]')
    // At minimum zoom a window on the left blocks that badge slot when the caller sits at the right edge.
    await page.evaluate(() => {
      const harness = window.__cateE2E!
      const blocker = harness.createEditor({ x: -870, y: 90 })
      harness.resizeNode(harness.nodeForPanel(blocker)!, { width: 350, height: 380 })
    })
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.cameraAnimating())).toBe(false)
    await page.evaluate(() => window.__cateE2E!.setViewport({ x: 0, y: 0 }))
    const pending = runInCateTerminal(page, terminal,
      cate('tool', 'call', 'gmail', 'send_email', '--json', '{"to":"zoom@example.invalid"}'), 45_000)
    void pending.catch(() => {})

    await test.step('Approve the call and see its label at 100%', async () => {
      await page.keyboard.press(relationChord)
      await expect.poll(async () => Math.round((await badge.boundingBox())?.height ?? 0)).toBe(48)
      await badge.click()
      await page.getByRole('button', { name: 'Allow', exact: true }).click()
      await expect(label.getByText('send email')).toBeVisible()
    })

    await test.step('Zoom to 30% while the same call is still running', async () => {
      await page.evaluate(terminal => {
        const harness = window.__cateE2E!
        const scale = .3
        const caller = harness.nodes().find(node => node.id === terminal)!
        harness.setZoom(scale)
        harness.setViewport({ x: harness.viewport().containerSize.width - (caller.origin.x + caller.size.width) * scale + 40, y: 110 })
      }, terminal)
      await expect(badge).toHaveAttribute('data-tool-side', 'floating')
      await expect.poll(async () => Math.round((await badge.boundingBox())?.height ?? 0)).toBe(48)
      await expect(page.locator('[data-tool-line]')).toBeVisible()
      await expect(label).toBeHidden()
      zoomResponse.resolve()
      expect((await pending).code).toBe(0)
    })
  })

  test('T-E-21b.2.04 eight scripted sends share one ×8 badge, a send label and the terminal actor’s route colour', async ({ toolsApp, terminal }) => {
    const { page, workspace } = toolsApp
    const input = path.join(workspace, 'samples.jsonl')
    await fs.writeFile(input, Array.from({ length: 8 }, (_, index) => JSON.stringify({ to: `fixture-${index}@example.invalid` })).join('\n'))
    const pending = runInCateTerminal(page, terminal, cate('tool', 'call-many', 'gmail', 'send_email', '--jsonl', input), 45_000)
    void pending.catch(() => {})
    await page.keyboard.press(relationChord)
    const badge = page.getByRole('button', { name: 'Open Gmail Mail Service request' })
    await expect(badge).toHaveCount(1)
    await expect(badge.locator('[data-tool-badge-count]')).toHaveText('×8')

    await badge.click()
    await page.getByRole('button', { name: 'Allow all 8', exact: true }).click()

    const color = await page.evaluate(async () => {
      const active = window.__cateE2E!.selectedWorkspaceId()
      return (await window.electronAPI.agentOverviewGet(active)).find(item => item.actor.host === 'terminal')?.actor.color
    })
    expect(color).toMatch(/^#[0-9a-f]{6}$/i)
    await expect(page.locator('[data-tool-line]')).toHaveAttribute('stroke', color!)
    const label = page.locator('[data-tool-label]')
    await expect(label).toBeVisible()
    await expect(label.locator('[data-tool-verb-mark]')).toHaveText('↗')
    await expect(label.getByText('send email')).toBeVisible()
    await expect(label.getByText('×8')).toBeVisible()
    expect((await pending).code).toBe(0)
  })
})
