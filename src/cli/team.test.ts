// Test Plan: phase-5-multi-agent-research §4.2
import { expect, test } from 'vitest'
import { buildRequest, formatHuman, parseCli } from './workspaceCli'

test('T-U-5.2.03 maps tree/all flags and displays hierarchy and parent status', () => {
  for (const args of [['--tree'], ['--tree', '--all'], ['--all', '--tree']]) {
    const parsed = parseCli(['agent', 'list', ...args])
    expect(buildRequest(parsed.positionals, parsed.flags)).toStrictEqual({ method: 'cate.actor.list', args: { tree: true, ...(args.includes('--all') ? { all: true } : {}) } })
  }
  expect(formatHuman('cate.actor.list', [
    { id: 'a', displayName: 'Lead', kind: 'agent', treeDepth: 0 },
    { id: 'b', displayName: 'Worker', kind: 'agent', treeDepth: 1, endedAt: 'now', outcome: 'incomplete', outcomeSummary: 'One source missing' },
  ])).toBe('Lead (agent)\ta\n  Worker (agent) (ended)\tb — incomplete: One source missing')
  expect(formatHuman('cate.actor.status', { lifecycle: 'running', activity: 'idle', parentActorId: 'a', workers: 2 })).toBe('lifecycle: running\nactivity: idle\nparent: a\nworkers: 2')
})
