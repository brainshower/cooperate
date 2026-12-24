// Stalled cards — a working terminal agent's idle card shows "no activity" and records one passive stalled Interrupt; its own activity clears the line — Phase 5.3 (REQ-041)
// Test Plan: phase-5-multi-agent-research §4.3
// One board fixture (launchBoardFixture): the fixture's own terminal actor is assigned a
// card on a board with a 1-minute threshold. A Claude Code UserPromptSubmit hook posted
// to the terminal's hook endpoint puts it in the working state, and `sleep 80` keeps it
// there with no board activity. The stalled record is read from the interrupt store file
// (it is never listed, so it has no visible form).

import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import type { Interrupt } from '../src/shared/types'

let f: BoardFixture | undefined

test.afterEach(async () => { await f?.close(); f = undefined })

test('T-E-5.3.01 a terminal working through sleep 80 stalls its card and its own comment clears the face', async () => {
  test.setTimeout(160_000)
  f = await launchBoardFixture()
  const fixture = f
  const board = await fixture.create('Research')
  await runCate(fixture.page, fixture.terminal, 'board', 'settings', board.id, '--stalled-after', '1')
  const card = await fixture.add(board.id, 'Long research', ['--assign', fixture.actor.id])
  const records = () => (JSON.parse(readFileSync(path.join(fixture.userData, 'agent', 'interrupts.json'), 'utf8')) as Interrupt[]).filter(r => r.reason === 'stalled' && r.sourceCard === card.id)
  const face = fixture.boardPanel().getByRole('button', { name: 'Long research', exact: true })

  const sleep = await test.step('the assigned terminal reports a running prompt and works through sleep 80', async () => {
    const environment = await runInCateTerminal(fixture.page, fixture.terminal, `printf '%s|%s|%s\\n' "$COOPERATE_HOOK_ENDPOINT" "$COOPERATE_HOOK_TOKEN" "$COOPERATE_TERMINAL_ID"`)
    const match = /(http:\/\/127\.0\.0\.1:\d+)\|([^|\s]+)\|([^\s]+)/.exec(environment.output)
    expect(match, 'hook endpoint, token and terminal id printed').not.toBeNull()
    const response = await fetch(`${match![1]}/hook`, { method: 'POST', headers: { authorization: `Bearer ${match![2]}`, 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude-code', terminalId: match![3], payload: { hook_event_name: 'UserPromptSubmit' } }) })
    expect(response.status).toBe(204)
    return runInCateTerminal(fixture.page, fixture.terminal, 'sleep 80', 95_000)
  })

  await test.step('the card face shows "no activity 1m" and one passive, answered stalled record is stored', async () => {
    await fixture.showPanel()
    await expect(face).toContainText('no activity 1m', { timeout: 100_000 })
    await expect.poll(() => records()).toHaveLength(1)
    expect(records()[0]).toMatchObject({ state: 'answered', tier: 'passive', blocking: false, sourceCard: card.id })
  })

  await test.step('the terminal\'s command ends with the episode still one record', async () => {
    expect((await sleep).code).toBe(0)
    expect(records()).toHaveLength(1)
  })

  await test.step('a board comment from the agent clears the stalled line', async () => {
    await runCate(fixture.page, fixture.terminal, 'board', 'comment', card.id, 'Research is moving again')
    await expect(face).not.toContainText('no activity')
    await expect(face).toBeVisible()
  })
})
