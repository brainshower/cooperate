// Worktree territory — mount, pan, zoom, move and scissor in a hidden renderer — Phase 10 (REQ-037)
// Test Plan: ui-performance §4.7.9
// T-E-032 covers the existing territory scenarios. Each generated test uses its own app.
// =============================================================================
// Worktree-terrace performance stress test — drives the WebGL "territory" layer
// (and its screen-space scissor) under load and measures the cost.
//
// The terrace is a full-screen fragment-shader field (domain-warp + per-panel
// SDF loop + per-worktree colour blend) that redraws on every pan / zoom / drag
// frame while worktrees are present. These scenarios make it render (2+ live
// worktrees, panels tagged into them) and then bracket pan / zoom / drag with
// the shared perf harness, reporting:
//   - renderer FPS + long tasks (>50ms main-thread blocks = visible jank)
//   - peak per-process CPU (GPU = the shader cost; Tab = renderer)
//   - territory draws/sec and the scissor's shaded-vs-full-canvas area ratio
//     (territoryDraw / territoryScissorKpx / territoryFullKpx, instrumented in
//     territoryGL.draw under CATE_PERF=1)
//
// Thresholds are deliberately GENEROUS — they only catch egregious regressions
// (sub-20fps drags, multi-second freezes, the terrace silently not rendering).
// The printed report is the point: it gives before/after numbers for the GL
// shader cost and proves the scissor clips empty regions.
//
// GL is the primary path; if WebGL2 / fragment-highp is unavailable the layer
// falls back to CPU and the GL-only scissor assertions are skipped (reported).
//
// Run:  npm run build && npx playwright test e2e/worktree-territory-perf.spec.ts
// =============================================================================

import { seedWorktreeWorld as seedWorktreeWorldOnPage } from './fixtures/perfSeed'
import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page
// Preserve the original stress load; shared seeding helpers do not own it.
const LOAD = 20
const SAMPLE_INTERVAL_MS = 400
const FPS_FLOOR = 20
const MIN_LIVE_PANELS = 5
const seedWorktreeWorld = (count: number, groups: number, spread: boolean) => seedWorktreeWorldOnPage(page, count, groups, spread)

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ perf: true }))
  await page.waitForFunction(() => typeof window.__catePerf === 'object')
  await page.evaluate(() => { window.__cateE2E!.clearCanvas(); window.__cateE2E!.setZoom(1); window.__cateE2E!.resetViewport() })
})

test.afterEach(async () => closeApp(app))

// -----------------------------------------------------------------------------
// Measurement harness (terrace-focused: adds territory draw/scissor counters and
// peak GPU/renderer CPU to the FPS + long-task signals).
// -----------------------------------------------------------------------------

interface TerritoryMeasurement {
  label: string
  secs: number
  fps: number
  longTasks: { count: number; maxMs: number }
  /** territoryGL.draw calls over the window. */
  draws: number
  paints: number
  drawsPerSec: number
  /** Mean shaded-area fraction (scissor rect ÷ full canvas) across drawn frames;
   *  null when nothing drew (CPU fallback / no coverage). 1 = no clipping. */
  scissorRatio: number | null
  perProcCpu: Record<string, number>
  /** Panels actually feeding the terrace (tagged + mounted). The shader's
   *  per-fragment primitive loop is O(this), NOT O(total seeded) — off-screen
   *  nodes are culled out, so this is the real shader load. */
  livePanels: number
  /** Mounted canvas nodes (DOM) — what the viewport cull left on screen. */
  mountedNodes: number
}

async function measureTerritory(
  label: string,
  durationMs: number,
  action: () => Promise<void>,
): Promise<TerritoryMeasurement> {
  const before = await page.evaluate(() => ({
    t: performance.now(),
    rc: window.__catePerf!.renderCounts(),
  }))
  await page.evaluate(() => window.__catePerf!.resetWindow())

  const perProcCpu: Record<string, number> = {}
  const actionP = action()
  const polls = Math.max(1, Math.round(durationMs / SAMPLE_INTERVAL_MS))
  for (let i = 0; i < polls; i++) {
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Each sample measures CPU over a fixed interval.
    await page.waitForTimeout(SAMPLE_INTERVAL_MS)
    const snap = await page.evaluate(() => window.electronAPI!.perfGetSnapshot())
    if (snap) for (const p of snap.procs) perProcCpu[p.type] = Math.max(perProcCpu[p.type] ?? 0, p.cpu)
  }
  await actionP

  const after = await page.evaluate(() => ({
    t: performance.now(),
    rc: window.__catePerf!.renderCounts(),
    fps: window.__catePerf!.fps(),
    longTasks: window.__catePerf!.longTasks(),
    livePanels: window.__cateE2E!.worktreeDebug().taggedNodes,
  }))

  const secs = Math.max(0.001, (after.t - before.t) / 1000)
  const d = (k: string) => (after.rc[k] ?? 0) - (before.rc[k] ?? 0)
  const draws = d('territoryDraw')
  const scissorKpx = d('territoryScissorKpx')
  const fullKpx = d('territoryFullKpx')
  return {
    label,
    secs: Math.round(secs * 10) / 10,
    fps: after.fps,
    longTasks: after.longTasks,
    draws,
    paints: d('territoryPaint'),
    drawsPerSec: Math.round(draws / secs),
    scissorRatio: fullKpx > 0 ? Math.round((scissorKpx / fullKpx) * 100) / 100 : null,
    perProcCpu,
    livePanels: after.livePanels,
    mountedNodes: await page.getByTestId(/^canvas-node-/).count(),
  }
}

