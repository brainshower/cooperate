// Test Plan: optimization-capture §4.3.4
import { expect, test } from 'vitest'
import { terminalJournalEvent, TerminalAgentJournal } from './terminalEvents'

test('T-U-24.1.34 records the shell name, exit code and bound agent without terminal content', () => {
  const context = { ws: 'fixture', panel: 'pty-panel' }
  const start = terminalJournalEvent(context, { kind: 'start', shell: '/synthetic/private-path/bin/zsh' })
  const exit = terminalJournalEvent(context, { kind: 'exit', exitCode: 7 })
  const tracker = new TerminalAgentJournal()
  const hook = { terminalId: 'pty-1', sessionId: 'session-1', agentId: 'codex' as const,
    raw: { typed: 'private input', screen: 'private screen', process: 'private arguments' } }
  const seen = tracker.observe(context, { ...hook, kind: 'session-start' }, 'actor-1')
  const repeat = tracker.observe(context, { ...hook, kind: 'turn-start' }, 'actor-1')
  tracker.observe(context, { ...hook, kind: 'session-end' }, 'actor-1')
  const next = tracker.observe(context, { ...hook, sessionId: 'session-2', kind: 'turn-start' }, 'actor-1')
  expect([start, exit, seen, repeat, next]).toStrictEqual([
    { ...context, kind: 'term.start', data: { shell: 'zsh' } },
    { ...context, kind: 'term.exit', data: { exitCode: 7 } },
    { ...context, kind: 'term.agent.detected', actor: 'actor-1', data: { agent: 'codex' } },
    undefined,
    { ...context, kind: 'term.agent.detected', actor: 'actor-1', data: { agent: 'codex' } },
  ])
  expect(JSON.stringify([start, exit, seen, next])).not.toMatch(/private|session-1|pty-1/)
})
