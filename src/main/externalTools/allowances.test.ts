// Test Plan: external-tools §4.4.6, external-tools §4.5.3
import { expect, test } from 'vitest'
import { createToolAllowances } from './allowances'

test('T-U-21a.4.03 an allowance lasts only for this actor, tool, action and turn', () => {
  const turns = createToolAllowances()
  turns.begin('first')
  turns.begin('second')
  const first = turns.current('first')!
  const second = turns.current('second')!
  turns.allow('first', first, 'tool', 'send')
  expect(turns.covers('first', first, 'tool', 'send')).toBe(true)
  expect(turns.covers('second', second, 'tool', 'send')).toBe(false)
  expect(turns.covers('first', first, 'tool', 'delete')).toBe(false)
  expect(turns.covers('first', first, 'other', 'send')).toBe(false)
  expect(createToolAllowances().covers('first', first, 'tool', 'send')).toBe(false)
  turns.end('first')
  turns.begin('first')
  expect(turns.covers('first', first, 'tool', 'send')).toBe(false)
  expect(turns.covers('first', turns.current('first')!, 'tool', 'send')).toBe(false)
})

test('T-U-21b.1.04 clears hooked terminal allowances at turn end and expires other allowances after inactivity', async () => {
  let now = 0
  const turns = createToolAllowances(() => now)
  turns.terminalHook('hooked', 'turn-start')
  const hooked = turns.touchTerminal('hooked')
  const unhooked = turns.touchTerminal('plain')
  turns.allow('hooked', hooked, 'mail', 'send')
  await turns.waitForApproval('plain', unhooked, async () => { now = 90_000 })
  turns.allow('plain', unhooked, 'mail', 'send')

  now += 59_999
  expect(turns.touchTerminal('plain')).toBe(unhooked)
  now += 59_999
  expect(turns.covers('plain', unhooked, 'mail', 'send')).toBe(true)
  expect(turns.covers('hooked', hooked, 'mail', 'send')).toBe(true)
  now++
  expect(turns.covers('plain', unhooked, 'mail', 'send')).toBe(false)
  turns.terminalHook('hooked', 'turn-end')
  expect(turns.covers('hooked', hooked, 'mail', 'send')).toBe(false)
})
