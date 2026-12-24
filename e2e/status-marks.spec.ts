// Window Top Declutter — agent status marks on window tabs, Navigator rows and the header — Phase: none (Window Top Declutter, CP1) (REQ-001, REQ-002)
// Test Plan: window-top-declutter §4.1
// The scripted model keeps the asking and working sessions active at the same time.
import { expect, test } from './fixtures/board-test'
import { expandWorkspaceTree } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'

test('T-E-001 a question shows a hand in the window and Navigator while working keeps a dot', async ({ boardFixture: f }) => {
  await installFauxResponder(f, `context => {
    const prompt = JSON.stringify(context.messages);
    return prompt.includes('Keep reviewing')
      ? fauxAssistantMessage('Reviewing the evidence. '.repeat(2000))
      : fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which region?', options: [{ label: 'EU' }] }] }, { id: 'region' })])
  }`)

  const asking = await test.step('Ask the first agent to request a decision', () => startPiPanel(f, { x: 700, y: 30 }, 'Ask me which region'), { box: true })

  const working = await test.step('Start work in a second window', () => startPiPanel(f, { x: 1400, y: 30 }, 'Keep reviewing'), { box: true })

  await expandWorkspaceTree(f.page)

  // A live status appears in both the dock tab and the Navigator's Windows section.
  const hand = f.page.locator(`[data-dock-panel-id="${asking.panelId}"] svg[data-agent-status="needs-input"]`)
  const rowHand = f.page.locator('[data-nav-section-body="windows"] svg[data-agent-status="needs-input"]')
  const dot = f.page.locator(`[data-dock-panel-id="${working.panelId}"] span[data-agent-status="working"]`)
  await expect(hand).toHaveAttribute('width', '12')
  await expect(rowHand).toBeVisible()
  await expect(dot).toHaveCSS('border-radius', '50%')
})

test('T-E-002 a failed turn shows the X-circle on its window and Failed beside Why it failed', async ({ boardFixture: f }) => {
  await installFauxResponder(f, `() => fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'Scripted provider failure' })`)

  const failed = await test.step('Send a prompt that the model fails to answer', () => startPiPanel(f, { x: 700, y: 30 }, 'Run the unavailable provider'), { box: true })

  const mark = f.page.locator(`[data-dock-panel-id="${failed.panelId}"] svg[data-agent-status="failed"]`)
  await expect(mark).toHaveAttribute('width', '12')
  // This is the Phosphor fill weight. The regular ring has additional paths.
  await expect(mark.locator('path')).toHaveCount(1)
  const header = failed.surface.locator('[data-agent-header]')
  await expect(header.getByText('Failed', { exact: true })).toBeVisible()
  await expect(header.getByRole('button', { name: 'Why it failed' })).toBeVisible()
})
