// Request pointer — while an agent is requesting access to another window, an arrow runs from the agent's window to that window on the canvas, with Show Agent Activity on or off, until the request is answered
// NO-TRACE: Smaller Features, no phase Test Plan. Requirements: Asking For Access Animation (REQ-1–REQ-5; case table in its Tests section).
// Real Pi on a scripted faux provider (writeFauxExtension) in an Agent window placed through the harness,
// as pi-terminal-control.spec.ts does: the agent selects a terminal the user opened and asks for it with
// terminal_acquire, which raises a claim-return-request. The board fixture gives each test its own app,
// workspace and profile. The pointer is read from its display layer ([data-relation-layer="request"], a
// documented data-* contract) and its ends from __cateE2E.requestPointers().

import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { E2E_TIMEOUT_180000_MS, E2E_TIMEOUT_10000_MS } from './fixtures/timeouts'
import { settleCamera } from './fixtures/camera'
import { writeFauxExtension } from '../src/test/piHarness/fauxExtension'

let f: BoardFixture | undefined

test.afterEach(async () => { await f?.close(); f = undefined })

const NARRATIVE = 'Run a harmless command in this visible terminal'
const pointerLayer = (page: Page) => page.locator('[data-relation-layer="request"]')
const pointer = (page: Page) => pointerLayer(page).locator('[data-relation-pulse-verb="requestAccess"]')
const requestRow = (page: Page) => page.getByRole('region', { name: 'Needs Input' }).locator('[data-interrupt-id]').filter({ hasText: 'claim-return-request' })
const pointerEnds = (page: Page) => page.evaluate(() => Object.values(window.__cateE2E!.requestPointers()).flat().map(p => ({ from: p.from, to: p.to, held: p.held })))

interface Scene { terminalNode: string; terminalId: string; agentNode: string; agentPanel: string }

/** A terminal the user opened at the left and an Agent window at the right, on a faux model. */
async function arrange(fixture: BoardFixture): Promise<Scene> {
  return test.step('open a terminal and an Agent window on the canvas', async () => {
    const terminalNode = await fixture.page.evaluate(() => {
      const harness = window.__cateE2E!
      const id = harness.createTerminal({ x: 300, y: 140 })
      const { height } = harness.nodes().find(node => node.id === id)!.size
      // Keep the terminal separate from the agent window.
      harness.resizeNode(id, { width: 450, height })
      return id
    })
    const terminalId = await fixture.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId ?? id, terminalNode)
    await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.terminalPtyId(id), terminalNode)).toBeTruthy()
    const scripts = path.join(fixture.workspace, '.request-pointer-provider')
    await mkdir(scripts)
    const extension = await writeFauxExtension(scripts, [
      { type: 'tool', name: 'terminal_select', args: { panelId: terminalId }, resultIncludes: terminalId, then: 'Selected.', continue: true },
      { type: 'tool', name: 'terminal_acquire', args: { narrative: NARRATIVE }, resultIncludes: 'interruptId', then: 'Waiting for ownership.' },
      { type: 'message', text: 'Noted.' },
    ])
    const source = (await readFile(extension, 'utf8'))
      .replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
    const extensions = path.join(fixture.workspace, '.cooperate/agent/extensions')
    await mkdir(extensions, { recursive: true })
    await writeFile(path.join(extensions, 'request-pointer-faux.ts'), source)
    await fixture.app.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('auth:status')
      ipcMain.handle('auth:status', () => [{ id: 'faux', connected: true }])
      ipcMain.removeHandler('auth:verify')
      ipcMain.handle('auth:verify', () => ({ id: 'faux', health: 'ok' }))
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
    })
    await fixture.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
    const agentPanel = await fixture.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 1100, y: 140 }))
    const agentNode = await fixture.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)?.id ?? '', agentPanel)
    return { terminalNode, terminalId, agentNode, agentPanel }
  }, { box: true })
}

/** The agent asks for the terminal; the request reaches Needs Input. */
async function agentAsksForTerminal(fixture: BoardFixture, scene: Scene): Promise<void> {
  await test.step('the agent asks for the terminal', async () => {
    await fixture.page.evaluate(async id => {
      await window.electronAPI.agentSetModel(id, { provider: 'faux', model: 'faux-1' })
      await window.electronAPI.agentPrompt(id, 'Use the existing visible terminal for a harmless command.')
    }, scene.agentPanel)
    await expect(requestRow(fixture.page)).toHaveCount(1, { timeout: 60_000 })
  }, { box: true })
}

/** Open the request's slideout from its Needs Input row. */
async function openRequest(fixture: BoardFixture) {
  return test.step('reveal the request', async () => {
    await requestRow(fixture.page).getByRole('button', { name: /^Reveal/ }).click()
    await settleCamera(fixture.page)
    const sheet = fixture.page.locator('[data-question-slideout]').filter({ hasText: NARRATIVE })
    await expect(sheet).toBeVisible()
    await sheet.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    return sheet
  }, { box: true })
}

