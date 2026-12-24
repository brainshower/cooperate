import { expect } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveFrame } from '../scripts/profile/cpu.mjs'
import { profileTest as test } from './fixtures/profileLane'
import { startCpu } from './fixtures/profileCpu'
import { writeProfileReport } from '../scripts/profile-report.mjs'

const workspaceId = 'idle-history'
test.use({
  profileWorkspaceId: workspaceId,
  profileSeed: { prepare: userData => {
    const now = Date.now()
    const actors = Array.from({ length: 24 }, (_, i) => ({
      id: `cate-agent:${workspaceId}:history-${i}`, kind: 'agent', host: 'pi', workspaceId,
      displayName: `History ${i}`, createdAt: new Date(now - 3600000).toISOString(),
      ...(i % 6 ? { parentActorId: `cate-agent:${workspaceId}:history-${i - i % 6}` } : {}),
      ...(i < 22 ? { endedAt: new Date(now - 600000).toISOString(), outcome: 'done' } : {}),
    }))
    writeFileSync(path.join(userData, 'actors.json'), JSON.stringify({ actors, bindings: [] }))
    mkdirSync(path.join(userData, 'agent'), { recursive: true })
    const records = Array.from({ length: 400 }, (_, i) => ({
      id: `resolved-${i}`, actor: actors[i % actors.length], workspaceId, source: 'cate-ask',
      createdAt: now - 3600000, resolvedAt: now - 600000, state: 'answered', resolution: 'accept',
      payload: { questions: [{ text: 'Historical question '.repeat(40) }] },
    }))
    writeFileSync(path.join(userData, 'agent', 'interrupts.json'), JSON.stringify(records))
  } },
})

test('idle with history', async ({ profile: f }) => {
  test.setTimeout(120000)
  const overviews = await f.page.evaluate(id => window.electronAPI.agentOverviewGet(id), workspaceId)
  expect(overviews).toHaveLength(24)
  await f.page.waitForTimeout(10000)
  await f.app.evaluate(async () => {
    const { Session } = (process as any).getBuiltinModule('node:inspector')
    const session = new Session(); session.connect()
    ;(globalThis as any).__idleCoverage = session
    await new Promise<void>((resolve, reject) => session.post('Profiler.enable', (error: Error | null) => error ? reject(error) : resolve()))
    await new Promise<void>((resolve, reject) => session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false }, (error: Error | null) => error ? reject(error) : resolve()))
  })
  // Calibrate against a real get and its coalesced broadcast. V8 omits functions
  // with zero calls from subsequent coverage snapshots, so absence is valid only
  // after identifying the exact source-mapped function/range here.
  await f.page.evaluate(id => window.electronAPI.agentOverviewGet(id), workspaceId)
  await f.page.waitForTimeout(500)
  const takeCoverage = () => f.app.evaluate(async () => {
    const session = (globalThis as any).__idleCoverage
    return new Promise<any>((resolve, reject) => session.post('Profiler.takePreciseCoverage', (error: Error | null, result: any) => error ? reject(error) : resolve(result.result)))
  })
  const calibration = await takeCoverage()
  const targets: Array<{ url: string; offset: number; file: string; name: string }> = []
  for (const script of calibration) {
    if (!script.url.endsWith('/dist/main/index.js')) continue
    const source = readFileSync(script.url.startsWith('file:') ? fileURLToPath(script.url) : script.url, 'utf8')
    for (const fn of script.functions) {
      if (!['workspace', 'recompute'].includes(fn.functionName)) continue
      const before = source.slice(0, fn.ranges[0].startOffset).split('\n')
      const frame = resolveFrame({ url: script.url, functionName: fn.functionName, lineNumber: before.length - 1, columnNumber: before.at(-1)!.length })
      if (/agentOverview(?:Runtime)?\.ts$/.test(frame.url)) targets.push({ url: script.url, offset: fn.ranges[0].startOffset, file: frame.url, name: fn.functionName })
    }
  }
  expect(targets.some(target => target.name === 'workspace')).toBe(true)
  await takeCoverage()
  const stop = await startCpu(f, { scenario: 'idle with history', actors: 24, resolvedInterrupts: 400, seconds: 30 })
  await f.page.waitForTimeout(30000)
  const coverage = await takeCoverage()
  const passes = targets.map(target => ({ file: target.file, name: target.name,
    calls: coverage.find((script: any) => script.url === target.url)?.functions.find((fn: any) => fn.ranges[0].startOffset === target.offset)?.ranges[0].count ?? 0 }))
  await f.app.evaluate(() => { (globalThis as any).__idleCoverage.disconnect(); delete (globalThis as any).__idleCoverage })
  const summaries = await stop()
  f.save('idle-overview', { passes, recomputations: passes.reduce((sum, row) => sum + row.calls, 0) })
  await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
  expect(summaries?.main).toBeTruthy()
  if (process.env.PROFILE_IDLE_ASSERT === '1') {
    expect(passes.length).toBeGreaterThan(0)
    expect(passes.every(row => row.calls === 0), JSON.stringify(passes)).toBe(true)
    expect(summaries!.main.idleShare).toBeGreaterThanOrEqual(0.98)
  }
})
