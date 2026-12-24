// Always-On Server — Phase A (REQ-007 AC2): the joining app keeps the latest copy of
// each coding-agent run a joined server sent, for a window that loads after them.
// Test Plan: T-U-23.2.08 (a joined screen shows the server's coding-agent runs).

import { beforeEach, describe, expect, it } from 'vitest'
import { forgetJoinedRuns, joinedRunCopies, noteJoinedRun } from './joinedRunCopies'
import type { CodingAgentRun } from '../../shared/codingAgentRuns'

const run = (panelId: string, extra: Partial<CodingAgentRun> = {}): CodingAgentRun =>
  ({ id: `run-${panelId}`, agentId: 'claude', panelId, ownerPanelId: 'owner', prompt: 'Write the report', createdAt: 1, ...extra }) as CodingAgentRun
const workspaceOf = (runtimeId: string) => ({ srv_a: 'ws-a', srv_b: 'ws-b' } as Record<string, string>)[runtimeId]

describe('T-U-23.2.08 a joining window that loads later gets each run as it stands (REQ-007 AC2)', () => {
  beforeEach(() => { forgetJoinedRuns('srv_a'); forgetJoinedRuns('srv_b'); forgetJoinedRuns('srv_gone') })

  it('keeps the latest copy of each run, in this app\'s workspace id, with its status', () => {
    noteJoinedRun('srv_a', run('p1'), 'working')
    noteJoinedRun('srv_a', run('p2'))
    noteJoinedRun('srv_a', run('p1', { keptAt: 5 } as Partial<CodingAgentRun>), 'ready')
    noteJoinedRun('srv_b', run('p3'), 'working')
    expect(joinedRunCopies(workspaceOf)).toStrictEqual([
      { workspaceId: 'ws-a', run: run('p1', { keptAt: 5 } as Partial<CodingAgentRun>), status: 'ready' },
      { workspaceId: 'ws-a', run: run('p2') },
      { workspaceId: 'ws-b', run: run('p3'), status: 'working' },
    ])
  })

  it('a server with no workspace here shows nothing; a new join drops the old copies; a run with no panel isn\'t kept', () => {
    noteJoinedRun('srv_gone', run('p1'), 'working')
    expect(joinedRunCopies(workspaceOf)).toStrictEqual([])
    noteJoinedRun('srv_a', run('p1'), 'working')
    forgetJoinedRuns('srv_a')
    expect(joinedRunCopies(workspaceOf)).toStrictEqual([])
    noteJoinedRun('srv_a', { id: 'x' } as unknown as CodingAgentRun)
    noteJoinedRun('srv_a', null as unknown as CodingAgentRun)
    expect(joinedRunCopies(workspaceOf)).toStrictEqual([])
  })
})
