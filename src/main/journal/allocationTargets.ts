// A process's allocations, sampled for 30 seconds when its memory grows (REQ-074 AC3), with V8's
// sampling heap profiler: the sites holding sampled memory, by function and file. Never a heap
// snapshot, and never a string's contents. What the process holds is named by what it can report
// cheaply: a window's heap, DOM nodes, event listeners and documents; the main process's V8 heap
// spaces. (A count and size per object type needs a heap snapshot, so it isn't taken.)
//
// A window is sampled through its own DevTools protocol client, like its CPU profile
// (cpuProfiles.ts): never a browser panel's page, never a window whose debugger someone else holds
// or whose DevTools are open, and only the debugger attached here is let go.
import { Session } from 'node:inspector'
import { getHeapSpaceStatistics } from 'node:v8'
import type { ProfiledContents } from './cpuProfiles'
import type { AllocationTarget, HeapSamplingProfile } from './processSamples'
import { scriptOrigin } from './profileSummary'

const MB = 1024 * 1024
const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10

export function windowAllocationTarget(contents: ProfiledContents): AllocationTarget | undefined {
  try {
    if (contents.isDestroyed() || contents.getType() !== 'window' || contents.isDevToolsOpened() || contents.debugger.isAttached()) return undefined
  } catch { return undefined }
  const dbg = contents.debugger
  let lost = false, attached = false
  const onDetach = () => { lost = true }
  const release = () => {
    dbg.removeListener('detach', onDetach)
    if (attached && !lost && !contents.isDestroyed()) { try { if (dbg.isAttached()) dbg.detach() } catch { /* already gone */ } }
    attached = false
  }
  let appOrigin: string | undefined
  try { appOrigin = scriptOrigin(contents.getURL()) } catch { appOrigin = undefined }
  return {
    appOrigin,
    async start(intervalBytes) {
      try {
        dbg.attach('1.3')
        attached = true
        dbg.on('detach', onDetach)
        await dbg.sendCommand('HeapProfiler.enable')
        await dbg.sendCommand('HeapProfiler.startSampling', { samplingInterval: intervalBytes })
      } catch (error) { release(); throw error }
    },
    async stop() {
      try {
        if (lost || contents.isDestroyed()) throw new Error('sample-lost')
        const { profile } = await dbg.sendCommand('HeapProfiler.stopSampling') as { profile: HeapSamplingProfile }
        const heap = await dbg.sendCommand('Runtime.getHeapUsage').catch(() => undefined) as { usedSize?: number } | undefined
        const dom = await dbg.sendCommand('Memory.getDOMCounters').catch(() => undefined) as { documents?: number; nodes?: number; jsEventListeners?: number } | undefined
        await dbg.sendCommand('HeapProfiler.disable').catch(() => undefined)
        const types = [
          ...(typeof heap?.usedSize === 'number' ? [{ name: 'JS heap', mb: mb(heap.usedSize) }] : []),
          ...(typeof dom?.nodes === 'number' ? [{ name: 'DOM nodes', count: dom.nodes }] : []),
          ...(typeof dom?.jsEventListeners === 'number' ? [{ name: 'event listeners', count: dom.jsEventListeners }] : []),
          ...(typeof dom?.documents === 'number' ? [{ name: 'documents', count: dom.documents }] : []),
        ]
        return { profile, types }
      } finally { release() }
    },
    cancel: release,
  }
}

/** The main process, sampled through node's inspector (a session of its own). */
export function mainAllocationTarget(): AllocationTarget | undefined {
  const session = new Session()
  let connected = false
  const post = <T>(method: string, params: object = {}) => new Promise<T>((resolve, reject) => {
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result as T)))
  })
  const release = () => { if (connected) { connected = false; try { session.disconnect() } catch { /* already gone */ } } }
  return {
    async start(intervalBytes) {
      try {
        session.connect()
        connected = true
        await post('HeapProfiler.enable')
        await post('HeapProfiler.startSampling', { samplingInterval: intervalBytes })
      } catch (error) { release(); throw error }
    },
    async stop() {
      try {
        const { profile } = await post<{ profile: HeapSamplingProfile }>('HeapProfiler.stopSampling')
        const types = getHeapSpaceStatistics().filter(space => space.space_used_size > 0)
          .sort((a, b) => b.space_used_size - a.space_used_size).map(space => ({ name: space.space_name, mb: mb(space.space_used_size) }))
        return { profile, types }
      } finally { release() }
    },
    cancel: release,
  }
}
