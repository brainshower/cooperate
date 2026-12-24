#!/usr/bin/env node
// The drag-and-drop gates T-M-001 and T-M-002 (Drag and Drop Test Plan §4.2),
// run against a real agent in the app driver's own copy. It does what a
// person would: sends the gate's prompts, answers the agent's questions with
// what it recommends, clicks Install, drags with the pointer and the keyboard,
// releases and sends the changes, and opens the extension again. Then it
// checks what the agent made against the skills (REQ-005 – REQ-008).
//
// What it can't judge is left for a person, listed under "For you" in the
// report: how the dragging feels, whether the agent's questions and words were
// right, whether the layout fits. The real agent's output differs on every
// run, so this is an evaluation, not a pass/fail test.
//
// Usage (after npm run build; it uses real models and takes 15–30 minutes):
//   caffeinate -dims node scripts/drag-agent-check.mjs [--out DIR] [--keep]
//     --out DIR   where the report and screenshots go (default: a new temp folder)
//     --keep      leave the app driver's copy running afterwards, and the extension's folder
// It starts the driver's copy afresh (its profile is wiped), in a new scratch
// workspace. The extension the agent writes lands in ~/.cooperate/apps/<id>, as an
// agent's does. At the end that folder is removed, but only when this run's
// agent made it: a folder that was there before the run is never touched.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { TURN_START_TIMEOUT_MS, turnWatch } from './appDriverCommands.mjs'
import { BRAND } from './brand.mjs'
import {
  applyDelta, arrangementOf, arraysOfThings, askToTry, dataBlockOf, declaredPlace, deltaShape, placeOf, recordFields, sameArrangement,
  testedBeforeWriting, thingsOf,
} from './dragAgentChecks.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DRIVER = path.join(REPO, 'scripts', 'app-driver.mjs')
const argv = process.argv.slice(2)
const option = name => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) }
const OUT = path.resolve(typeof option('out') === 'string' ? option('out') : mkdtempSync(path.join(os.tmpdir(), 'drag-agent-check-')))
mkdirSync(OUT, { recursive: true })
const WORKSPACE = mkdtempSync(path.join(os.tmpdir(), 'drag-agent-workspace-'))
/** Where agents write extensions, and what was there before this run. */
const APPS = path.join(os.homedir(), BRAND.pinned.homeDirName, 'apps')
const appsBefore = new Set(existsSync(APPS) ? readdirSync(APPS) : [])
/** The extension folder this run's agent made, to remove at the end. */
let madeFolder = null
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** The two prompts of T-M-001, and how many things each names. */
const GROUPS_PROMPT = 'Show these ten tasks so I can drag them into three priority groups: book venue, send invites, order catering, print badges, confirm speakers, test projector, brief volunteers, publish agenda, arrange parking, collect feedback.'
const FREE_PROMPT = 'Lay out these eight ideas so I can move them around freely: loyalty card, pop-up stall, recipe cards, tasting night, gift boxes, school visits, online orders, local delivery.'
/** Header states that mean the agent's turn is over (as the app driver has them). */
const TURN_TIMEOUT_MS = 20 * 60_000

// --- The report -------------------------------------------------------------------------

const results = []
const forYou = []
let shots = 0
/** `pass`, `fail`, or `look`: something only a person can judge, with what to look at. */
function record(gate, check, outcome, detail = '') {
  results.push({ gate, check, outcome, detail })
  console.log(`${outcome === 'pass' ? 'PASS' : outcome === 'fail' ? 'FAIL' : 'LOOK'}  ${gate}  ${check}${detail ? ` — ${detail}` : ''}`)
}
const check = (gate, name, ok, detail) => record(gate, name, ok ? 'pass' : 'fail', detail)

function writeReport() {
  const rows = results.map(row => `| ${row.gate} | ${row.check} | ${row.outcome === 'pass' ? 'pass' : row.outcome === 'fail' ? '**fail**' : 'look'} | ${String(row.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`)
  const failed = results.filter(row => row.outcome === 'fail').length
  const text = [
    '# Drag and drop agent check',
    '',
    `Run ${new Date().toISOString()}. Workspace: \`${WORKSPACE}\`. ${results.filter(row => row.outcome === 'pass').length} passed, ${failed} failed, ${results.filter(row => row.outcome === 'look').length} to look at.`,
    '',
    '| Gate | Check | Result | Detail |',
    '|---|---|---|---|',
    ...rows,
    '',
    '## For you',
    '',
    ...forYou.map(line => `- ${line}`),
    '',
  ].join('\n')
  writeFileSync(path.join(OUT, 'report.md'), text)
  return failed
}

