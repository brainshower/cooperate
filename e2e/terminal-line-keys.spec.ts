// Terminal line editing — Mac Command arrows — Phase 27A (REQ-006, REQ-031)
// Test Plan: hotkey-review §4.1.6
// A fresh hidden app per test. Read the shell's editable line from xterm without matching its prompt.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, getNodeRect, launchApp, seedTerminal } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'

// eslint-disable-next-line playwright/no-skipped-test -- REQ-006 applies only to macOS
test.skip(process.platform !== 'darwin', 'Command line editing is macOS only')

let app: ElectronApplication
let page: Page
let terminal: string
let names: Record<string, string>
const line = () => page.evaluate(id => window.__cateE2E!.terminalText(id), terminal)
const selected = () => page.evaluate(labels => window.__cateE2E!.nodes().filter(n => n.selected).map(n => labels[n.id]), names)

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  await page.evaluate(() => {
    const h = window.__cateE2E!
    h.showCanvas()
    h.clearCanvas()
  })
  terminal = await seedTerminal(page, { x: 400, y: 50 })
  names = { [terminal]: 'terminal' }
  for (const [direction, point] of Object.entries({ left: { x: -250, y: 50 }, right: { x: 1050, y: 50 }, below: { x: 400, y: 450 } })) {
    const hint = await page.evaluate(p => window.__cateE2E!.createEditor(p), point)
    const node = await page.waitForFunction(id => window.__cateE2E!.nodes().find(n => n.id === id || n.panelId === id), hint)
    const id = (await node.jsonValue())!.id
    names[id] = direction
    await page.evaluate(({ id, point }) => window.__cateE2E!.moveNode(id, point), { id, point })
  }
  await page.evaluate(id => {
    const h = window.__cateE2E!
    h.moveNode(id, { x: 400, y: 50 })
    h.resizeNode(id, { width: 500, height: 300 })
    h.setZoom(1)
    h.resetViewport()
  }, terminal)
  await settleCamera(page)
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalPtyId(id), terminal)).toBeTruthy()
  // The headless login shell may echo control bytes literally. Start an
  // interactive readline session with no startup files or custom bindings.
  await page.evaluate(id => window.__cateE2E!.writeTerminal(id,
    "exec env INPUTRC=/dev/null TERM=xterm-256color PS1=line-'ready ' /bin/bash --noprofile --norc -i\r"), terminal)
  await expect.poll(line).toContain('line-ready')
  const rect = (await getNodeRect(page, terminal))!
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await page.keyboard.type('middle')
  await expect.poll(line).toContain('middle')
  await expect.poll(selected).toStrictEqual(['terminal'])
})

test.afterEach(async () => { if (app) await closeApp(app) })

test('T-E-27A.6.01 Command Left and Right edit the same terminal line', {
  annotation: [
    { type: 'requirement', description: 'REQ-006: When a Mac terminal has focus, the Command Left and Right keys shall move to the line start and end without changing windows.' },
    { type: 'requirement', description: 'REQ-031: The first run shall record which window each chord selects before the change.' },
  ],
}, async () => {
  await test.step('Insert at the start', async () => {
    await page.keyboard.press('Meta+ArrowLeft')
    await page.keyboard.type('a')
    expect.soft(await selected(), 'Command Left keeps the terminal selected').toStrictEqual(['terminal'])
    await expect.soft.poll(line).toContain('amiddle')
  })

  await test.step('Append at the end', async () => {
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.type('z')
    expect(await selected(), 'Command Right keeps the terminal selected').toStrictEqual(['terminal'])
    await expect.poll(line).toContain('amiddlez')
  })
})

test('T-E-27A.6.02 Command Down selects the window below the terminal', {
  annotation: { type: 'requirement', description: 'REQ-006: When a Mac terminal has focus, the Command Down key shall select the window below.' },
}, async () => {
  await page.keyboard.press('Meta+ArrowDown')
  await expect.poll(selected).toStrictEqual(['below'])
})
