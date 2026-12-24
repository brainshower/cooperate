// UI Performance — the canvas gesture measurement run behind perf:baseline and perf:compare — Phase 10 (REQ-005, REQ-007, REQ-009, REQ-010)
// Test Plan: ui-performance §2.3
// NO-TRACE: not a test of correctness (Test Plan §2.3). It is the run that scripts/perf-run.mjs starts for
// perf:baseline and perf:compare: it runs the profile named by CATE_PERF_* and writes the artifact. Its
// behaviour is proven by T-E-003…T-E-012 in perf-loop.spec.ts. Opt-in: playwright.config.ts ignores it
// unless E2E_INCLUDE_PERF=1.
import { test, expect } from '@playwright/test'
import { runProfile } from './fixtures/perfRun'

test('the canvas gesture measurement run writes an artifact with at least one cell',async()=>{
  test.setTimeout(60*60*1000)
  const {artifact,file}=await runProfile()
  console.log(`Performance artifact: ${file}`)
  expect(artifact.cells.length).toBeGreaterThan(0)
})