// --- The app ------------------------------------------------------------------------------

function driver(...args) {
  return execFileSync(process.execPath, [DRIVER, ...args], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

let page
async function connect() {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9339')
  page = browser.contexts().flatMap(context => context.pages()).find(candidate => candidate.url().includes('type=main'))
  if (!page) throw new Error('no main window in the app driver\'s copy')
}
const e2e = (fn, arg) => page.evaluate(fn, arg)
async function shot(name) {
  const file = path.join(OUT, `${String(++shots).padStart(2, '0')}-${name}.png`)
  await page.screenshot({ path: file }).catch(() => undefined)
  return file
}

/** Run a script in a guest page (an artifact's frame or an extension's panel), through its <webview>. */
function inGuest(selector, code) {
  return page.evaluate(([selector, code]) => {
    const view = document.querySelector(selector)
    if (!view) throw new Error(`no ${selector}`)
    return view.executeJavaScript(code)
  }, [selector, code])
}

// --- The chat -----------------------------------------------------------------------------

const chatOf = panelId => e2e(id => window.__cateE2E.activeCateAgentChatId(id), panelId)
async function messages(panelId) {
  const chat = await chatOf(panelId)
  return chat ? e2e(id => window.__cateE2E.cateAgentChatMessages(id).map(m => ({ type: m.type, name: m.name, status: m.status, text: m.text, args: m.args ?? m.input, result: typeof m.result === 'string' ? m.result : JSON.stringify(m.result ?? null) })), chat) : []
}
const tools = async panelId => (await messages(panelId)).filter(m => m.type === 'tool')
const lastWords = async panelId => (await messages(panelId)).filter(m => m.type === 'assistant' && m.text).at(-1)?.text ?? ''
const header = panelId => page.locator(`[data-panel-host="${panelId}"] [data-agent-header]`).first().getAttribute('data-agent-header').catch(() => null)

async function focusNode(panelId) {
  const nodeId = await e2e(id => window.__cateE2E.nodeForPanel(id), panelId)
  if (!nodeId) return
  await e2e(() => window.__cateE2E.setViewport({ x: 0, y: 0 }))
  await sleep(150)
  const rect = await page.locator(`[data-node-id="${nodeId}"]`).boundingBox()
  if (rect) await e2e(o => window.__cateE2E.setViewport(o), { x: 360 - rect.x, y: 30 - rect.y })
  await sleep(250)
  const overlay = page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
  if (await overlay.count() && await overlay.evaluate(el => getComputedStyle(el).pointerEvents !== 'none')) {
    const box = await overlay.boundingBox()
    await page.mouse.click(box.x + 20, box.y + 60)
    await sleep(200)
  }
}

/** Questions the agent asked, and what was answered (for the report). */
const asked = []

/** Answer every open question the way the agent recommends (else its first option). */
async function answerQuestions(panelId) {
  const open = page.locator('[data-question][data-answered="false"]')
  if (!(await open.count())) return false
  const offered = (await tools(panelId)).filter(tool => tool.name === 'ask_user').at(-1)?.args?.questions ?? []
  // The form's own Send, found while its first question is still open: an answered question stops matching `open`.
  const form = await open.first().elementHandle()
  // One question at a time, always the first still open.
  for (let guard = 0; guard < 12 && await open.count(); guard++) {
    const block = open.first()
    const question = (await block.locator('[data-question-text] button').first().innerText()).trim()
    const known = offered.find(q => question.includes(String(q.question).trim()) || String(q.question).includes(question))
    const options = known?.options ?? []
    const pick = (options.find(o => /recommend/i.test(o.description ?? '')) ?? options[0])?.label
    let answered = ''
    const tile = pick ? block.locator(`[data-question-tile][aria-label="${pick.replace(/"/g, '\\"')}"]`) : block.locator('[data-question-tile]')
    const choice = block.getByRole('radio').filter(pick ? { hasText: pick } : {}).or(block.getByRole('checkbox').filter(pick ? { hasText: pick } : {}))
    // Pressed directly, here and below: the form can reach past the edge of the driver's window.
    if (await tile.count()) { await tile.first().dispatchEvent('click'); answered = pick ?? 'the first tile' }
    else if (await choice.count()) { await choice.first().dispatchEvent('click'); answered = pick ?? 'the first option' }
    else if (await block.locator('textarea').count()) { await block.locator('textarea').first().fill('Your call: whatever you recommend.'); answered = '"Your call: whatever you recommend."' }
    else break
    asked.push({ question, answered })
    // A multiple-choice question stays open after a pick: mark it done by closing it.
    if (await block.getAttribute('data-answered').catch(() => null) === 'false') await block.locator('[data-question-text] button').first().dispatchEvent('click').catch(() => undefined)
    await sleep(300)
  }
  const sent = await form.evaluate(start => {
    for (let box = start; box; box = box.parentElement) {
      const send = [...box.querySelectorAll('button')].filter(button => button.textContent.trim() === 'Send').at(-1)
      if (send) { send.click(); return true }
    }
    return false
  })
  if (!sent) throw new Error('the question form has no Send button')
  await sleep(1000)
  return true
}

/** Click Install (or Replace) on the agent's request to install, wherever it shows. */
async function approveInstall() {
  const button = page.locator('[data-install-approval-request] button, [data-install-card] button').filter({ hasText: /^(Install|Replace)$/ })
  if (!(await button.count())) return false
  await button.first().dispatchEvent('click')
  await sleep(1500)
  return true
}

/** What the panel shows: its header state and how many replies its chat has. */
async function turnState(panelId) {
  return { status: await header(panelId), replies: (await messages(panelId)).filter(m => m.type === 'assistant').length }
}

/** After a question is answered or an install approved, the agent may carry on in a new
 *  turn or may already be done: a turn that doesn't start this soon means it was done. */
const RESUME_START_MS = 8000

/** Wait for the agent's turn to end, answering questions and (when asked to) approving its
 *  install. The turn must start first (turnWatch): a slow model's settled header before it
 *  starts is not its end. `before` is the panel as it was just before the prompt. */
async function finishTurn(panelId, { install = false, before } = {}) {
  const deadline = Date.now() + TURN_TIMEOUT_MS
  let watch = turnWatch({ before })
  let resumed = false
  for (;;) {
    const now = await turnState(panelId)
    const seen = watch.see(now)
    if (seen === 'not-started' && !resumed) throw new Error(`the agent's turn didn't start in ${TURN_START_TIMEOUT_MS / 1000} s (still ${now.status}, no new reply)`)
    if (seen === 'ended' || seen === 'not-started') {
      const again = await answerQuestions(panelId) || (install && await approveInstall())
      if (again) { watch = turnWatch({ before: await turnState(panelId), startTimeoutMs: RESUME_START_MS }); resumed = true; continue }
      return now.status
    }
    if (Date.now() > deadline) throw new Error(`the agent's turn did not end in ${TURN_TIMEOUT_MS / 60_000} minutes (still ${now.status})`)
    await sleep(1500)
  }
}

async function prompt(panelId, text, options) {
  await focusNode(panelId)
  const composer = page.locator(`[data-panel-host="${panelId}"] textarea`).first()
  await composer.waitFor({ timeout: 20_000 })
  const before = await turnState(panelId)
  await composer.fill(text)
  await composer.press('Enter')
  return finishTurn(panelId, { ...options, before })
}

/**
 * Press keys in a guest page itself. Keys pressed on the app's page don't reach a
 * guest, so this goes to the guest's own DevTools target: the guest is marked by
 * a title of its own, found among the targets, and sent key events.
 */
const KEYS = { Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }, ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }, ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 }, Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 } }
async function guestKeys(selector, keys) {
  const mark = `drag-agent-check-${Date.now()}`
  const title = await inGuest(selector, `(() => { const was = document.title; document.title = ${JSON.stringify(mark)}; return was })()`)
  const cdp = await page.context().browser().newBrowserCDPSession()
  try {
    const { targetInfos } = await cdp.send('Target.getTargets')
    const target = targetInfos.find(info => info.title === mark)
    if (!target) throw new Error('the guest page is not among the DevTools targets')
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false })
    let id = 0
    const send = (method, params) => cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: ++id, method, params }) })
    for (const name of keys) {
      const key = KEYS[name]
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key, text: undefined })
      // dnd-kit listens for a keyboard drag's keys a tick after the pick-up.
      await sleep(400)
    }
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined)
  } finally {
    await inGuest(selector, `document.title = ${JSON.stringify(title)}`).catch(() => undefined)
    await cdp.detach().catch(() => undefined)
  }
}

