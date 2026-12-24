import type { ProfileContext } from './profileLane'
import { writeJson } from '../../scripts/profile/artifacts.mjs'
import { summarizeCpu } from '../../scripts/profile/cpu.mjs'
import path from 'node:path'
export async function startCpu(f: ProfileContext, workload: Record<string, unknown> = {}) {
  const session = await f.capture('renderer profiler attach', () => f.page.context().newCDPSession(f.page))
  let rendererStarted = false, mainStarted = false
  if (session) rendererStarted = (await f.capture('renderer profiler start', async () => { await session.send('Profiler.enable'); await session.send('Profiler.start'); return true })) === true
  mainStarted = (await f.capture('main profiler start', () => f.app.evaluate(async () => {
    const { Session } = (process as any).getBuiltinModule('node:inspector')
    const session = new Session(); session.connect()
    ;(globalThis as any).__profileInspector = session
    const post = (method: string) => new Promise<void>((resolve, reject) => session.post(method, (error: Error | null) => error ? reject(error) : resolve()))
    await post('Profiler.enable'); await post('Profiler.start'); return true
  }))) === true
  let stopped = false
  return async () => {
    if (stopped) return null
    stopped = true
    const profiles: Record<string, any> = {}
    try {
      if (rendererStarted && session) profiles.renderer = await f.capture('renderer profiler stop', async () => (await session.send('Profiler.stop')).profile)
      if (mainStarted) profiles.main = await f.capture('main profiler stop', () => f.app.evaluate(async () => {
        const session = (globalThis as any).__profileInspector
        try { return await new Promise((resolve, reject) => session.post('Profiler.stop', (error: Error | null, result: any) => error ? reject(error) : resolve(result.profile))) }
        finally { session.disconnect(); delete (globalThis as any).__profileInspector }
      }))
    } finally {
      if (session) await f.capture('renderer profiler cleanup', () => session.detach().catch(() => {}))
      await f.capture('main profiler cleanup', () => f.app.evaluate(() => { (globalThis as any).__profileInspector?.disconnect(); delete (globalThis as any).__profileInspector }))
    }
    const summaries: Record<string, any> = {}, files: Record<string, string> = {}
    for (const [name, profile] of Object.entries(profiles)) if (profile) {
      files[name] = path.join(f.dir, `${name}.cpuprofile`)
      await f.capture(`${name} profile output`, async () => writeJson(files[name], { ...profile, env: f.env }))
      summaries[name] = await f.capture(`${name} profile summary`, async () => summarizeCpu(profile))
    }
    const streamStats = await f.capture('stream statistics', () => f.app.evaluate(() => (globalThis as any).__profileStreamStats ?? null))
    const file = f.save('cpu', { analysisVersion: 2, workload, samples: [], summaries, profiles: files, streamStats, status: f.errors.length ? 'incomplete' : 'complete' })
    await f.capture('attachment', () => f.info.attach('cpu', { path: file, contentType: 'application/json' }))
    return summaries
  }
}
