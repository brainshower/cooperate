// Always-On Server — Phase A (REQ-007 AC2): a joining window that loads (a reload, a
// second window) shows each coding-agent run of the joined server as it stands, with
// no change to the run; later changes still come through.
// Test Plan: T-U-23.2.08 (a joined screen shows the server's coding-agent runs).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodingAgentRun } from '../../../shared/codingAgentRuns'

type RunListener = (workspaceId: string, run: CodingAgentRun) => void
let runListener: RunListener | null = null
let held: Array<{ workspaceId: string; run: CodingAgentRun }> = []

beforeEach(() => {
  runListener = null
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = {
    onCodingAgentRunChanged: (cb: RunListener) => { runListener = cb; return () => { runListener = null } },
    codingAgentJoinedRuns: vi.fn(async () => held),
  }
})

import { useAppStore } from '../../stores/appStore'
import { followCodingAgentRuns } from './codingAgentRunCopies'

const run = (panelId: string, extra: Partial<CodingAgentRun> = {}): CodingAgentRun =>
  ({ id: `run-${panelId}`, agentId: 'claude', panelId, ownerPanelId: 'owner', prompt: 'Write the report', createdAt: 1, ...extra }) as CodingAgentRun

function seedWorkspace(): void {
  useAppStore.setState({
    workspaces: [{ id: 'ws', name: 'site', panels: { term: { id: 'term', type: 'terminal', title: 'Terminal' } } }],
  } as never)
}
const runOn = (panelId: string) => (useAppStore.getState().workspaces.find(ws => ws.id === 'ws')?.panels[panelId] as { codingAgentRun?: CodingAgentRun } | undefined)?.codingAgentRun
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('T-U-23.2.08 a joining window that loads shows the joined server\'s runs as they stand (REQ-007 AC2)', () => {
  let stop: (() => void) | null = null
  afterEach(() => { stop?.(); stop = null; held = [] })

  it('a run main holds a copy of is on its panel at load, with no change to the run; a later change replaces it', async () => {
    seedWorkspace()
    held = [{ workspaceId: 'ws', run: run('term', { keptAt: 7 } as Partial<CodingAgentRun>) }]
    stop = followCodingAgentRuns()
    await settle()
    expect(runOn('term')).toMatchObject({ id: 'run-term', keptAt: 7 })
    runListener!('ws', run('term', { keptAt: 9 } as Partial<CodingAgentRun>))
    expect(runOn('term')).toMatchObject({ keptAt: 9 })
  })

  it('a session restored after the window loaded, with the run as it was saved before its last change, gives way to the held copy', async () => {
    seedWorkspace()
    held = [{ workspaceId: 'ws', run: run('term', { keptAt: 7 } as Partial<CodingAgentRun>) }]
    stop = followCodingAgentRuns()
    await settle()
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'site', panels: { term: { id: 'term', type: 'terminal', title: 'Terminal', codingAgentRun: run('term') } } }] } as never)
    expect(runOn('term')).toMatchObject({ keptAt: 7 })
    runListener!('ws', run('term', { keptAt: 9 } as Partial<CodingAgentRun>))
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'site', panels: { term: { id: 'term', type: 'terminal', title: 'Terminal', codingAgentRun: run('term') } } }] } as never)
    expect(runOn('term')).toMatchObject({ keptAt: 9 })
  })

  it('a held run whose panel isn\'t loaded yet is shown once the panel is; nothing held shows nothing', async () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'site', panels: {} }] } as never)
    held = [{ workspaceId: 'ws', run: run('later') }]
    stop = followCodingAgentRuns()
    await settle()
    expect(runOn('later')).toBeUndefined()
    useAppStore.setState({ workspaces: [{ id: 'ws', name: 'site', panels: { later: { id: 'later', type: 'terminal', title: 'Terminal' } } }] } as never)
    expect(runOn('later')).toMatchObject({ id: 'run-later' })

    stop()
    seedWorkspace()
    held = []
    stop = followCodingAgentRuns()
    await settle()
    expect(runOn('term')).toBeUndefined()
  })
})