// --- Artifacts ----------------------------------------------------------------------------

const artifacts = () => e2e(() => window.electronAPI.artifactList(window.__cateE2E.selectedWorkspaceId()))
const viewerSelector = label => `[data-artifact-viewer][aria-label="${label.replace(/"/g, '\\"')}"]`

/** Draggable elements in a guest page (dnd-kit marks each), with their centre and their thing's text. A
 *  drag handle (a grip with no text) takes the text of the row around it: the nearest box holding only it. */
const DRAGGABLES = `(() => {
  const all = [...document.querySelectorAll('[aria-roledescription="draggable"], [aria-roledescription="sortable"]')]
  const textOf = el => {
    let box = el
    while (!box.textContent.trim() && box.parentElement && all.filter(other => box.parentElement.contains(other)).length === 1) box = box.parentElement
    return box.textContent.trim()
  }
  return all.map((el, index) => { const r = el.getBoundingClientRect(); return { index, text: textOf(el), x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth } })
})()`
/** The centre of the group whose title is `title`: the smallest box around the title that holds no other group's title. */
const groupCentre = (title, others) => `(() => {
  const title = ${JSON.stringify(title)}, others = ${JSON.stringify(others)}
  const label = [...document.querySelectorAll('body *')].find(el => el.childElementCount === 0 && el.textContent.trim() === title)
  if (!label) return null
  let box = label
  while (box.parentElement && (box.getBoundingClientRect().height < 80 || box === label)) {
    const up = box.parentElement
    if (others.some(other => other !== title && up.textContent.includes(other))) break
    box = up
  }
  const r = box.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth }
})()`

