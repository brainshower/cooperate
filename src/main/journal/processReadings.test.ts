// Each process named by what it is (REQ-074 AC1): main, CoOperate's windows, an extension by its id,
// a browser panel's page by its host only, the GPU and utility processes; and the counts of what
// is open. Made-up processes and addresses.
// Test Plan: journal-improvements §3.1
import { expect, test } from 'vitest'
import { perfCounts, processReadings, type ContentsLike, type MetricLike } from './processReadings'

const metric = (pid: number, type: string, cumulative: number | undefined, kb: number, percent = 0): MetricLike =>
  ({ pid, type, cpu: { percentCPUUsage: percent, ...(cumulative !== undefined ? { cumulativeCPUUsage: cumulative } : {}) }, memory: { workingSetSize: kb } })

test('T-U-24.3.17 each process is named by what it is, with its CPU time, resident memory and heap where known; a page by its host only', () => {
  const contents: ContentsLike[] = [
    { pid: 20, kind: 'window', windowId: 3, url: 'file:///synthetic/dist/renderer/index.html' },
    { pid: 21, kind: 'guest', url: 'http://127.0.0.1:41000/index.html?panel=synthetic', panel: { type: 'extension', extensionId: 'synthetic-tracker' } },
    { pid: 22, kind: 'guest', url: 'https://fixture.test/private/path?token=synthetic', panel: { type: 'browser' } },
    { pid: 22, kind: 'guest', url: 'https://other.fixture.test/', panel: { type: 'browser' } },
    { pid: 23, kind: 'guest', url: 'http://127.0.0.1:41001/', panel: { type: 'artifact' } },
  ]
  const readings = processReadings([
    metric(10, 'Browser', 12.5, 300 * 1024), metric(20, 'Tab', 30, 500 * 1024), metric(21, 'Tab', 1, 90 * 1024),
    metric(22, 'Tab', 2, 120 * 1024), metric(23, 'Tab', 0.5, 70 * 1024), metric(30, 'GPU', 4, 150 * 1024),
    metric(31, 'Utility', 0.2, 40 * 1024), metric(32, 'Tab', undefined, 60 * 1024, 7.5), metric(33, 'Zygote', 0, 10 * 1024),
  ], contents, { main: 120, windows: new Map([[3, 210]]) })
  expect(readings).toStrictEqual([
    { key: 'main:10', type: 'main', cpuSeconds: 12.5, rssMb: 300, heapMb: 120, profile: 'main' },
    { key: 'window:20', type: 'window', cpuSeconds: 30, rssMb: 500, heapMb: 210, profile: 'window:3' },
    { key: 'extension:21', type: 'extension', name: 'synthetic-tracker', cpuSeconds: 1, rssMb: 90 },
    { key: 'page:22', type: 'page', name: 'fixture.test', cpuSeconds: 2, rssMb: 120 },
    { key: 'extension:23', type: 'extension', cpuSeconds: 0.5, rssMb: 70 },
    { key: 'gpu:30', type: 'gpu', cpuSeconds: 4, rssMb: 150 },
    { key: 'utility:31', type: 'utility', cpuSeconds: 0.2, rssMb: 40 },
    { key: 'other:32', type: 'other', cpu: 7.5, rssMb: 60 },
    { key: 'other:33', type: 'other', cpuSeconds: 0, rssMb: 10 },
  ])
  expect(JSON.stringify(readings)).not.toMatch(/private|token|127\.0\.0\.1|synthetic\/dist/)
})

test('T-U-24.3.17 the counts are windows, panels by type, terminals, chats, running agents and workspaces', () => {
  expect(perfCounts(2, [
    { type: 'editor' }, { type: 'editor' }, { type: 'terminal', agentState: 'running' }, { type: 'terminal' },
    { type: 'cateAgent', codingAgentStatus: 'working' }, { type: 'cateAgent' }, { type: 'Synthetic title' },
  ], 1)).toStrictEqual({ windows: 2, panels: { editor: 2, terminal: 2, cateAgent: 2 }, terminals: 2, chats: 2, agents: 2, workspaces: 1 })
})