function report(m: TerritoryMeasurement): void {
  const procs = Object.entries(m.perProcCpu).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}%`).join('  ')
  const ratio = m.scissorRatio == null ? 'n/a (no GL draws)' : `${Math.round(m.scissorRatio * 100)}% of canvas`
  // eslint-disable-next-line no-console
  console.log([
    '',
    `──────── TERRACE PERF: ${m.label}  (${m.secs}s window) ────────`,
    `  live panels in terrace: ${m.livePanels}    mounted nodes: ${m.mountedNodes}`,
    `  fps: ${m.fps}    longtasks: ${m.longTasks.count} (max ${Math.round(m.longTasks.maxMs)}ms)`,
    `  territory draws: ${m.draws} (${m.drawsPerSec}/s)    scissor shaded: ${ratio}`,
    `  peak cpu by process:  ${procs || '(none)'}`,
    '────────────────────────────────────────────',
  ].join('\n'))
}

// -----------------------------------------------------------------------------
// Seeding: a worktree "world" — terminals laid on a grid, split across N
// worktrees, with the terrace engaged.
// -----------------------------------------------------------------------------

const GROUPS = 4

/** Seed `count` terminals on a grid (tight `spread:false` cluster, or spread far
 *  apart), split round-robin across `groups` worktrees with the terrace on. */
/** Clear seeded nodes between scenarios so counts/layout don't accumulate. */
async function resetWorld(): Promise<void> {
  await page.evaluate(() => {
    const h = window.__cateE2E!
    h.setZoom(1)
    h.resetViewport()
  })
}

/** Zoom out + settle so the whole seeded cluster clears the viewport cull and
 *  mounts — otherwise off-screen panels are culled and never reach the shader,
 *  so the terrace would only ever render the few panels visible at zoom 1. */
async function zoomOut(zoom = 0.4): Promise<void> {
  await page.evaluate((z) => { window.__cateE2E!.setZoom(z); window.__cateE2E!.resetViewport() }, zoom)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.worktreeDebug().taggedNodes)).toBeGreaterThan(0)
}

// -----------------------------------------------------------------------------
// Scenarios
// -----------------------------------------------------------------------------

const glCanvas = () => page.getByTestId('worktree-territory')
const cpuCanvas = () => page.getByTestId('worktree-territory-cpu')

async function paintedTerritory(draws: number, paints: number): Promise<boolean> {
  if (await glCanvas().isVisible()) return draws > 0
  if (paints === 0 || !await cpuCanvas().isVisible()) return false
  return cpuCanvas().evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
    return data?.some((alpha, index) => index % 4 === 3 && alpha > 0) ?? false
  })
}

async function stressChecks(sample: TerritoryMeasurement, longTaskLimit: number) {
  report(sample)
  return {
    territoryPainted: await paintedTerritory(sample.draws, sample.paints),
    enoughLivePanels: sample.livePanels >= MIN_LIVE_PANELS,
    frameRateAboveFloor: sample.fps > FPS_FLOOR,
    longTasksBelowLimit: sample.longTasks.maxMs < longTaskLimit,
    glScissorMeasured: !await glCanvas().isVisible() || sample.scissorRatio !== null,
  }
}

const stressExpected = {
  territoryPainted: true,
  enoughLivePanels: true,
  frameRateAboveFloor: true,
  longTasksBelowLimit: true,
  glScissorMeasured: true,
}

interface TerritoryScenario {
  title: string
  requirements: { type: 'requirement'; description: string }[]
  expected: Record<string, boolean>
  measure: () => Promise<Record<string, boolean>>
}

const scenarios: TerritoryScenario[] = [
  {
    title: 'terrace engages for multiple live worktrees',
    requirements: [
      { type: 'requirement', description: 'REQ-037: When multiple distinct worktrees are live in a hidden canvas, the app shall mount and paint their territory.' },
    ],
    expected: { liveWorktrees: true, distinctGroups: true, territoryPainted: true },
    async measure() {
      await seedWorktreeWorld(LOAD, GROUPS, false)
      await zoomOut()
      await page.waitForFunction(() => (window.__catePerf!.renderCounts().territoryPaint ?? 0) > 0)
      const info = await page.evaluate(() => ({
        debug: window.__cateE2E!.worktreeDebug(),
        counts: window.__catePerf!.renderCounts(),
      }))
      return {
        liveWorktrees: info.debug.liveWorktrees >= 2,
        distinctGroups: info.debug.distinctGroups >= 2,
        territoryPainted: await paintedTerritory(info.counts.territoryDraw ?? 0, info.counts.territoryPaint ?? 0),
      }
    },
  },
  {
    title: 'terrace pan stress paints throughout a viewport sweep',
    requirements: [
      { type: 'requirement', description: 'REQ-037: While panning a hidden canvas, the app shall paint worktree territory.' },
      { type: 'requirement', description: 'REQ-037: While panning a hidden canvas with at least five live panels, the app shall exceed 20 frames per second and keep the longest task below two seconds.' },
    ],
    expected: stressExpected,
    async measure() {
      await seedWorktreeWorld(LOAD, GROUPS, false)
      await zoomOut()
      const sample = await measureTerritory('terrace pan (90 frames)', 2000, () => page.evaluate(async () => {
        const h = window.__cateE2E!
        const raf = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        for (let i = 0; i < 90; i++) {
          h.setViewport({ x: Math.round(220 * Math.sin(i / 6)), y: Math.round(160 * Math.cos(i / 9)) })
          await raf()
        }
      }))
      return stressChecks(sample, 2000)
    },
  },
  {
    title: 'terrace zoom stress paints throughout a zoom sweep',
    requirements: [
      { type: 'requirement', description: 'REQ-037: While zooming a hidden canvas, the app shall paint worktree territory.' },
      { type: 'requirement', description: 'REQ-037: While zooming a hidden canvas with at least five live panels, the app shall exceed 20 frames per second and keep the longest task below two seconds.' },
    ],
    expected: stressExpected,
    async measure() {
      await seedWorktreeWorld(LOAD, GROUPS, false)
      await zoomOut()
      const sample = await measureTerritory('terrace zoom (90 frames)', 2000, () => page.evaluate(async () => {
        const h = window.__cateE2E!
        const raf = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        for (let i = 0; i < 90; i++) {
          h.setZoom(0.4 + 0.2 * Math.sin(i / 7))
          await raf()
        }
      }))
      return stressChecks(sample, 2000)
    },
  },
  {
    title: 'terrace node-move stress paints as node geometry changes',
    requirements: [
      { type: 'requirement', description: 'REQ-037: While a node moves on a hidden canvas, the app shall paint worktree territory.' },
      { type: 'requirement', description: 'REQ-037: While a node moves on a hidden canvas with at least five live panels, the app shall exceed 20 frames per second and keep the longest task below 2.5 seconds.' },
    ],
    expected: stressExpected,
    async measure() {
      await seedWorktreeWorld(LOAD, GROUPS, false)
      await zoomOut()
      const nodes = await page.evaluate(() => window.__cateE2E!.nodes())
      const first = nodes[0]
      if (!first) throw new Error('The seeded terrace world has no nodes to move')
      const sample = await measureTerritory('terrace node move (90 frames)', 2000, () => page.evaluate(async ({ id, origin }) => {
        const h = window.__cateE2E!
        const raf = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        for (let i = 0; i < 90; i++) {
          const angle = i / 90 * Math.PI * 2
          h.moveNode(id, { x: origin.x + Math.cos(angle) * 160, y: origin.y + Math.sin(angle) * 130 })
          await raf()
        }
        h.moveNode(id, origin)
      }, { id: first.id, origin: first.origin }))
      return stressChecks(sample, 2500)
    },
  },
  {
    title: 'terrace scissor shades a smaller fraction for a compact cluster',
    requirements: [
      { type: 'requirement', description: 'REQ-037: Where WebGL renders worktree territory in a hidden canvas, the app shall shade a smaller viewport fraction for a compact cluster than for a wide one.' },
    ],
    expected: { bothViewsPainted: true, compactViewShadesLess: true },
    async measure() {
      await seedWorktreeWorld(6, 2, false)
      await resetWorld()
      // eslint-disable-next-line playwright/no-standalone-expect -- This scenario runs inside the generated test step.
      await expect.poll(async () => await glCanvas().isVisible() || await cpuCanvas().isVisible()).toBe(true)
      // eslint-disable-next-line playwright/no-skipped-test -- Scissor geometry belongs to the WebGL path.
      test.skip(!await glCanvas().isVisible(), 'WebGL territory backend is unavailable')
      const jiggle = (zoom: number) => page.evaluate(async (value) => {
        const h = window.__cateE2E!
        h.setZoom(value); h.resetViewport()
        const raf = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        for (let i = 0; i < 24; i++) {
          h.setViewport({ x: i % 6 - 3, y: i % 4 - 2 })
          await raf()
        }
      }, zoom)
      const wide = await measureTerritory('scissor · full viewport (zoom 1.6)', 1200, () => jiggle(1.6))
      const compact = await measureTerritory('scissor · compact cluster (zoom 0.3)', 1200, () => jiggle(0.3))
      report(wide)
      report(compact)
      return {
        bothViewsPainted: wide.draws > 0 && compact.draws > 0,
        compactViewShadesLess: compact.scissorRatio !== null && wide.scissorRatio !== null && compact.scissorRatio < wide.scissorRatio,
      }
    },
  },
]

for (const scenario of scenarios) {
  test(`T-E-032 ${scenario.title}`, {
    tag: '@perf',
    annotation: scenario.requirements,
  }, async () => {
    const actual = await test.step(scenario.title, scenario.measure)

    expect(actual).toStrictEqual(scenario.expected)
  })
}