test('AUX-request-pointer-held an arrow runs from the agent window to the requested terminal with Show Agent Activity off, stays while the request waits, and goes after Grant ownership', { annotation: [
  { type: 'requirement', description: 'REQ-1: While the request waits with Show Agent Activity off, the arrow shall point from the agent to the requested terminal.' },
  { type: 'requirement', description: 'REQ-4: When the user grants ownership, the request arrow shall disappear.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  f = await launchBoardFixture()
  // Leave room for the approval beside the asking agent.
  await f.page.setViewportSize({ width: 2000, height: 1000 })
  const scene = await arrange(f)
  await expect(f.page.locator('[data-relation-layer="arrows"]')).toHaveCount(0)

  await agentAsksForTerminal(f, scene)

  await test.step('the arrow points from the agent window to the terminal, labelled, with the activity mode still off', async () => {
    await expect(pointer(f!.page)).toHaveCount(1)
    expect(await pointerEnds(f!.page)).toStrictEqual([{ from: scene.agentNode, to: scene.terminalNode, held: true }])
    await expect(f!.page.locator('[data-relation-layer="request-labels"] [data-relation-label]')).toHaveText('requesting access')
    await expect(f!.page.locator('[data-relation-layer="arrows"]')).toHaveCount(0)
  })

  await test.step('the waiting line is dashed in the agent\'s colour and ends in an arrowhead at the terminal', async () => {
    await expect(pointer(f!.page).locator('.relation-request-line')).toHaveAttribute('stroke-dasharray', /^[\d.]+ [\d.]+$/)
    await expect(pointer(f!.page).locator('[data-relation-arrow]')).toBeVisible()
  })

  await test.step('the approval opens beside the asking agent and the arrowhead lands on the terminal', async () => {
    const panel = f!.page.getByTestId('question-slideout').filter({ hasText: NARRATIVE })
    await expect(panel).toHaveAttribute('data-placement', 'outside')
    await expect(panel).toHaveAttribute('data-question-slideout', new RegExp(':' + scene.agentPanel + '$'))
    // Terminal approvals live with the asker. The target has no panel extending its right edge.
    const outerEdge = await f!.page.evaluate(id => {
      const node = window.__cateE2E!.nodes().find(item => item.id === id)!
      return node.origin.x + node.size.width
    }, scene.terminalNode)
    await expect.poll(async () => Math.round((await f!.page.evaluate(() => Object.values(window.__cateE2E!.requestPointers()).flat()[0]?.ends?.to.x ?? 0)))).toBe(Math.round(outerEdge))
  })

  await test.step('it is still lit after the travel and fade time of an activity pulse', async () => {
    // Activity pulses are gone 3.4 s after launch; nothing signals "still there", so wait past that once.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving persistence needs elapsed time beyond the activity lifetime
    await f!.page.waitForTimeout(4_000)
    await expect(pointer(f!.page)).toHaveCount(1)
    expect(await pointer(f!.page).locator('.relation-request-line').evaluate(el => getComputedStyle(el).opacity)).toBe('1')
  })

  await test.step('Grant ownership: the arrow fades out', async () => {
    await f!.page.getByTestId('question-slideout').getByRole('button', { name: 'Grant ownership' }).click()
    await expect(requestRow(f!.page)).toHaveCount(0)
    await expect(pointerLayer(f!.page)).toHaveCount(0, { timeout: E2E_TIMEOUT_10000_MS })
  })
})

test('AUX-request-pointer-activity-on the arrow also shows while Show Agent Activity is on', async () => {
  test.setTimeout(180_000)
  f = await launchBoardFixture()
  const scene = await arrange(f)
  await f.page.locator('[data-activity-toggle]').click()
  await expect(f.page.locator('[data-relation-layer="arrows"]')).toHaveCount(1)

  await agentAsksForTerminal(f, scene)

  await expect(pointer(f.page)).toHaveCount(1)
  expect(await pointerEnds(f.page)).toEqual([{ from: scene.agentNode, to: scene.terminalNode, held: true }])
})

test('AUX-request-pointer-decline declining the request removes the arrow', async () => {
  test.setTimeout(180_000)
  f = await launchBoardFixture()
  const scene = await arrange(f)
  await agentAsksForTerminal(f, scene)
  await expect(pointer(f.page)).toHaveCount(1)

  const sheet = await openRequest(f)
  await sheet.getByRole('button', { name: 'Decline' }).click()

  await expect(requestRow(f.page)).toHaveCount(0)
  await expect(pointerLayer(f.page)).toHaveCount(0, { timeout: 10_000 })
})

test('AUX-request-pointer-not-on-canvas a request for a terminal in the tab area draws no arrow and does not put the terminal on the canvas', async () => {
  test.setTimeout(180_000)
  f = await launchBoardFixture()
  const scene = await arrange(f)
  expect(await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'right'), scene.terminalId)).toBe(true)
  await expect.poll(() => f!.page.evaluate(id => window.__cateE2E!.dockStackOf(id), scene.terminalId)).not.toBeNull()

  await agentAsksForTerminal(f, scene)

  await expect(pointerLayer(f.page)).toHaveCount(0)
  expect(await pointerEnds(f.page)).toEqual([])
  expect(await f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), scene.terminalId)).toBe(false)
})
