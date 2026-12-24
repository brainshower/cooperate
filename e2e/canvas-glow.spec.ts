// UI Performance — the status glow keeps its on-screen size at every zoom — Phase 10 Stage A.2 (REQ-024)
// Test Plan: ui-performance §4.6.2
// T-E-023: the compensation is calc(px / var(--zoom)) in CSS, so only a real browser resolves it. Functional
// spec. One app per test, closed in afterEach so a failure keeps its evidence; the agent status and the zoom are set
// through the harness, and the glow is read as the computed box-shadow of the node's glow layer.
// One generated test per status and zoom (six), each launching its own app.
import { test, expect } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { seedTerminals } from './fixtures/perfSeed'

let app: ElectronApplication | undefined
async function launch() { const launched = await launchApp(); app = launched.electronApp; return launched.mainWindow }

test.afterEach(async () => { if (app) await closeApp(app); app = undefined })

for (const [label, status, rim, blur, spread] of [['working', 'running', 1, 22, 3], ['needs-input', 'waitingForInput', 1.5, 34, 10]] as const) {
  for (const zoom of [0.5, 1, 2]) {
    test(`T-E-023 a ${label} node at zoom ${zoom} keeps rim, blur and spread at the design values on screen (±1px)`, async () => {
      const page = await launch()
      await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
      const [id] = await seedTerminals(page, 1)
      const panelId = await page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.panelId, id)
      await page.evaluate(z => window.__cateE2E!.setZoom(z), zoom)
      await page.evaluate(({ p, st }) => window.__cateE2E!.seedAgentState(p, st as never), { p: panelId, st: status })
      // Poll: the box-shadow transitions for 200ms after a status or zoom change.
      await expect.poll(async () => {
        const shadow = await page.evaluate(id => {
          const el = document.querySelector(`[data-glow-for="${id}"]`) as HTMLElement | null
          return el ? getComputedStyle(el).boxShadow : ''
        }, id)
        // Computed box-shadow resolves calc() against --zoom to px in world space; on-screen = world × zoom.
        const layers = shadow.split(/,(?![^(]*\))/).map(s => s.trim())
        if (layers.length < 2) return `no status layers: ${shadow}`
        const px = (s: string) => [...s.matchAll(/(-?[\d.]+)px/g)].map(m => Number(m[1]))
        const [rimLayer, glowLayer] = layers.slice(-2)
        const rimWorld = px(rimLayer)[3], [, , blurWorld, spreadWorld] = px(glowLayer)
        const off = [rimWorld * zoom - rim, blurWorld * zoom - blur, spreadWorld * zoom - spread]
        return off.every(d => Math.abs(d) <= 1) ? 'ok' : `${label} @${zoom}: ${shadow}`
      }, { timeout: 5_000, message: `${label} glow at zoom ${zoom} keeps its design size on screen` }).toBe('ok')
    })
  }
}