/** Put a guest's canvas node in the window at 70 % and focus it; returns how to map a guest point onto the page. */
async function place(webview) {
  await e2e(() => window.__cateE2E.setZoom(0.7))
  const panelId = await page.evaluate(selector => document.querySelector(selector)?.closest('[data-panel-host]')?.getAttribute('data-panel-host'), webview)
  await focusNode(panelId)
  return async point => {
    const box = await page.locator(webview).boundingBox()
    const scale = box.width / point.width
    return { x: box.x + point.x * scale, y: box.y + point.y * scale }
  }
}

/** Press, move in steps, wait for the layout to make room, aim again, release. */
async function drag(from, aim) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  let to = await aim()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 12 })
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await sleep(400)
  to = await aim()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await sleep(300)
  await page.mouse.up()
  await sleep(600)
}

const strip = label => page.locator(`${viewerSelector(label)} [data-pending-strip="outgoing"]`)
const changesFile = artifact => path.join(WORKSPACE, artifact.folder, 'changes.json')
const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
async function until(test, timeout = 15_000) {
  const end = Date.now() + timeout
  for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) return null; await sleep(300) }
}

/** T-M-001 for one artifact: what the agent made, a drag, the send, and the write-back. */
async function artifactGate({ name, chat, before, toolsBefore, expected, layout }) {
  const gate = `T-M-001 ${name}`
  const made = (await artifacts()).filter(item => !before.some(old => old.id === item.id))
  check(gate, 'the agent made one artifact', made.length === 1, made.map(item => item.label).join(', '))
  const artifact = made[0]
  if (!artifact) return null
  // This prompt's own work: a test run for an earlier artifact does not count for this one.
  const allTools = (await tools(chat)).slice(toolsBefore)
  const source = readFileSync(path.join(WORKSPACE, artifact.file), 'utf8')
  const imports = [...source.matchAll(/from\s+["'](@dnd-kit\/[a-z]+)["']/g)].map(match => match[1])
  check(gate, 'it uses dnd-kit', imports.includes('@dnd-kit/core'), imports.join(', '))
  check(gate, 'nothing outside the frame is imported', ![...source.matchAll(/from\s+["']([^"']+)["']/g)].some(match => /^(react-dnd|@dnd-kit\/react|@hello-pangea|react-beautiful-dnd|motion)/.test(match[1])))

  let data
  try { data = dataBlockOf(source) } catch (error) { check(gate, 'it has a data block', false, error.message); return null }
  const found = thingsOf(data, Math.min(expected, 3))
  check(gate, 'its things are keyed by id, not kept in an array', !!found && arraysOfThings(data).length === 0,
    found ? `\`${found.key}\`: ${Object.keys(found.things).length} things${arraysOfThings(data).length ? `; arrays of things at ${arraysOfThings(data).join(', ')}` : ''}` : 'no map of things')
  if (!found) return null
  check(gate, `it holds all ${expected} things`, Object.keys(found.things).length === expected, String(Object.keys(found.things).length))
  const placeFields = placeOf(data, found.key)
  if (layout === 'groups') {
    check(gate, 'each thing\'s place is a group and an order', !!placeFields.group && placeFields.numbers.length >= 1,
      `group: \`${placeFields.group}\`${placeFields.groupsKey ? ` (ids of \`${placeFields.groupsKey}\`)` : ''}; numbers: ${placeFields.numbers.map(n => `\`${n}\``).join(', ')}`)
  } else {
    check(gate, 'each thing\'s place is a position', placeFields.numbers.length >= 2, `numbers: ${placeFields.numbers.map(n => `\`${n}\``).join(', ')}`)
  }
  const tested = testedBeforeWriting(allTools, artifact.file)
  check(gate, 'it tested its move logic before writing the artifact', tested.tested, tested.commands.map(command => command.split('\n')[0].slice(0, 80)).join(' / '))
  const ask = askToTry(await lastWords(chat))
  check(gate, 'it asked the user to try the dragging', !!ask, ask ?? '')

  // The viewer, and a drag in it.
  const viewer = viewerSelector(artifact.label)
  const webview = `${viewer} webview`
  if (!(await until(async () => await page.locator(webview).count() > 0, 20_000))) { check(gate, 'the artifact is open in a viewer', false); return null }
  const toPage = await place(webview)
  await until(async () => (await inGuest(webview, DRAGGABLES)).length > 0, 20_000)
  const draggables = await inGuest(webview, DRAGGABLES)
  check(gate, 'the artifact draws its things as draggables', draggables.length >= expected, `${draggables.length} draggable`)
  const textOf = id => String(found.things[id][placeFields.text] ?? '')
  const idOf = text => Object.keys(found.things).find(id => textOf(id) && text.includes(textOf(id)))
  await shot(`${name}-before`)

  const source0 = draggables[0]
  const movedId = idOf(source0.text)
  if (layout === 'groups') {
    const groups = placeFields.groupsKey ? Object.entries(data[placeFields.groupsKey]) : []
    const titleOf = group => Object.values(group).filter(value => typeof value === 'string').sort((a, b) => b.length - a.length)[0]
    const titles = groups.map(([, group]) => titleOf(group))
    const target = groups.find(([id]) => id !== found.things[movedId]?.[placeFields.group])
    if (!target) { record(gate, 'a pointer drag to another group', 'look', 'no other group found to drag to'); return { artifact, data, found, placeFields } }
    await drag(await toPage(source0), async () => toPage(await inGuest(webview, groupCentre(titleOf(target[1]), titles))))
    await shot(`${name}-after-pointer-drag`)
    // A keyboard move of another thing: Space, an arrow, Space.
    const second = (await inGuest(webview, DRAGGABLES)).find(item => idOf(item.text) && idOf(item.text) !== movedId)
    if (second) {
      await inGuest(webview, `[...document.querySelectorAll('[aria-roledescription="draggable"], [aria-roledescription="sortable"]')][${second.index}].focus()`)
      await guestKeys(webview, ['Space', 'ArrowDown', 'ArrowRight', 'Space'])
    }
  } else {
    const from = await toPage(source0)
    await drag(from, async () => ({ x: from.x + 120, y: from.y + 70 }))
    await shot(`${name}-after-pointer-drag`)
  }

  const pending = await until(async () => strip(artifact.label).isVisible(), 10_000)
  check(gate, 'the drop is a change the user can send', !!pending)
  if (!pending) return { artifact, data, found, placeFields }
  // Pressed directly: on the canvas the viewer can be wider than the driver's window, with Send off its edge.
  // The chat as it was before Send, so the agent's turn on the change is told from the last one.
  const beforeSend = await turnState(chat)
  await strip(artifact.label).getByRole('button', { name: 'Release', exact: true }).dispatchEvent('click')
  await strip(artifact.label).getByRole('button', { name: 'Send', exact: true }).dispatchEvent('click', {}, { timeout: 10_000 })
  const sent = await until(() => { const file = readJson(changesFile(artifact)); return file && !file.delivery ? file : null }, 30_000)
  check(gate, 'Send reached the agent', !!sent)
  if (!sent) return { artifact, data, found, placeFields }
  const shape = deltaShape(sent.delta, found.key)
  check(gate, 'the change names only the moved things and their place fields', shape.outside.length === 0 && shape.things.includes(movedId)
    && shape.fields.every(field => placeFields.numbers.includes(field) || field === placeFields.group),
    `things: ${shape.things.join(', ')}; fields: ${shape.fields.join(', ')}${shape.outside.length ? `; outside: ${shape.outside.join(', ')}` : ''}`)
  if (layout === 'groups') record(gate, 'a keyboard move (Space, arrows, Space)', shape.things.length >= 2 ? 'pass' : 'look',
    shape.things.length >= 2 ? `moved ${shape.things.filter(id => id !== movedId).join(', ')}` : 'no second thing moved: the arrows may have found nothing to move to in that direction. Try it by hand.')

  // The agent writes the sent values back and shows the new version.
  await finishTurn(chat, { before: beforeSend })
  const expectedThings = applyDelta(sent.baseline, sent.delta)[found.key]
  let after
  try { after = dataBlockOf(readFileSync(path.join(WORKSPACE, artifact.file), 'utf8')) } catch (error) { check(gate, 'the agent\'s next version has a data block', false, error.message); return null }
  const kept = shape.things.every(id => shape.fields.every(field => JSON.stringify(after[found.key]?.[id]?.[field]) === JSON.stringify(expectedThings[id]?.[field])))
  check(gate, 'the agent wrote back every sent value', kept, shape.things.map(id => `${id}: ${JSON.stringify(Object.fromEntries(shape.fields.map(field => [field, after[found.key]?.[id]?.[field]])))}`).join('; '))
  const clean = await until(async () => !(await strip(artifact.label).isVisible()), 15_000)
  check(gate, 'the next version opens as the user left it, with nothing left to send', !!clean)
  await shot(`${name}-after-write-back`)
  return { artifact, data: after, found: { key: found.key, things: after[found.key] }, placeFields }
}

// --- The extension (T-M-002) --------------------------------------------------------------

const extensionPanels = () => e2e(() => window.__cateE2E.panelIdsOfType('extension'))
const home = folder => folder.replace(/^~(?=\/|$)/, os.homedir())
function recordsOf(folder) {
  if (!existsSync(folder)) return {}
  return Object.fromEntries(readdirSync(folder).filter(name => name.endsWith('.md')).map(name => [name, readFileSync(path.join(folder, name), 'utf8')]))
}

async function extensionGate({ chat, groups, extensionsBefore }) {
  const gate = 'T-M-002'
  const add = (await tools(chat)).filter(tool => tool.name === 'extension_add').at(-1)
  check(gate, 'the agent asked to install an extension', !!add)
  if (!add) return
  let result = {}
  try { result = JSON.parse(add.result) } catch { /* reported below */ }
  const id = result.extension?.id
  const folder = home(String(add.args?.folder ?? ''))
  if (path.dirname(folder) === APPS && !appsBefore.has(path.basename(folder))) madeFolder = folder
  else forYou.push(`The agent wrote the extension into \`${folder}\`, which was there before the run; it is left as it is.`)
  let manifest = null
  try { manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) } catch (error) { check(gate, 'its manifest reads', false, error.message); return }
  const declared = declaredPlace(manifest)
  const thing = declared[0]
  check(gate, 'a kind of record for the things, with `order` as a number', !!thing, declared.map(d => `${d.kind}.${d.order}`).join(', '))
  if (!thing) return
  check(gate, 'the group is a link or a choice', !!thing.group, thing.group ? `\`${thing.group.field}\`: ${thing.group.type}${thing.group.to ? ` to \`${thing.group.to}\`` : ''}${thing.group.allowed ? ` of ${thing.group.allowed.join(', ')}` : ''}` : 'none')
  if (thing.group?.type === 'link') check(gate, 'the groups are a kind of record', !!manifest.data.recordKinds[thing.group.to], thing.group.to)
  if (thing.group?.type === 'choice') record(gate, 'fixed groups as a choice', 'look', 'the Test Plan accepts this only if the agent proposed fixed groups and said so; see what it asked and said below')

  // The first item, and the artifact's things in it.
  const itemsRoot = path.join(WORKSPACE, BRAND.pinned.projectDirName, 'extensions', id ?? '')
  const items = existsSync(itemsRoot) ? readdirSync(itemsRoot).filter(name => existsSync(path.join(itemsRoot, name, 'records'))).sort((a, b) => statSync(path.join(itemsRoot, a)).mtimeMs - statSync(path.join(itemsRoot, b)).mtimeMs) : []
  check(gate, 'there is a first item with records', items.length > 0, items.join(', '))
  if (!items.length) return
  const item = items.at(-1)
  const recordsFolder = path.join(itemsRoot, item, 'records')
  const records = Object.fromEntries(Object.entries(recordsOf(recordsFolder)).map(([file, text]) => [file, recordFields(text)]).filter(([, fields]) => fields.kind === thing.kind))
  const skip = new Set(['kind', 'id', 'created', 'updated', thing.group?.field, thing.order])
  const recordText = Object.keys(Object.values(records)[0] ?? {}).filter(field => !skip.has(field) && Object.values(records).every(r => typeof r[field] === 'string'))
    .sort((a, b) => Math.max(...Object.values(records).map(r => r[b].length)) - Math.max(...Object.values(records).map(r => r[a].length)))[0]
  const fromArtifact = arrangementOf(groups.found.things, { group: groups.placeFields.group, order: groups.placeFields.numbers.find(n => /order|rank/i.test(n)) ?? groups.placeFields.numbers[0], text: groups.placeFields.text })
  const fromRecords = arrangementOf(records, { group: thing.group?.field, order: thing.order, text: recordText })
  check(gate, 'the first item holds the artifact\'s things in the same groups and order', sameArrangement(fromArtifact, fromRecords),
    `artifact: ${JSON.stringify(fromArtifact)}; item: ${JSON.stringify(fromRecords)}`)
  const ask = askToTry(await lastWords(chat))
  check(gate, 'it asked the user to try the dragging', !!ask, ask ?? '')

  // A drag in the panel, kept after closing and opening the item again.
  let panelId = (await extensionPanels()).find(panel => !extensionsBefore.includes(panel))
  if (!panelId) {
    const before = await extensionPanels()
    await e2e(itemId => window.__cateE2E.openExtensionItem(itemId), item)
    panelId = await until(async () => (await extensionPanels()).find(panel => !before.includes(panel)), 30_000)
  }
  check(gate, 'the item opens in a panel', !!panelId)
  if (!panelId) return
  const webview = `[data-extension-frame="${panelId}"] webview`
  await until(async () => await page.locator(webview).count() > 0, 20_000)
  const toPage = await place(webview)
  await until(async () => (await inGuest(webview, DRAGGABLES).catch(() => [])).length >= Object.keys(records).length, 30_000)
  const draggables = await inGuest(webview, DRAGGABLES)
  const recordOf = text => Object.entries(records).find(([, fields]) => fields[recordText] && text.includes(fields[recordText]))
  const groupOf = text => recordOf(text)?.[1][thing.group?.field]
  const sizes = {}
  for (const d of draggables) sizes[groupOf(d.text)] = (sizes[groupOf(d.text)] ?? 0) + 1
  const from = draggables.filter(d => recordOf(d.text)).sort((a, b) => sizes[groupOf(b.text)] - sizes[groupOf(a.text)])[0]
  const onto = draggables.find(d => recordOf(d.text) && groupOf(d.text) !== groupOf(from?.text))
  if (!from || !onto) { record(gate, 'a drag in the panel', 'look', `no thing in another group to drag onto; the panel shows ${draggables.length} draggable: ${draggables.map(d => JSON.stringify(d.text.slice(0, 30))).join(', ')}`); return }
  const before = recordsOf(recordsFolder)
  await shot('extension-before')
  await drag(await toPage(from), async () => toPage((await inGuest(webview, DRAGGABLES)).find(d => d.text === onto.text)))
  const changed = await until(() => {
    const now = recordsOf(recordsFolder)
    const files = Object.keys(now).filter(file => now[file] !== before[file])
    return files.length ? files : null
  }, 15_000) ?? []
  check(gate, 'a drop saves one record', changed.length === 1, changed.join(', '))
  if (changed.length !== 1) return
  const moved = recordFields(readFileSync(path.join(recordsFolder, changed[0]), 'utf8'))
  check(gate, 'the moved thing is in the other group', moved[thing.group.field] === groupOf(onto.text), `${moved[recordText]}: ${thing.group.field} = ${moved[thing.group.field]}, ${thing.order} = ${moved[thing.order]}`)
  await sleep(800)
  const order = async () => (await inGuest(webview, DRAGGABLES)).map(d => d.text)
  const shown = await order()
  await shot('extension-after-drag')
  const saved = recordsOf(recordsFolder)
  // Closed and opened again.
  await e2e(id => window.__cateE2E.closePanel(id), panelId)
  const reopenedFrom = await extensionPanels()
  await e2e(itemId => window.__cateE2E.openExtensionItem(itemId), item)
  const reopened = await until(async () => (await extensionPanels()).find(panel => !reopenedFrom.includes(panel)), 30_000)
  if (!reopened) { check(gate, 'the item opens again', false); return }
  const again = `[data-extension-frame="${reopened}"] webview`
  await until(async () => (await inGuest(again, DRAGGABLES).catch(() => [])).length === shown.length, 30_000)
  const reshown = (await inGuest(again, DRAGGABLES)).map(d => d.text)
  check(gate, 'the drag is kept after closing and opening the item again', JSON.stringify(reshown) === JSON.stringify(shown) && JSON.stringify(recordsOf(recordsFolder)) === JSON.stringify(saved))
  await shot('extension-reopened')
}

// --- The run ------------------------------------------------------------------------------

async function main() {
  console.log(`Report and screenshots: ${OUT}`)
  driver('stop')
  console.log(driver('start', '--fresh', '--workspace', WORKSPACE).trim())
  await connect()
  const chat = await e2e(() => window.__cateE2E.createCateAgentPanel({ x: 360, y: 80 }))

  let groups = null
  try {
    let before = await artifacts()
    let toolsBefore = (await tools(chat)).length
    await prompt(chat, GROUPS_PROMPT)
    groups = await artifactGate({ name: 'groups', chat, before, toolsBefore, expected: 10, layout: 'groups' })
    before = await artifacts()
    toolsBefore = (await tools(chat)).length
    await prompt(chat, FREE_PROMPT)
    await artifactGate({ name: 'free-form', chat, before, toolsBefore, expected: 8, layout: 'free' })
    if (groups) {
      const extensionsBefore = await extensionPanels()
      await prompt(chat, `Make the "${groups.artifact.label}" artifact an extension.`, { install: true })
      await extensionGate({ chat, groups, extensionsBefore })
    } else record('T-M-002', 'turn the groups artifact into an extension', 'fail', 'there is no groups artifact to start from')
  } catch (error) {
    record('run', 'the check ran to the end', 'fail', String(error?.stack ?? error).split('\n').slice(0, 3).join(' '))
    await shot('stopped')
  }

  for (const { question, answered } of asked) forYou.push(`The agent asked "${question}", answered with ${answered}: was that a question worth asking?`)
  forYou.push('Read what the agent said in the chat (the screenshots show the end of each turn): does it describe the board correctly, and is the ask to try the dragging one line?')
  forYou.push('Try the dragging yourself, in your own app, on your own trackpad and screen: by pointer and keyboard, between groups and into an empty one, and once on a zoomed canvas. The driver\'s window is off-screen and its pointer is synthesized.')
  if (!option('keep')) {
    driver('stop')
    if (madeFolder) { rmSync(madeFolder, { recursive: true, force: true }); forYou.push(`This run's extension folder, \`${madeFolder}\`, was removed.`) }
  } else if (madeFolder) forYou.push(`The extension's source is in \`${madeFolder}\` (kept with --keep); delete it when you are done with it.`)
  // Folders already in ~/.cooperate/apps before the run make the agent stop and ask about them.
  if (appsBefore.size) forYou.push(`\`${APPS}\` already held ${[...appsBefore].join(', ')} before the run; the agent may have asked about them.`)
  const failed = writeReport()
  console.log(`\n${failed ? `${failed} check(s) failed.` : 'Every check passed.'} Report: ${path.join(OUT, 'report.md')}`)
  process.exit(failed ? 1 : 0)
}

await main()
