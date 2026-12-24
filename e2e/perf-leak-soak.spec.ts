import { expect } from '@playwright/test'
import { profileTest as test, collectorFor, positiveNumber } from './fixtures/profileLane'
import { seedTerminals } from './fixtures/perfSeed'
import { soakAgents } from './fixtures/profileAgents'
import { settleStartup } from './fixtures/profileProcesses'
import { summarizeSamples } from '../scripts/profile/stats.mjs'
import { writeProfileReport } from '../scripts/profile-report.mjs'
test('six terminals and five scripted agents soak', async ({ profile: f }) => {
  const durationMs = positiveNumber('PROFILE_SOAK_MINUTES', 10) * 60_000
  test.setTimeout(durationMs + 180_000)
  const agentMode = process.env.PROFILE_AGENT_MODE ?? 'intercepted'
  const terminals = await seedTerminals(f.page, 6)
  const agents = await soakAgents(f, 5, agentMode)
  const collector = await collectorFor(f)
  let startup: any = null, start = 0, boundary = 0, actualDurationMs = 0
  try {
    startup = await settleStartup(f, async () => {
      const terminalReady = await f.page.evaluate(ids => ids.every(id => {
        const h = window.__cateE2E!, panel = h.nodes().find(n => n.id === id)?.panelId ?? id
        return h.terminalStartupState(panel).ready
      }), terminals)
      return terminalReady && await agents.ready()
    }, async () => { await collector?.sample('startup') })
    boundary = collector?.artifact.samples.length ?? 0
    if (startup?.settled && collector) {
      if (agentMode === 'real-pi') expect(startup.observations.at(-1).processes.filter((p: any) => p.command === 'pi').length).toBeGreaterThanOrEqual(5)
      start = performance.now()
      await collector.sample('steady-state-start')
      let nextTurn = start, nextSample = start + 5000
      while (performance.now() - start < durationMs) {
        if (performance.now() >= nextTurn) { await agents.turn(); nextTurn += 30_000 }
        await agents.ready()
        if (performance.now() >= nextSample) { await collector.sample('steady-state-interval'); nextSample += 5000 }
        await f.page.waitForTimeout(Math.min(500, Math.max(1, durationMs - (performance.now() - start))))
      }
    }
  } finally { await collector?.stop(); await agents.stop(); if (start) actualDurationMs = performance.now() - start }
  for (const error of collector?.artifact.errors ?? []) f.errors.push({ source: `telemetry.${error.source}`, message: error.message })
  const steadyStateAvailable = !!startup?.settled && !!collector
  const allSamples = collector?.artifact.samples ?? []
  const samples = steadyStateAvailable ? allSamples.slice(boundary).map((s: any) => ({ ...s, elapsedMs: s.elapsedMs - allSamples[boundary].elapsedMs })) : []
  const streamStats = await f.capture('stream statistics', agents.stats)
  const file = f.save('soak', { analysisVersion: 2, agentMode, steadyStateAvailable, startup: { ...startup, samples: steadyStateAvailable ? allSamples.slice(0, boundary) : allSamples }, samples, streamStats, summary: summarizeSamples(samples), requestedDurationMs: durationMs, actualDurationMs, workload: { terminals: 6, agents: 5, warmupTurns: agents.warmupTurns, turnIntervalMs: 30_000, provider: agentMode === 'real-pi' ? 'local faux/faux-1' : 'intercepted IPC', chunkIntervalMs: agentMode === 'intercepted' ? 200 : null }, status: steadyStateAvailable && !f.errors.length ? 'complete' : 'incomplete' })
  console.log(`[profile] soak mode ${agentMode}; actual ${(actualDurationMs / 1000).toFixed(2)}s; startup ${startup?.settled ? 'settled' : 'unavailable'}`)
  await f.capture('attachment', () => f.info.attach('soak', { path: file, contentType: 'application/json' }))
  await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
  if (agentMode === 'real-pi' && steadyStateAvailable) expect(streamStats?.completed).toBeGreaterThanOrEqual(5)
})
