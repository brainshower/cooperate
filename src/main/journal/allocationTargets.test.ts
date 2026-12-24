// A process's allocations sampled for 30 seconds when its memory grows (REQ-074 AC3): a window
// through its own DevTools protocol client, the main process through the inspector. V8's sampling
// heap profiler only, never a heap snapshot; what is held is named by cheap counters.
// Test Plan: journal-improvements §3.1
import { EventEmitter } from 'node:events'
import { expect, test } from 'vitest'
import type { ProfiledContents } from './cpuProfiles'
import { mainAllocationTarget, windowAllocationTarget } from './allocationTargets'
import { ALLOCATION_INTERVAL_BYTES, type HeapSamplingProfile } from './processSamples'

const PROFILE: HeapSamplingProfile = { head: { callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 }, selfSize: 0, children: [] } }

function contents(type = 'window', state: { attached?: boolean; devtools?: boolean } = {}) {
  const sent: Array<[string, object | undefined]> = []
  const dbg = Object.assign(new EventEmitter(), {
    attached: state.attached ?? false,
    attach() { if (this.attached) throw new Error('already attached'); this.attached = true },
    isAttached() { return this.attached },
    detach() { this.attached = false },
    async sendCommand(method: string, params?: object) {
      sent.push([method, params])
      if (method === 'HeapProfiler.stopSampling') return { profile: PROFILE }
      if (method === 'Memory.getDOMCounters') return { documents: 3, nodes: 41_000, jsEventListeners: 900 }
      if (method === 'Runtime.getHeapUsage') return { usedSize: 300 * 1024 * 1024, totalSize: 400 * 1024 * 1024 }
      return {}
    },
  })
  const web: ProfiledContents = {
    getType: () => type, isDestroyed: () => false, isDevToolsOpened: () => state.devtools ?? false,
    getURL: () => 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/index.html',
    debugger: dbg,
  }
  return { web, dbg, sent }
}

test('T-U-24.3.18 a window\'s allocations are sampled through its own DevTools client, with its DOM counters and heap, then let go', async () => {
  const { web, dbg, sent } = contents()
  const target = windowAllocationTarget(web)!
  expect(target.appOrigin).toBe('file://')
  await target.start(ALLOCATION_INTERVAL_BYTES)
  expect(dbg.attached).toBe(true)
  await expect(target.stop()).resolves.toStrictEqual({ profile: PROFILE, types: [
    { name: 'JS heap', mb: 300 }, { name: 'DOM nodes', count: 41_000 }, { name: 'event listeners', count: 900 }, { name: 'documents', count: 3 },
  ] })
  expect(sent.map(([method]) => method)).toStrictEqual(['HeapProfiler.enable', 'HeapProfiler.startSampling', 'HeapProfiler.stopSampling', 'Runtime.getHeapUsage', 'Memory.getDOMCounters', 'HeapProfiler.disable'])
  expect(sent[1][1]).toStrictEqual({ samplingInterval: ALLOCATION_INTERVAL_BYTES })
  expect(sent.some(([method]) => /Snapshot/.test(method))).toBe(false)
  expect(dbg.attached).toBe(false)
})

test('T-U-24.3.18 a page, a window whose debugger is taken or whose DevTools are open is not sampled, and cancel lets go', async () => {
  expect(windowAllocationTarget(contents('webview').web)).toBeUndefined()
  expect(windowAllocationTarget(contents('window', { attached: true }).web)).toBeUndefined()
  expect(windowAllocationTarget(contents('window', { devtools: true }).web)).toBeUndefined()
  const { web, dbg } = contents()
  const target = windowAllocationTarget(web)!
  await target.start(ALLOCATION_INTERVAL_BYTES)
  target.cancel()
  expect(dbg.attached).toBe(false)
})

test('T-U-24.3.18 the main process\'s allocations are sampled through the inspector, with V8\'s heap spaces', async () => {
  const target = mainAllocationTarget()!
  await target.start(1024)
  const kept: string[][] = []
  for (let i = 0; i < 2000; i++) kept.push(Array.from({ length: 20 }, (_, j) => `synthetic-${i}-${j}`))
  const { profile, types } = await target.stop()
  expect(kept).toHaveLength(2000)
  expect(profile.head.children?.length).toBeGreaterThan(0)
  expect(types.map(type => type.name)).toContain('old_space')
  for (const type of types) expect(type.count).toBeUndefined()
  expect(JSON.stringify(profile)).not.toContain('synthetic-1-1')
})
