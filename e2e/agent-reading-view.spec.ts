// Reading view — widths and saved details in an agent window — Phase 26a (REQ-001, REQ-002, REQ-004)
// Test Plan: agent-ui-redesign §4.1
// One canvas window per test. The scripted agent reads a file and replies with a wide table.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, expect, type Locator } from '@playwright/test'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

async function resize(panelId: string, width: number) {
  await f.page.evaluate(({ id, width }) => {
    const api = window.__cateE2E!
    api.resizeNode(api.nodeForPanel(id)!, { width, height: 680 })
  }, { id: panelId, width })
}

async function arrange() {
  f = await launchBoardFixture()
  await writeFile(join(f.workspace, "figures.md"), "One")
  await installFauxResponder(f, `context => context.messages.some(m => m.role === 'toolResult')
    ? fauxAssistantMessage('All figures checked.\\n\\n| First | Second |\\n|---|---|\\n| ' + 'A'.repeat(100) + ' | 1 |')
    : fauxAssistantMessage([fauxToolCall('read', {path:'figures.md'}, {id:'file'}), fauxToolCall('ls', {path:'.'}, {id:'list'})])`)
  const chat = await startPiPanel(f, { x: 400, y: 80 }, 'Check the table')
  await resize(chat.panelId, 1000)
  await expect(chat.surface.getByRole('table')).toBeVisible({timeout:E2E_TIMEOUT_30000_MS})
  return chat
}
const view = (surface: Locator) => surface.getByRole('button', {name:'View: details and width'})
const choice = (name: string) => f.page.getByRole('radio', {name, exact:true})
const column = (surface: Locator) => surface.getByTestId('agent-reading-column')
const measure = (surface: Locator) => column(surface).evaluate(el => {
  const area = el.closest('[data-reading-area]')!
  const delta = el.getBoundingClientRect().left - area.getBoundingClientRect().left
  return {width:el.clientWidth, centred:Math.abs(delta / area.getBoundingClientRect().width * area.clientWidth - (area.clientWidth - el.clientWidth)/2) < 2}
})

