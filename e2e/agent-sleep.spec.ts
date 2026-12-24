// Agent sleep — an idle chat's agent process stops and wakes on demand, and nothing looks different — Phase: none, performance profiling (REQ-1, REQ-2, REQ-4)
// Test Plan: agent-sleep §4.1
// The requirements are in agent-sleep-dev-agent-prompt.md beside the plan. The idle deadline is
// shortened with CATE_AGENT_SLEEP_MS and the agent is the scripted faux provider; "asleep" is
// observed as no Pi process under this app (piCount). Single-flight wake, ordered delivery, wake
// failure, eligibility and "pause/resume never wakes" are unit-tested (Test Plan §4.2). REQ-4's
// "looks the same in both themes" is a visual judgement, checked by hand.

import { E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'

const exec = promisify(execFile)
async function piCount(f: BoardFixture) {
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid='])
  const rows = stdout.trim().split('\n').map(line => {
    const [pid, parent] = line.trim().split(/\s+/).map(Number)
    return { pid, parent }
  })
  const descendants = new Set([f.app.process().pid!])
  for (let i = 0; i < rows.length; i++) for (const row of rows) if (descendants.has(row.parent)) descendants.add(row.pid)
  const commands = await Promise.all([...descendants].map(async pid => {
    const { stdout } = await exec('ps', ['-p', String(pid), '-o', 'command=']).catch(() => ({ stdout: '' }))
    return stdout
  }))
  return commands.filter(command => command.includes('--mode rpc') || command.trim() === 'pi').length
}

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('T-E-001 an idle chat sleeps without looking different, and only real work wakes it, with its conversation intact', { annotation: { type: 'requirement', description: 'REQ-1: When an idle chat sleeps, the system shall not look different, and only real work wakes it, with its conversation intact. REQ-2: When an unanswered question exists, the system shall prevent sleep until the answer and a later idle deadline. REQ-4: When the user views the agent in different themes, the system shall look the same.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_60000_MS)
  f = await launchBoardFixture({ env: { CATE_AGENT_SLEEP_MS: '1000' } })
  await f.page.evaluate(() => window.__cateE2E!.setZoom(1))
  await installFauxResponder(f, `context => {
    const users = context.messages.filter(message => message.role === 'user')
    return fauxAssistantMessage(users.length === 1 ? 'Remembered marigold.' : JSON.stringify(users).includes('marigold') ? 'The secret is marigold.' : 'CONTEXT LOST')
  }`, 1000)
  const a = await startPiPanel(f, { x: 400, y: 80 }, 'Remember marigold.')
  const transcriptView = a.surface.getByTestId('pi-transcript')
  await expect(transcriptView).toContainText('Remembered marigold.')
  await expect.poll(() => overviewOf(f, a.actorId)).toMatchObject({ status: 'idle' })
  const transcript = await transcriptView.innerText()
  const row = f.page.getByTestId('chat-row-' + String(a.chatId))

  await test.step('after the idle deadline the agent has no process; focus and passive reads do not wake it, and it looks idle', async () => {
    await expect.poll(() => piCount(f), { timeout: E2E_TIMEOUT_15000_MS }).toBe(0)
    await focusPanel(f, a.panelId)
    // These are the same passive hydration reads used by both mount effects.
    await f.page.evaluate(async id => {
      await window.electronAPI.agentGetCommands(`cate-direct:${id}`, true)
      await window.electronAPI.agentGetForkMessages(`cate-direct:${id}`, true)
    }, a.chatId)
    expect(await piCount(f)).toBe(0)
    await expect(transcriptView).toHaveText(transcript, { useInnerText: true })
    await expect(a.surface.locator('[data-agent-header]')).toHaveAttribute('data-agent-header', 'idle')
    // A sleeping chat's row looks idle too: no working, needs-you or failed dot.
    await expandWorkspaceTree(f.page)
    await expect(row).toBeVisible()
    await expect(row.getByTestId('chat-tone')).toHaveCount(0)
    await expect(row.getByTestId('needs-you')).toHaveCount(0)
  })

  await test.step('pausing and resuming the workspace does not wake it; slash-command listing does, and it sleeps again', async () => {
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await f.page.evaluate(async workspaceId => {
      await window.electronAPI.pauseSet({ workspaceId, scope: 'workspace', paused: true })
      await window.electronAPI.pauseSet({ workspaceId, scope: 'workspace', paused: false })
    }, workspaceId)
    // A smoke check: pause is a store change, so a wake started later by a subscriber could
    // still pass here. The proof is the unit test "pausing and resuming the workspace of a
    // sleeping chat does not wake it" (codingManager.test.ts, agent sleep and pause).
    expect(await piCount(f)).toBe(0)
    const composer = a.surface.locator('textarea').first()
    await composer.fill('/')
    await expect.poll(() => piCount(f)).toBe(1)
    await composer.press('Escape'); await composer.fill('')
    await expect.poll(() => piCount(f)).toBe(0)
  })

  await test.step('a message wakes it with the conversation intact, and it sleeps again', async () => {
    const composer = a.surface.locator('textarea').first()
    await composer.fill('What was the secret?'); await composer.press('Enter')
    await expect(transcriptView).toContainText('The secret is marigold.')
    await expect(transcriptView).toContainText(transcript, { useInnerText: true })
    await expect.poll(() => piCount(f)).toBe(0)
  })

  await test.step('closing it while asleep starts no process; its row reopens it ready to type, still without a process', async () => {
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), a.panelId)
    await expect.poll(() => overviewOf(f, a.actorId)).toMatchObject({ status: 'closed' })
    expect(await piCount(f)).toBe(0)
    // A closed chat stays a row; clicking it reopens it (spot 1 on the canvas).
    const before = new Set((await f.page.evaluate(() => window.__cateE2E!.nodes())).map(node => node.panelId))
    await row.click()
    await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
    await f.page.keyboard.press('1')
    let reopenedId = ''
    await expect.poll(async () => (reopenedId = (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(node => !before.has(node.panelId))?.panelId ?? '')).not.toBe('')
    const view = await focusPanel(f, reopenedId)
    await expect(view.getByTestId('pi-transcript')).toContainText('The secret is marigold.')
    // Your own chat reopens ready to type, and reopening starts no Pi process.
    await expect(view.getByTestId('reopened-banner')).toHaveCount(0)
    await expect(view.locator('textarea').first()).toBeVisible()
    await expect.poll(() => piCount(f)).toBe(0)
  })
})

test('T-E-002 an unanswered question prevents sleep until the answer and a later idle deadline', { annotation: { type: 'requirement', description: 'REQ-2: When an unanswered question exists, the system shall prevent sleep until the answer and a later idle deadline.' } }, async () => {
  f = await launchBoardFixture({ env: { CATE_AGENT_SLEEP_MS: '700' } })
  await installFauxResponder(f, `context => context.messages.some(message => message.role === 'toolResult')
    ? fauxAssistantMessage('Selected source.')
    : fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which source?', options: [{ label: 'First' }, { label: 'Second' }] }] }, { id: 'question' })])`, 1000)
  const a = await startPiPanel(f, { x: 400, y: 80 }, 'Ask for a source.')
  await expect.poll(() => overviewOf(f, a.actorId)).toMatchObject({ status: 'needs-input' })
  // Proving the agent did NOT sleep needs time to pass: wait well past the 700 ms
  // deadline (2.5x). Nothing signals "a deadline passed and sleep was refused".
  // eslint-disable-next-line playwright/no-wait-for-timeout -- a negative over time; no signal exists for a sleep that did not happen
  await f.page.waitForTimeout(1800)
  expect(await piCount(f)).toBe(1)
  const row = f.page.getByRole('region', { name: 'Needs Input', exact: true }).locator('[data-interrupt-id]').filter({ hasText: 'Which source?' })
  await row.getByRole('button', { name: /Reveal/ }).click()
  const dialog = f.page.getByRole('dialog').filter({ hasText: 'Which source?' })
  await dialog.getByRole('radio', { name: 'First', exact: true }).click()
  await dialog.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(a.surface.getByTestId('pi-transcript')).toContainText('Selected source.')
  await expect.poll(() => piCount(f)).toBe(0)
})
