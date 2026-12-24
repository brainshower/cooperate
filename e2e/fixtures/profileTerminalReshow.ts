import { expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { ProfileContext } from './profileLane'
import { positiveNumber } from './profileLane'
import { startCpu } from './profileCpu'
import { writeProfileReport } from '../../scripts/profile-report.mjs'

type TerminalPhase = {
  kind: string
  terminalCount: number
  completedReshows: number
  summaries: Record<string, any> | null
}

async function terminalStates(f: ProfileContext, panelIds: string[]) {
  return f.page.evaluate(ids => ids.map(panelId => {
    const probeWindow = window as typeof window & {
      __profileTerminalContainers?: { ids: WeakMap<Element, number>; next: number }
    }
    const probe = probeWindow.__profileTerminalContainers ??= { ids: new WeakMap(), next: 1 }
    const host = document.querySelector(`[data-panel-host="${panelId}"]`)
    const container = host?.querySelector<HTMLElement>('[data-terminal-render-box]')
    if (container && !probe.ids.has(container)) probe.ids.set(container, probe.next++)
    const terminal = host?.querySelector('.xterm')
    const rect = terminal?.getBoundingClientRect()
    return {
      ...window.__cateE2E!.terminalStartupState(panelId),
      mounted: !!terminal,
      visible: !!rect && rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight,
      width: rect?.width ?? null, height: rect?.height ?? null,
      containerId: container ? probe.ids.get(container)! : null,
      containerWidth: container?.clientWidth ?? null,
      containerHeight: container?.clientHeight ?? null,
      containerRect: container?.getBoundingClientRect().toJSON() ?? null,
      terminalRect: rect?.toJSON() ?? null,
      dpr: devicePixelRatio,
    }
  }), panelIds)
}

async function waitVisibility(f: ProfileContext, panelIds: string[], visible: boolean) {
  try {
    await expect.poll(async () => (await terminalStates(f, panelIds)).every(state =>
      state.ready && state.visible === visible && state.mounted === visible,
    ), { timeout: 15_000, intervals: [50, 100, 200] }).toBe(true)
  } catch (error) {
    f.save('terminal-visibility-failure', {
      samples: [], status: 'incomplete', expectedVisible: visible,
      states: await terminalStates(f, panelIds),
      viewport: await f.page.evaluate(() => window.__cateE2E!.viewport()),
    })
    throw error
  }
  // Let the reattached renderer paint before the next hide can cancel its work.
  await f.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  return terminalStates(f, panelIds)
}

// A ready PTY alone does not mean the login shell has finished writing. Require
// a round-trip marker, then a full second with an unchanged terminal buffer.
async function waitIdle(f: ProfileContext, panelIds: string[]) {
  for (const [index, panelId] of panelIds.entries()) {
    const marker = `profile-ready-${index}`
    await f.page.evaluate(({ panelId, index }) => {
      window.__cateE2E!.writeTerminal(panelId, `printf 'profile-%s\\n' 'ready-${index}'\r`)
    }, { panelId, index })
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.terminalText(id), panelId), { timeout: 15_000 }).toContain(marker)
  }
  let previous = '', unchangedSince = Date.now()
  await expect.poll(async () => {
    const current = await f.page.evaluate(ids => JSON.stringify(ids.map(id => window.__cateE2E!.terminalText(id))), panelIds)
    if (current !== previous) { previous = current; unchangedSince = Date.now() }
    return Date.now() - unchangedSince >= 1000
  }, { timeout: 15_000, intervals: [250] }).toBe(true)
}