test('T-E-26.1.01 View centres three widths, lets tables use more space and fills a smaller window', {
  annotation: { type: 'requirement', description: 'REQ-001: The chat shall centre the selected text width and allow wider tables.' },
}, async () => {
  const { surface, panelId } = await arrange()

  await test.step('choose Narrow and compare the table with the column', async () => {
    await expect(view(surface)).toBeVisible()
    await view(surface).click()
    await choice('Narrow').click()
    await expect.poll(() => measure(surface)).toStrictEqual({width:480,centred:true})
    await expect.poll(() => surface.getByRole('table').evaluate(el => el.clientWidth)).toBeGreaterThan(480)
  })

  await test.step('compare Medium and Wide', async () => {
    await choice('Medium').click()
    await expect.poll(() => measure(surface)).toStrictEqual({width:576,centred:true})
    await choice('Wide').click()
    await expect.poll(() => measure(surface)).toStrictEqual({width:704,centred:true})
  })

  await test.step('shrink Medium below its limit', async () => {
    await choice('Medium').click()
    await f.page.keyboard.press('Escape')
    await resize(panelId,620)
    const area = surface.getByTestId('agent-reading-area')
    await expect.poll(() => area.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(620)
    expect(await area.evaluate(el => el.clientWidth)).toBeGreaterThan(610)
    await expect.poll(() => measure(surface)).toStrictEqual({width:await area.evaluate(el => el.clientWidth)-104,centred:true})
  })
})

test('T-E-26.1.02 a reopened chat keeps its view and Full width keeps gutters as it resizes', {
  annotation: [
    { type: 'requirement', description: 'REQ-002: When a chat reopens, the View menu shall preserve its width and details.' },
    { type: 'requirement', description: 'REQ-002: When Full width is selected, the conversation and composer shall fill the space inside the responsive gutters.' },
  ],
}, async () => {
  const {surface, panelId, chatId} = await arrange()

  await test.step('pick Wide and show the work', async () => {
    await expect(view(surface)).toBeVisible()
    await view(surface).click()
    await choice('Wide').click()
    await choice('Shown').click()
    await f.page.keyboard.press('Escape')
    await expect(surface.getByTestId('work-run')).toBeVisible()
    await expect.poll(() => measure(surface)).toStrictEqual({width:704,centred:true})
  })

  const { reopened, id } = await test.step('reopen the chat and narrow its window', async () => {
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id),panelId)
    await expect(surface).toBeHidden()
    await expandWorkspaceTree(f.page)
    const ids = () => f.page.evaluate(() => window.__cateE2E!.nodes().map(n => n.panelId))
    const before = new Set(await ids())
    await f.page.getByTestId(`chat-row-${chatId}`).click()
    await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
    await f.page.keyboard.press('Enter')
    await expect.poll(async () => (await ids()).filter(id => !before.has(id))).toHaveLength(1)
    const id = (await ids()).find(id => !before.has(id))!
    const reopened = await focusPanel(f,id)
    await resize(id,1000)
    await expect(reopened.getByTestId('work-run')).toBeVisible()
    await expect.poll(() => measure(reopened)).toStrictEqual({width:704,centred:true})
    await resize(id,390)
    await view(reopened).click()
    await expect(choice('Wide')).toBeChecked()
    await expect(choice('Shown')).toBeChecked()
    await expect(choice('Narrow')).toBeEnabled()
    await expect(choice('Medium')).toBeDisabled()
    await expect(choice('Wide')).toBeDisabled()
    await expect(f.page.getByText('Medium and Wide need a wider window.')).toBeVisible()
    return { reopened, id }
  })

  await test.step('pick Full width and resize from phone to desktop width', async () => {
    const full = f.page.getByTestId('agent-width-full')
    await expect(full).toHaveText('Full width')
    await full.click()
    await expect(full).toBeChecked()
    await f.page.keyboard.press('Escape')
    const composerGaps = () => reopened.getByTestId('chat-composer-input').evaluate(input => {
      const box = input.closest('[data-question-composer]')!.getBoundingClientRect()
      const area = input.closest('[data-reading-area]')!
      const bounds = area.getBoundingClientRect()
      const scale = bounds.width / area.clientWidth
      return [Math.round((box.left - bounds.left) / scale), Math.round((bounds.right - box.right) / scale)]
    })
    const transcript = reopened.getByTestId('pi-transcript')
    const width = () => reopened.getByTestId('agent-reading-area').evaluate(el => el.clientWidth)
    await expect.poll(width).toBeLessThanOrEqual(390)
    await expect.poll(() => measure(reopened)).toStrictEqual({width:await width()-40,centred:true})
    await expect.poll(composerGaps).toStrictEqual([20, 20])
    await expect.poll(() => transcript.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await resize(id,1000)
    await expect.poll(width).toBeGreaterThan(980)
    await expect.poll(() => measure(reopened)).toStrictEqual({width:await width()-104,centred:true})
    await expect.poll(composerGaps).toStrictEqual([52, 52])
    await expect.poll(() => transcript.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    const resized = await focusPanel(f, id)
    await view(resized).click()
    await expect(full).toBeChecked()
  })
})

test('T-E-26.1.04 a reply has a work mark until Shown reveals the work and model', {
  annotation: { type: 'requirement', description: 'REQ-004: When details are shown, the reply shall show the work and model in place of the work mark.' },
}, async () => {
  const {surface} = await arrange()
  const transcript = surface.getByTestId('pi-transcript')

  await test.step('read with work hidden',async()=>{
    await expect(transcript).toContainText('All figures checked.')
    await transcript.getByText('All figures checked.').hover()
    await expect(transcript.getByTestId('work-mark')).toHaveCSS('opacity','1')
    await expect(transcript.getByTestId('work-run')).toHaveCount(0)
    await expect(transcript).not.toContainText('faux-1')
  })

  await test.step('show the run and model',async()=>{
    await view(surface).click()
    await choice('Shown').click()
    await expect(transcript.getByTestId('work-run')).toContainText('Worked')
    await expect(transcript).toContainText('faux-1')
    await expect(transcript.getByTestId('work-mark')).toHaveCount(0)
  })
})
