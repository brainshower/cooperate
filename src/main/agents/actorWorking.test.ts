import { stalledIdleMinutes } from '../boards/stalled'
import { expect, test } from 'vitest'
import { isActorWorking, recordTerminalWorking, setWorkingLifecycleReader } from './actorWorking'
import type { Actor } from '../../shared/types'
test('T-U-021 uses live Pi lifecycle and durable terminal hook state without treating waiting or ended actors as working', () => {
  const pi = { id: 'cate-agent:ws:one', kind: 'agent' } as Actor
  let state = 'working'
  setWorkingLifecycleReader(() => ({ state }))
  expect(isActorWorking(pi, 'ws')).toBe(true)
  expect(isActorWorking(pi, 'other')).toBe(false)
  for (state of ['waiting', 'settled', 'idle']) expect(isActorWorking(pi, 'ws')).toBe(false)
  state = 'working'; expect(isActorWorking({ ...pi, endedAt: '2026-09-15T00:00:00Z' }, 'ws')).toBe(false)
  const terminal = { id: 'agent:claude:terminal', kind: 'agent', host: 'terminal' } as Actor
  recordTerminalWorking(terminal.id, 'ws', 'turn-start'); expect(isActorWorking(terminal, 'ws')).toBe(true)
  recordTerminalWorking(terminal.id, 'ws', 'permission-wait'); expect(isActorWorking(terminal, 'ws')).toBe(false)
  expect(stalledIdleMinutes({ last_activity_at: '2026-01-01T00:00:00Z' } as never, false, 5, isActorWorking(terminal, 'ws'), Date.parse('2026-01-01T01:00:00Z'))).toBeUndefined()
  recordTerminalWorking(terminal.id, 'ws', 'turn-resume'); expect(isActorWorking(terminal, 'ws')).toBe(true)
  recordTerminalWorking(terminal.id, 'ws', 'turn-end'); expect(isActorWorking(terminal, 'ws')).toBe(false)
  recordTerminalWorking(terminal.id, 'ws', 'session-end'); expect(isActorWorking(terminal, 'ws')).toBe(false)
  setWorkingLifecycleReader(() => undefined)
})
test('distinguishes a permission prompt from an ordinary turn end', async () => {
  const { terminalActivity } = await import('./actorWorking')
  recordTerminalWorking('terminal', 'ws', 'permission-wait')
  expect(terminalActivity('terminal', 'ws')).toBe('permission-wait')
  recordTerminalWorking('terminal', 'ws', 'turn-end')
  expect(terminalActivity('terminal', 'ws')).toBe('idle')
})