export async function terminalReshow(f: ProfileContext) {
  const terminalCount = positiveNumber('PROFILE_TERMINALS', 6, true)
  const repeats = positiveNumber('PROFILE_RESHOW_REPEATS', 10, true)
  const panelIds: string[] = []
  const phases: Record<string, TerminalPhase> = {}
  const operations: Record<string, unknown>[] = []
  let readyBeforeReshow: Awaited<ReturnType<typeof terminalStates>> = []
  let complete = false

  async function phase(name: string, kind: string, ids: string[], action: (result: TerminalPhase) => Promise<void>) {
    const dir = path.join(f.dir, name)
    mkdirSync(dir, { recursive: true })
    const context: ProfileContext = { ...f, dir, save: (artifact, value) => f.save(`${name}/${artifact}`, { ...value, kind: artifact }) }
    const result: TerminalPhase = { kind, terminalCount: ids.length, completedReshows: 0, summaries: null }
    phases[name] = result
    const stop = await startCpu(context, { scenario: 'terminal-reshow', phase: name, terminalCount, repeats })
    try { await action(result) }
    finally { result.summaries = await stop() }
  }

  try {
    await phase('creation', 'creation', panelIds, async result => {
      for (let index = 0; index < terminalCount; index++) {
        const panelId = await f.page.evaluate(({ index, count }) => {
          const h = window.__cateE2E!
          const cols = Math.min(3, count), rows = Math.ceil(count / cols)
          const size = h.viewport().containerSize
          const nodeId = h.createTerminal({
            x: 30 + (index % cols) * Math.min(450, Math.max(1, (size.width - 480) / Math.max(1, cols - 1))),
            y: 30 + Math.floor(index / cols) * Math.min(320, Math.max(1, (size.height - 350) / Math.max(1, rows - 1))),
          })
          h.resizeNode(nodeId, { width: 420, height: 280 })
          return h.nodes().find(node => node.id === nodeId)!.panelId
        }, { index, count: terminalCount })
        panelIds.push(panelId)
      }
      await waitVisibility(f, panelIds, true)
      result.terminalCount = panelIds.length
    })
    await waitIdle(f, panelIds)
    readyBeforeReshow = await terminalStates(f, panelIds)

    const canvas = f.page.locator('[data-canvas-container]:visible').first()
    const bounds = await canvas.boundingBox()
    if (!bounds) throw new Error('Terminal re-show: canvas has no visible bounds')
    // Hit-test an interior empty point and click to focus the canvas. The
    // selected terminal otherwise owns scrolling within its content, and a
    // corner may overlap native window chrome or an overlay.
    const pointer = await canvas.evaluate(element => {
      const rect = element.getBoundingClientRect()
      for (const [fx, fy] of [[0.9, 0.5], [0.9, 0.8], [0.5, 0.8], [0.1, 0.8]]) {
        const x = rect.x + rect.width * fx, y = rect.y + rect.height * fy
        const target = document.elementFromPoint(x, y)
        if (target?.closest('[data-canvas-container]') === element && !target.closest('[data-node-id], button, input')) return { x, y }
      }
      throw new Error('Terminal re-show: no empty canvas input point')
    })
    await f.page.mouse.click(pointer.x, pointer.y)
    // Canvas culling keeps one viewport of overscan. Move only just past the
    // rightmost node, so IO hides every terminal without React unmounting one.
    const pan = await f.page.evaluate(ids => {
      const h = window.__cateE2E!, viewport = h.viewport()
      const nodes = h.nodes().filter(node => ids.includes(node.panelId))
      const rightEdges = nodes.map(node => (node.origin.x + node.size.width) * viewport.zoom + viewport.offset.x)
      return {
        distance: Math.max(...rightEdges) + 20,
        cullingLimit: Math.min(...rightEdges) + viewport.containerSize.width,
        initialViewport: viewport,
      }
    }, panelIds)
    expect(pan.distance, 'pan must hide nodes within the canvas culling overscan').toBeLessThan(pan.cullingLimit)
    const stableContainers = (states: Awaited<ReturnType<typeof terminalStates>>) => states.map(state => ({
      panelId: state.panelId, containerId: state.containerId,
      width: state.containerWidth, height: state.containerHeight, dpr: state.dpr,
    }))
    const expectedContainers = stableContainers(readyBeforeReshow)
    expect(expectedContainers.every(state => state.containerId !== null)).toBe(true)
    await phase('canvas-reshow', 'canvas-reshow', panelIds, async result => {
      for (let cycle = 0; cycle < repeats; cycle++) {
        const operation: Record<string, unknown> = { mode: 'canvas', cycle: cycle + 1, pan, pointer, status: 'started' }
        operations.push(operation)
        await f.page.mouse.wheel(pan.distance, 0)
        await f.page.waitForTimeout(100)
        operation.hiddenViewport = await f.page.evaluate(() => window.__cateE2E!.viewport())
        operation.hiddenInitialStates = await terminalStates(f, panelIds)
        const hidden = await waitVisibility(f, panelIds, false)
        operation.hidden = hidden
        expect((operation.hiddenViewport as typeof pan.initialViewport).offset.x).toBeCloseTo(pan.initialViewport.offset.x - pan.distance, 0)
        expect(stableContainers(hidden), 'hidden render boxes must remain mounted at the same size/DPR').toEqual(expectedContainers)
        await f.page.mouse.wheel(-pan.distance, 0)
        const shown = await waitVisibility(f, panelIds, true)
        operation.shown = shown
        operation.shownViewport = await f.page.evaluate(() => window.__cateE2E!.viewport())
        expect((operation.shownViewport as typeof pan.initialViewport).offset.x).toBeCloseTo(pan.initialViewport.offset.x, 0)
        expect(stableContainers(shown), 'canvas re-show must reuse the original render boxes').toEqual(expectedContainers)
        result.completedReshows += shown.length
        operation.status = 'complete'
      }
    })

    // Moving to a different container is setup, not a plain re-show. A spare
    // editor is the away tab, so each measured click-back shows exactly one PTY.
    const awayId = await f.page.evaluate(ids => {
      const h = window.__cateE2E!
      for (const id of ids) h.movePanelToZone(id, 'right')
      const editor = h.createEditor({ x: 50, y: 50 })
      const panelId = h.nodes().find(node => node.id === editor)?.panelId ?? editor
      h.movePanelToZone(panelId, 'right')
      return panelId
    }, panelIds)
    await f.page.locator(`[data-panel-host="${awayId}"] .monaco-editor`).waitFor()
    for (const [index, panelId] of panelIds.entries()) {
      const tab = f.page.locator(`[data-tab-panel-id="${panelId}"]`)
      const awayTab = f.page.locator(`[data-tab-panel-id="${awayId}"]`)
      await tab.click()
      await waitVisibility(f, [panelId], true)
      await waitIdle(f, [panelId])
      await phase(`dock-reshow-${index + 1}`, 'dock-reshow', [panelId], async result => {
        for (let cycle = 0; cycle < repeats; cycle++) {
          await awayTab.click()
          const hidden = await waitVisibility(f, [panelId], false)
          await tab.click()
          const shown = await waitVisibility(f, [panelId], true)
          result.completedReshows++
          operations.push({ mode: 'dock', panelId, cycle: cycle + 1, hidden, shown })
        }
      })
    }
    complete = true
  } finally {
    const file = f.save('terminal-reshow', {
      terminalCount, repeats, panelIds, readyBeforeReshow, phases, operations, samples: [],
      idleDefinition: 'PTY round-trip marker followed by one second of unchanged xterm buffer',
      canvasValidity: 'Every hidden and shown render box must retain its original WeakMap identity, dimensions, and DPR; no culling remounts accepted.',
      costSemantics: 'Sampled CPU per observed terminal re-show; includes hide/show input and visibility checks. Container moves and dock preselection excluded.',
      status: complete && !f.errors.length ? 'complete' : 'incomplete',
    })
    await f.capture('attachment', () => f.info.attach('terminal-reshow', { path: file, contentType: 'application/json' }))
    await f.capture('report', async () => writeProfileReport(process.env.CATE_PROFILE_OUT ?? '/tmp/cate-profile'))
    await f.capture('terminal container probe cleanup', () => f.page.evaluate(() => {
      delete (window as typeof window & { __profileTerminalContainers?: unknown }).__profileTerminalContainers
    }))
  }
}
