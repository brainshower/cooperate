// Extensions and artifacts — what a window shows while it loads and when it failed, at any zoom, and the reload by itself — Phase: none, a smaller feature (REQ-001, REQ-005, REQ-006, REQ-007)
// Test Plan: window-loading-status §3
// One app per test (extension fixture). A load is held, or made to fail once, by standing in for
// the main process's answer; the sizes are what the real canvas and its CSS lay out.
import { test, expect } from '@playwright/test'
import type { Locator } from 'playwright'
import { cateJson, extensionPanels, extensionsText as en, frame, installFromTerminal, launchExtensionFixture, newPanel, writeFixtureExtension, type ExtensionFixture } from './fixtures/extensions'
import { createArtifact, frameText, sample, viewer, viewerPanels, writeArtifact } from './fixtures/artifact'
import { focusPanel } from './fixtures/faux-pi'
import { runCate } from './fixtures/workspace-cli-terminal'

let f: ExtensionFixture

/** An app launch, an install from a terminal and up to two loads of 15 seconds. */
const TEST_MS = 180_000
/** A load is given up on after 15 seconds. */
const FIRST_LOAD_MS = 40_000
const SOON_MS = 15_000

test.beforeEach(async () => { f = await launchExtensionFixture() })

test.afterEach(async () => { await f?.close() })

/** Stand in for a request to the main process: `hold` never answers, `fail-once` refuses the first ask. */
const standIn = (channel: string, how: 'hold' | 'fail-once') => f.app.evaluate(({ ipcMain }, { channel, how }) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
  const answer = handlers.get(channel)!
  let asked = 0
  ipcMain.removeHandler(channel)
  ipcMain.handle(channel, (...args) => {
    if (how === 'hold') return new Promise(() => {})
    if (asked++ === 0) throw new Error('The connection was lost')
    return answer(...args)
  })
}, { channel, how })

/** How often the broken fixture has loaded: its page logs its error each time. */
async function loads(): Promise<number> {
  const { entries } = await cateJson<{ entries: Array<{ message: string }> }>(f, f.terminal, 'extension', 'logs', 'broken-fixture')
  return entries.filter(entry => entry.message.includes('The broken fixture cannot start')).length
}

async function openExtension(name: 'broken-fixture'): Promise<string> {
  const before = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'data', 'new', name, 'Thing')
  const panel = await newPanel(f.page, before)
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(window.__cateE2E!.nodeForPanel(id)!, { width: 600, height: 400 }), panel)
  return panel
}

/** Zoom, and wait until `part` is drawn at the size it is laid out at. */
async function zoomTo(zoom: number, part: Locator) {
  await f.page.evaluate(z => window.__cateE2E!.setZoom(z, true), zoom)
  await expect(part).toBeVisible()
}
const height = async (part: Locator) => Math.round((await part.boundingBox())!.height)

test('T-E-001 a loading window keeps its status readable as the canvas zooms out, and shows what fits', {
  annotation: [
    { type: 'requirement', description: 'REQ-001: When an extension has loaded for a second, the window shall show what it loads, with a progress bar.' },
    { type: 'requirement', description: 'REQ-005: While the canvas is zoomed out, the status shall keep its size on screen.' },
    { type: 'requirement', description: 'REQ-006: The window\'s size on screen shall decide which parts of the status show.' },
  ],
}, async () => {
  test.setTimeout(TEST_MS)
  await installFromTerminal(f, writeFixtureExtension(f.home, 'broken-fixture'))
  await standIn('extension:proxyUrl', 'hold')
  const panel = await openExtension('broken-fixture')
  const status = frame(f.page, panel).getByTestId('extension-loading')
  const bar = status.getByRole('progressbar')
  const title = status.getByText('Loading Thing…', { exact: true })
  const name = status.getByText('Thing', { exact: true })
  const reload = status.getByRole('button', { name: en.states.broken.reload, exact: true })

  await test.step('at 100% and 50% the whole title shows', async () => {
    await zoomTo(1, title)
    expect(await height(bar)).toBe(6)
    const line = await height(title)
    await zoomTo(0.5, title)
    await expect.poll(() => height(bar)).toBe(6)
    expect(await height(title)).toBe(line)
    await expect(name).toBeHidden()
  })

  await test.step('at 30% its name shows instead, at a readable size', async () => {
    await zoomTo(0.3, name)
    await expect(title).toBeHidden()
    await expect.poll(() => height(bar)).toBe(6)
    expect(await height(name)).toBeGreaterThanOrEqual(16)
  })

  await test.step('at 16% the bar is left and, once waiting is long, Reload', async () => {
    await zoomTo(0.16, bar)
    await expect(name).toBeHidden()
    await expect.poll(() => height(bar)).toBe(6)
    await expect(reload).toBeVisible({ timeout: SOON_MS + 5_000 })
    expect(await height(reload)).toBe(22)
  })
})

test('T-E-002 an extension that always fails says so after one reload by itself, and zoomed out keeps its warning and a Reload that works', {
  annotation: [
    { type: 'requirement', description: 'REQ-007: When an extension fails to load, the app shall load it once more by itself before it shows the failure.' },
    { type: 'requirement', description: 'REQ-006: While a failed window is small on screen, the window shall show a warning and Reload.' },
    { type: 'requirement', description: 'REQ-005: While the canvas is zoomed out, the failure message shall keep its size on screen.' },
  ],
}, async () => {
  test.setTimeout(TEST_MS)
  await installFromTerminal(f, writeFixtureExtension(f.home, 'broken-fixture'))
  const panel = await openExtension('broken-fixture')
  const broken = frame(f.page, panel).getByTestId('extension-broken')
  const fix = broken.getByRole('button', { name: en.states.broken.fix, exact: true })
  const reload = broken.getByRole('button', { name: en.states.broken.reload, exact: true })

  await expect(broken).toContainText(en.states.broken.title, { timeout: FIRST_LOAD_MS })
  await expect.poll(loads, 'once when opened, once by itself').toBe(2)

  await zoomTo(1, fix)
  const full = await height(reload)
  await zoomTo(0.3, broken.getByText(en.states.broken.short, { exact: true }))
  await expect(fix).toBeHidden()
  expect(await height(reload)).toBeGreaterThanOrEqual(full - 4)
  await zoomTo(0.16, reload)
  // The first click on a window the user isn't in goes to it, as everywhere on the canvas.
  await focusPanel(f, panel)
  await expect(broken.getByText(en.states.broken.short, { exact: true })).toBeHidden()
  await reload.click()
  await expect.poll(loads, 'once more for the click').toBe(3)
})

test('T-E-003 an artifact whose first fetch fails shows by itself', {
  annotation: [
    { type: 'requirement', description: 'REQ-007: When an artifact can\'t be fetched, the app shall ask for it once more by itself and show it, with no click.' },
  ],
}, async () => {
  test.setTimeout(TEST_MS)
  const artifact = await createArtifact(f.page, f.terminal, 'Quarterly report')
  writeArtifact(f.workspace, artifact, sample.version('Version A'))
  await runCate(f.page, f.terminal, 'artifact', 'show', artifact.id)
  await standIn('artifact:view', 'fail-once')
  await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
  await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
  const [panel] = await viewerPanels(f.page)
  await expect(viewer(f.page, panel)).toHaveAttribute('data-artifact-status', 'ready', { timeout: SOON_MS })
  expect(await frameText(f.app, f.page, panel)).toContain('Version A')
  await expect(viewer(f.page, panel).getByTestId('artifact-broken')).toHaveCount(0)
})
