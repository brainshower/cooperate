// From cate/ after building: node scripts/capture-agent-states.mjs
// Inspect the printed directory locally, then delete it. The driver is hidden.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const output = mkdtempSync(path.join(tmpdir(), 'agent-states-'))
const sandbox = mkdtempSync(path.join(tmpdir(), 'agent-driver-'))
const port = process.env.CATE_APP_DRIVER_PORT || '9583'
const env = { ...process.env, CATE_APP_DRIVER_SANDBOX: sandbox, CATE_APP_DRIVER_PORT: port }
const driver = (...args) => execFileSync(process.execPath, ['scripts/app-driver.mjs', ...args], { env, stdio: 'inherit' })
console.log(output)

async function capture(page, state) {
  for (const theme of ['dark', 'light']) {
    await page.getByTestId('local-runtime-loading').waitFor({ state: 'hidden', timeout: 60000 })
    await page.evaluate(async theme => {
      window.__cateE2E.setTheme('cooperate-' + theme)
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, theme)
    driver('shot', path.join(output, state + '-' + theme + '.png'))
  }
}

async function arrange(page, messages) {
  await page.evaluate(messages => {
    const api = window.__cateE2E
    api.setSidebarHidden('left', true)
    api.setSidebarHidden('right', true)
    api.setVoiceSettings({ voiceSoundsEnabled: false, voiceSpeechChain: [{ service: 'deepgram' }] })
    const { nodeId, panelId } = api.seedCateAgentChat({ x: 300, y: 80 }, messages)
    api.resizeNode(nodeId, { width: 710, height: Math.min(innerHeight - 140, 660) })
    const { origin } = api.nodes().find(node => node.id === nodeId)
    api.setViewport({ x: 60 - origin.x * api.zoom(), y: 40 - origin.y * api.zoom() })
    api.focusPanel(panelId)
  }, messages)
}

const tool = (name, id, result) => ({ type: 'tool', id, name, toolCallId: id, args: {},
  status: 'success', result: JSON.stringify(result) })
const passage = 'The river route costs less.'
const trip = [
  ['Which routes are open?', 'The river route and hill route are open.'],
  ['Which is cheaper?', passage],
  ['How long does it take?', 'About two hours by bus.'],
  ['When is the first departure?', 'The first bus leaves at eight.'],
  ['Can we stop for lunch?', 'Yes, the market opens at noon.'],
  ['When do we get back?', 'The return bus arrives at four.'],
]

async function inspect(page) {
  page.setDefaultTimeout(15000)
  await page.waitForFunction(async () => (await window.electronAPI.runtimeLocalStatus()).phase === 'connected', null, { timeout: 60000 })
  await arrange(page, [
    { type: 'user', id: 'prompt', text: 'Compare routes and prepare the trip notes.' },
    tool('artifact_open', 'calendar', { id: 'art_000000', label: 'Launch calendar' }),
    tool('artifact_show', 'routes', { id: 'art_000001', label: 'Route comparison' }),
    tool('data_new', 'notes', { item: { id: 'itm_123abc', name: 'Review notes', extension: 'sticky-board' } }),
    { type: 'assistant', id: 'reply', text: passage, streaming: false },
  ])
  for (const selector of ['[data-artifact-card-state="writing"]', '[data-artifact-card-state="ready"]', '[data-item-card-state="ready"]']) {
    await page.locator(selector).waitFor()
  }
  await capture(page, 'cards')

  const sentence = page.getByText(passage, { exact: true })
  await sentence.scrollIntoViewIfNeeded()
  await sentence.evaluate(el => {
    const selection = document.getSelection()
    selection.selectAllChildren(el)
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  })
  const toolbar = page.locator('[data-reply-toolbar]')
  await toolbar.getByRole('button', { name: 'Reply by voice' }).click()
  await page.waitForFunction(() => window.__cateE2E.voiceMicLive())
  await capture(page, 'recording')
  await toolbar.locator('[data-composer-dictation]').click()
  await page.waitForFunction(() => document.querySelector('[data-reply-toolbar] textarea')?.value === 'Please check the total.')
  await capture(page, 'stopped')
  await page.keyboard.press('Escape')

  await page.evaluate(() => window.__cateE2E.openSidebarView('cateAgent'))
  await page.locator('[data-voice-overview]').hover()
  await page.getByRole('tooltip').filter({ hasText: 'In this chat' }).first().waitFor()
  await capture(page, 'voice-tooltip')
  await page.mouse.move(10, 10)

  await page.evaluate(async messages => {
    const api = window.__cateE2E
    api.setSidebarHidden('right', true)
    await api.openChat('archived-trip', true)
    api.setCateAgentChatMessages('archived-trip', messages)
  }, trip.flatMap(([question, answer], i) => [
    { type: 'user', id: 'u' + i, entryId: 'u' + i, text: question },
    { type: 'assistant', id: 'a' + i, text: answer, streaming: false },
  ]))
  await page.locator('[data-read-only-composer]').waitFor()
  await page.getByRole('button', { name: 'Timeline', exact: true }).click()
  await page.locator('[data-timeline-entry]').nth(1).waitFor()
  await capture(page, 'archived-timeline')
}

try {
  driver('start', '--agent-fixtures')
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  try {
    const page = browser.contexts().flatMap(context => context.pages()).find(page => page.url().includes('type=main'))
    await inspect(page)
  } catch (error) {
    driver('shot', path.join(output, 'interrupted.png'))
    throw error
  } finally {
    await browser.close()
  }
} finally {
  driver('stop')
  rmSync(sandbox, { recursive: true, force: true })
}
