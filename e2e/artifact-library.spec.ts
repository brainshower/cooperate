// Artifacts — living with artifacts: the chat link card, Resources, rename, Keep in workspace, delete, the ⋯ menu, Export HTML, the creator chat, the Navigator section with its sort, search by label, the remembered size and opening without a canvas — Phase 18, stage 2b (REQ-007, REQ-009, REQ-016, REQ-017, REQ-019 – REQ-027)
// Test Plan: artifacts §4.1.7, §4.2.2, §4.4 – §4.6
// Artifacts come from real operations only: the scripted agent's artifact_*
// tool calls in a real chat, or `cooperate artifact` in a terminal. Native menus and
// the folder and save dialogs are answered in main. One app per test, closed in
// afterEach so a failure keeps its evidence; the two relaunch tests quit it the
// way a user does and launch it again.
import { test, expect } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import type { ArtifactSummary } from '../src/shared/artifacts'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { answerNativeMenus, menusShown, pickNextMenuItem, type ShownMenuItem } from './fixtures/nativeMenu'
import { runCate } from './fixtures/workspace-cli-terminal'
import { quitCleanly } from './fixtures/extensions'
import {
  SCRIPTED_AGENT, createArtifact, frameText, holdCardsWriting, inFrame, makeArtifact, nodeOf, sample, script, viewer, viewerPanels, writeArtifact,
} from './fixtures/artifact'
import { makeTestTemp } from '../src/test/testTempFolder'

/** Enough of a fixture to drive either the first launch or a relaunch. */
type Running = Pick<BoardFixture, 'app' | 'page' | 'workspace' | 'userData'>
type Node = NonNullable<Awaited<ReturnType<typeof nodeOf>>>

const heading = (text: string) => `export default function A() { return <h1>${text}</h1> }\n`
/** Where `placed` sits against `anchor` on the canvas: beside it is a gap of at most
 *  120 px on one axis (the placement gap is 40 px) with the two level on the other,
 *  and no overlap. Polled with `toMatchObject(BESIDE)`. */
async function placedBeside(page: Page, anchorPanel: string, placedPanel: string) {
  const [anchor, placed] = await Promise.all([nodeOf(page, anchorPanel), nodeOf(page, placedPanel)])
  if (!anchor || !placed) return { found: false }
  const edges = (node: Node) => ({ left: node.origin.x, right: node.origin.x + node.size.width, top: node.origin.y, bottom: node.origin.y + node.size.height })
  const [a, b] = [edges(anchor), edges(placed)]
  const gapX = Math.max(b.left - a.right, a.left - b.right)
  const gapY = Math.max(b.top - a.bottom, a.top - b.bottom)
  const [overlapsX, overlapsY] = [gapX < 0, gapY < 0]
  return { found: true, overlapping: overlapsX && overlapsY, levelOnOtherAxis: overlapsX !== overlapsY, gapUpTo120: Math.max(gapX, gapY) <= 120 }
}
const BESIDE = { found: true, overlapping: false, levelOnOtherAxis: true, gapUpTo120: true }

/** shadcn Card and Table, a Recharts chart and a Mermaid block: what Export HTML must carry. */
const REPORT = `import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ChartContainer } from "@/components/ui/chart"
import { Markdown } from "@/components/markdown"
import { Bar, BarChart, XAxis } from "recharts"
const rows = [{ name: "Northwind", price: 120 }, { name: "Acme", price: 95 }, { name: "Globex", price: 140 }]
export default function Vendors() {
  return <div className="grid gap-4 p-4">
    <Card><CardHeader><CardTitle>Vendor comparison</CardTitle></CardHeader><CardContent>
      <Table><TableHeader><TableRow><TableHead>Vendor</TableHead><TableHead>Price</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(r => <TableRow key={r.name}><TableCell>{r.name}</TableCell><TableCell>{r.price}</TableCell></TableRow>)}</TableBody></Table>
    </CardContent></Card>
    <ChartContainer config={{ price: { label: "Price", color: "var(--chart-1)" } }} className="h-48 w-full">
      <BarChart data={rows}><XAxis dataKey="name" /><Bar dataKey="price" fill="var(--color-price)" isAnimationActive={false} /></BarChart>
    </ChartContainer>
    <Markdown>{"## Flow\\n\\n\`\`\`mermaid\\ngraph LR; Quote-->Order\\n\`\`\`"}</Markdown>
  </div>
}`
/** What the viewer's frame and the exported page are compared by. */
const RENDERED = `(() => {
  const root = document.getElementById('artifact-root')
  const card = document.querySelector('[data-slot=card]')
  return {
    text: root ? root.innerText.replace(/\\s+/g, ' ').trim() : '',
    cards: document.querySelectorAll('[data-slot=card]').length,
    cells: document.querySelectorAll('table td').length,
    bars: document.querySelectorAll('.recharts-bar-rectangle').length,
    diagrams: document.querySelectorAll('[data-mermaid] svg').length,
    background: getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
    cardBorder: card ? getComputedStyle(card).borderTopWidth : '',
    cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
    width: window.innerWidth,
  }
})()`
interface Rendered { text: string; cards: number; cells: number; bars: number; diagrams: number; background: string; cardBorder: string; cardWidth: number; width: number }

// --- Helpers over a running app ----------------------------------------------------

const workspaceId = (page: Page) => page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
async function artifacts(page: Page): Promise<ArtifactSummary[]> {
  return page.evaluate(() => window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId()))
}
async function artifactNamed(page: Page, label: string): Promise<ArtifactSummary> {
  let found: ArtifactSummary | undefined
  await expect.poll(async () => (found = (await artifacts(page)).find(item => item.label === label)) !== undefined, { timeout: 30_000 }).toBe(true)
  return found!
}
const panelsOf = (page: Page, type: string) => page.evaluate(t => window.__cateE2E!.panelIdsOfType(t), type)
const close = (page: Page, ...ids: Array<string | undefined | null>) =>
  page.evaluate(panels => { for (const id of panels) if (id && window.__cateE2E!.panelExists(id)) window.__cateE2E!.closePanel(id) }, ids)
const activePanel = (page: Page) => page.evaluate(() => window.__cateE2E!.activePanelId())
const showsText = (r: Running, panelId: string, text: string, timeout = 15_000) =>
  expect.poll(() => frameText(r.app, r.page, panelId).catch(() => ''), { timeout }).toContain(text)

async function send(surface: ReturnType<Page['locator']>, prompt: string) {
  const composer = surface.locator('textarea').first()
  await composer.fill(prompt)
  await composer.press('Enter')
}
/** How many turns of a chat the scripted agent has finished. */
function turnsDone(page: Page, chatId: string): Promise<number> {
  return page.evaluate(id => (window.__cateE2E!.cateAgentChatMessages(id) as Array<{ type: string; text?: string; streaming?: boolean }>)
    .filter(message => message.type === 'assistant' && message.text === 'done' && !message.streaming).length, chatId)
}
const turnEnds = (page: Page, chatId: string, count: number) => expect.poll(() => turnsDone(page, chatId), { timeout: 60_000 }).toBeGreaterThanOrEqual(count)

/** The one viewer that opened since `before`. */
async function newViewer(page: Page, before: string[]): Promise<string> {
  await expect.poll(() => viewerPanels(page), { timeout: 30_000 }).toHaveLength(before.length + 1)
  return (await viewerPanels(page)).find(id => !before.includes(id))!
}
/** A chat whose agent makes an artifact and opens it. */
async function chatWithArtifact(f: BoardFixture, label: string, folder: string, body: string, say = '') {
  const before = await viewerPanels(f.page)
  const chat = await startPiPanel(f, { x: 60, y: 520 }, `${say}${script([...makeArtifact(label, folder, body), { name: 'artifact_open', args: { artifact: folder } }])}`)
  const panelId = await newViewer(f.page, before)
  await turnEnds(f.page, chat.chatId, 1)
  const artifact = await artifactNamed(f.page, label)
  return { ...chat, viewerId: panelId, artifact }
}
const cardsIn = (page: Page, chatPanel: string, id: string) => page.locator(`[data-panel-host="${chatPanel}"] button[data-made-card="artifact"][data-artifact-card="${id}"]`)
const cardLabels = (page: Page, chatPanel: string, id: string) => cardsIn(page, chatPanel, id).locator('[data-artifact-card-label]').allTextContents()

/** Turns the Artifacts section on (it is hidden by default: Files lists every artifact). */
async function showArtifactsSection(page: Page) {
  await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
  const section = page.locator('[data-nav-section="artifacts"]')
  if (await section.count()) return
  await page.locator('[data-nav-sections-menu]').click()
  const item = page.locator('[data-nav-sections-item="artifacts"]')
  await expect(item).toHaveAttribute('aria-checked', 'false')
  await item.click()
  await expect(section).toBeVisible()
}

async function openArtifactsSection(page: Page) {
  await showArtifactsSection(page)
  const section = page.locator('[data-nav-section="artifacts"]')
  await expect(section).toBeVisible()
  if (await section.getAttribute('data-open') !== 'true') await page.locator('[data-nav-section-toggle="artifacts"]').click()
  await expect(section).toHaveAttribute('data-open', 'true')
}
const navRow = (page: Page, id: string) => page.locator(`[data-artifact-row="${id}"]`)
/** A row's label (a row also says where the artifact lives). */
const navTitle = (page: Page, id: string) => navRow(page, id).locator('[data-artifact-title]')
const navPlace = (page: Page, id: string) => navRow(page, id).locator('[data-artifact-place]')
const navLabels = (page: Page) => page.locator('[data-artifact-row] [data-artifact-title]').allTextContents()

const labelsOf = (items: ShownMenuItem[]) => items.map(item => item.type === 'separator' ? '—' : item.label ?? '')
async function lastMenu(app: ElectronApplication): Promise<string[]> {
  return labelsOf((await menusShown(app)).at(-1) ?? [])
}
/** Open a viewer's ⋯ menu and pick `id` (null: dismiss it). */
async function clickViewerMenu(r: Running, panelId: string, id: string | null): Promise<void> {
  if (id) await pickNextMenuItem(r.app, id)
  // As a person does: the first click on an unfocused node focuses it, the next reaches the ⋯.
  await focusPanel(r, panelId)
  await r.page.locator(`[data-panel-more="${panelId}"]`).click()
}

async function viewerMenu(r: Running, panelId: string, id: string | null): Promise<string[]> {
  const shown = (await menusShown(r.app)).length
  await clickViewerMenu(r, panelId, id)
  await expect.poll(async () => (await menusShown(r.app)).length).toBe(shown + 1)
  return lastMenu(r.app)
}
/** Right-click a Navigator row and pick `id` from its menu. */
async function rowMenu(r: Running, artifactId: string, id: string | null): Promise<string[]> {
  const shown = (await menusShown(r.app)).length
  if (id) await pickNextMenuItem(r.app, id)
  await navRow(r.page, artifactId).click({ button: 'right' })
  await expect.poll(async () => (await menusShown(r.app)).length).toBe(shown + 1)
  return lastMenu(r.app)
}

/** Answer the Keep in workspace… folder picker in main, recording what it was
 *  offered: a folder, `'suggested'` (Keep Here pressed straight away, which
 *  chooses the folder the picker opened in) or null (cancel). The stub makes
 *  nothing itself: what exists is what the app made. */
async function answerFolderPicker(app: ElectronApplication, chosen: string | 'suggested' | null): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    const state = globalThis as unknown as { __folderPicker?: unknown[]; __realOpenDialog?: typeof dialog.showOpenDialog }
    state.__realOpenDialog ??= dialog.showOpenDialog
    state.__folderPicker = []
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.OpenDialogOptions
      const fs = process.getBuiltinModule('fs')
      state.__folderPicker!.push({ ...options, startExisted: !!options.defaultPath && fs.existsSync(options.defaultPath) })
      const picked = folder === 'suggested' ? options.defaultPath : folder
      return picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] }
    }) as typeof dialog.showOpenDialog
  }, chosen)
}
const folderPickerCalls = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { __folderPicker: Array<Electron.OpenDialogOptions & { startExisted: boolean }> }).__folderPicker)

const notice = (page: Page) => page.locator('[data-testid="transient-notice"][data-state="error"]')

// --- Search ----------------------------------------------------------------------

const overlay = (page: Page) => page.getByTestId('workspace-search-overlay')
async function search(page: Page, query: string, mode: 'ranked' | 'text' = 'ranked'): Promise<void> {
  await page.evaluate(q => window.__cateE2E!.openWorkspaceSearch(q), query)
  await overlay(page).getByRole('button', { name: mode === 'text' ? 'Text mode' : 'Ranked mode' }).click()
  await overlay(page).locator('[data-search-query]').press('Enter')
  await expect(overlay(page).getByTestId('search-status')).not.toContainText('Searching')
}
const rankedArtifact = (page: Page, id: string) => overlay(page).locator(`[data-testid="search-document"][data-item-kind="artifact"][data-artifact-id="${id}"]`)
const closeSearch = async (page: Page) => { if (await overlay(page).count()) { await page.keyboard.press('Escape'); await expect(overlay(page)).toHaveCount(0) } }

// --- "Within 1 s" ------------------------------------------------------------------

type Surface = 'viewer' | 'tab' | 'card' | 'resources' | 'navigator' | 'search'
/** Milliseconds from the registry holding `label` (the rename has completed)
 *  until every surface shows it. Polls tightly and waits well past the bound,
 *  so a miss reports the real figure and what was still stale. */
async function labelSpread(page: Page, target: { id: string; viewerId: string; label: string }, surfaces: Surface[]): Promise<number> {
  const read = () => page.evaluate(async ({ id, viewerId }) => {
    const texts = (selector: string) => [...document.querySelectorAll(selector)].map(element => element.textContent ?? '')
    const list = await window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId())
    return {
      registry: list.find(item => item.id === id)?.label ?? null,
      shown: {
        viewer: [...document.querySelectorAll(`[data-artifact-viewer="${viewerId}"]`)].map(element => element.getAttribute('aria-label') ?? ''),
        tab: [window.__cateE2E!.panelIdentity(viewerId)?.title ?? ''],
        card: texts(`button[data-made-card="artifact"][data-artifact-card="${id}"] [data-artifact-card-label]`),
        resources: texts(`[data-resource-row="artifact:${id}"] [data-resource-name]`),
        navigator: texts(`[data-artifact-row="${id}"] [data-artifact-title]`),
        search: texts(`[data-artifact-id="${id}"] .ws-filename`),
      },
    }
  }, target)
  const wanted = (surface: Surface) => surface === 'resources' ? `Artifact · ${target.label}` : target.label
  let completed = 0
  let stale: string[] = ['registry']
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const now = await read()
    if (now.registry === target.label) {
      completed ||= Date.now()
      stale = surfaces.filter(surface => !now.shown[surface].length || now.shown[surface].some(text => text !== wanted(surface)))
      if (!stale.length) return Date.now() - completed
    }
    // A measurement, not a wait: re-read every 20 ms so the elapsed time is exact
    // to about that, and a miss still reports which surfaces were stale.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- tight sampling loop for the 1 s bound
    await page.waitForTimeout(20)
  }
  throw new Error(`“${target.label}” never showed in: ${stale.join(', ')}`)
}
/** Milliseconds from `since` (an operation completed) until `check` holds. */
async function within(check: () => Promise<boolean>, since: number): Promise<number> {
  await expect.poll(check, { intervals: [20], timeout: 10_000 }).toBe(true)
  return Date.now() - since
}

/** Quit the way a user does (clean exit, so what the app saves on quit is saved) and launch again on the same profile. */
async function relaunch(own: Running): Promise<Running> {
  await quitCleanly(own.app)
  const second = await launchApp({ userDataDir: own.userData, env: { PI_OFFLINE: '1' } })
  return { app: second.electronApp, page: second.mainWindow, workspace: own.workspace, userData: own.userData }
}


// =====================================================================================

let f: BoardFixture
/** The app a relaunch test launched again on f's profile (f's own app has quit by then). */
let relaunched: Running | undefined
/** Folders a test made outside the fixture's own; removed after its app has closed. */
const extra: string[] = []

test.beforeEach(async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, SCRIPTED_AGENT)
  await answerNativeMenus(f.app)
})

test.afterEach(async () => {
  if (relaunched) {
    // The relaunched app holds the profile and workspace until it closes.
    await closeApp(relaunched.app)
    relaunched = undefined
    removeTempFolders(f.userData, f.workspace)
  } else {
    await f?.close()
  }
  removeTempFolders(...extra.splice(0))
})

test('T-E-030 with no artifacts there is no Artifacts section; the first shows in Files within 1 s while the section stays hidden until turned on; a row opens or focuses its viewer, and the section follows create, rename, keep and delete within 1 s', async () => {
  const section = f.page.locator('[data-nav-section="artifacts"]')

  await test.step('with no artifacts there is no Artifacts section and no Sections-menu entry', async () => {
    // REQ-025.1: no artifacts, no section (and no entry in the Sections menu).
    await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
    await expect(f.page.locator('[data-nav-section="windows"]')).toBeVisible()
    await expect(section).toHaveCount(0)
    await f.page.locator('[data-nav-sections-menu]').click()
    await expect(f.page.locator('[data-nav-sections-item="artifacts"]')).toHaveCount(0)
    await f.page.keyboard.press('Escape')
  })

  const first = await test.step('the first artifact shows in Files within 1 s; the section stays hidden until turned on from the Sections menu', async () => {
    await f.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const made = await createArtifact(f.page, f.terminal, 'Launch plan')
    const appeared = await within(() => f.page.locator(`[data-unfiled] [data-thing-id="${made.id}"]`).count().then(count => count === 1), Date.now())
    console.log(`T-E-030: the artifact appeared in Files ${appeared} ms after create returned`)
    expect(appeared).toBeLessThan(1000)
    await expect(section).toHaveCount(0)
    await showArtifactsSection(f.page)
    await expect(section).toHaveAttribute('data-open', 'false')
    await expect(section.locator('[data-nav-section-count]')).toHaveText('1')
    await expect(section.locator('[data-nav-section-toggle="artifacts"]')).toContainText('Artifacts')
    return made
  })

  const viewerId = await test.step('a row shows the label and where it lives; a click opens its viewer, another focuses it', async () => {
    await openArtifactsSection(f.page)
    // REQ-025.2: a row is the label, and where the artifact lives.
    await expect(navTitle(f.page, first.id)).toHaveText('Launch plan')
    await expect(navPlace(f.page, first.id)).toHaveText('Unfiled')
    // REQ-025.3: a click opens the viewer; another click focuses it instead of opening a second.
    writeArtifact(f.workspace, first, heading('Launch plan v1'))
    await runCate(f.page, f.terminal, 'artifact', 'show', first.id)
    const before = await viewerPanels(f.page)
    await navRow(f.page, first.id).click()
    const opened = await newViewer(f.page, before)
    await showsText(f, opened, 'Launch plan v1')
    await expect.poll(() => activePanel(f.page)).toBe(opened)
    // REQ-025.7: the row of the viewer in use shows selected.
    await expect(navRow(f.page, first.id)).toHaveAttribute('aria-current', 'true')
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await expect(navRow(f.page, first.id)).not.toHaveAttribute('aria-current', 'true')
    await navRow(f.page, first.id).click()
    await expect.poll(() => activePanel(f.page)).toBe(opened)
    expect(await viewerPanels(f.page)).toEqual([...before, opened])
    return opened
  })

  await test.step('create, rename, keep and delete update the section within 1 s', async () => {
    // Create: a second row and the count.
    const made = await createArtifact(f.page, f.terminal, 'Budget')
    const created = await within(async () => (await navLabels(f.page)).includes('Budget') && await section.locator('[data-nav-section-count]').textContent() === '2', Date.now())
    // Rename (the CLI's own start-up is not part of the rule).
    await runCate(f.page, f.terminal, 'artifact', 'rename', first.id, 'Launch plan, final')
    const renamed = await within(async () => await navTitle(f.page, first.id).textContent() === 'Launch plan, final', Date.now())
    // Keep: the row stays, and its menu now offers Move….
    expect(await rowMenu(f, first.id, null)).toEqual(['Open', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
    await answerFolderPicker(f.app, path.join(f.workspace, 'artifacts', 'launch-plan'))
    await rowMenu(f, first.id, 'relocate')
    await expect.poll(async () => (await artifacts(f.page)).find(item => item.id === first.id)?.kept).toBe(true)
    const keptAt = Date.now()
    let moveOffered = false
    const kept = await within(async () => {
      if (!moveOffered) moveOffered = (await rowMenu(f, first.id, null)).includes('Move…')
      return moveOffered && await navTitle(f.page, first.id).textContent() === 'Launch plan, final'
    }, keptAt)
    expect(await lastMenu(f.app)).toEqual(['Open', '—', 'Rename…', 'Move…', '—', 'Delete…'])
    await expect(navPlace(f.page, first.id)).toHaveText('artifacts')
    // Delete: the row goes.
    await rowMenu(f, made.id, 'delete')
    await f.page.locator('[data-confirm-dialog]').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(async () => (await artifacts(f.page)).some(item => item.id === made.id)).toBe(false)
    const deleted = await within(async () => await navRow(f.page, made.id).count() === 0 && await section.locator('[data-nav-section-count]').textContent() === '1', Date.now())
    console.log(`T-E-030: the section followed create in ${created} ms, rename in ${renamed} ms, keep in ${kept} ms, delete in ${deleted} ms`)
    for (const elapsed of [created, renamed, kept, deleted]) expect(elapsed).toBeLessThan(1000)
  })

  await test.step('the last delete removes the section, and only the artifact\'s own folder', async () => {
    await rowMenu(f, first.id, 'delete')
    await f.page.locator('[data-confirm-dialog]').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(section).toHaveCount(0)
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'not-found')
    // REQ-021.4: only the artifact's own folder went; the folder it was kept in is the user's.
    expect(existsSync(path.join(f.workspace, 'artifacts', 'launch-plan'))).toBe(false)
    expect(existsSync(path.join(f.workspace, 'artifacts'))).toBe(true)
  })
})

test('T-E-038 while the agent\'s artifact call is still running the card shows the Writing spinner and disables Open, and holds still under reduced motion', async () => {
  const { artifact, viewerId, panelId: chat, chatId } = await chatWithArtifact(f, 'Draft estimate', 'draft-estimate', heading('Estimate'))
  const card = cardsIn(f.page, chat, artifact.id)
  const spinner = card.locator('[data-artifact-card-spinner]')

  await test.step('the call has returned: the card shows Open, no spinner', async () => {
    await showsText(f, viewerId, 'Estimate')
    await expect(card).toHaveCount(1)
    await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
    await expect(card.locator('[data-made-open]')).toHaveCount(1)
    await expect(spinner).toHaveCount(0)
  })

  // The chat's finished call is put back to running (the look is Build Spec C-10, left to design-spec-verify).
  const writing = await holdCardsWriting(f.page, chatId, artifact.id)
  expect(writing.held).toBe(1)

  await test.step('while the call runs, the Writing spinner turns beside disabled Open', async () => {
    await expect(card).toHaveAttribute('data-artifact-card-state', 'writing')
    await expect(spinner).toBeVisible()
    await expect(spinner).toHaveAttribute('aria-label', 'Writing')
    await expect(card.locator('[data-made-open]')).toHaveText('Open')
    await expect(card.locator('[data-artifact-card-label]')).toHaveText('Draft estimate')
    // The harness zeroes animation durations, not names: the turning is the `spin` animation.
    await expect(spinner).toHaveCSS('animation-name', 'spin')
  })

  await test.step('under reduced motion the spinner holds still', async () => {
    await f.page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(spinner).toBeVisible()
    await expect(spinner).toHaveCSS('animation-name', 'none')
    await f.page.emulateMedia({ reducedMotion: null })
    await expect(spinner).toHaveCSS('animation-name', 'spin')
  })

  await test.step('Open stays disabled while writing', async () => {
    await expect(card).toBeDisabled()
    await expect(card).toHaveAttribute('data-artifact-card-state', 'writing')
  })

  await test.step('the call returns and Open is enabled and the spinner is gone', async () => {
    await writing.release()
    await expect(card).toBeEnabled()
    await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
    await expect(card.locator('[data-made-open]')).toHaveCount(1)
    await expect(spinner).toHaveCount(0)
  })
})

test('T-E-021 a rename updates every card for the artifact, and a delete turns them to not found', async () => {
  const { artifact, viewerId, panelId: chat, surface, chatId } = await chatWithArtifact(f, 'Supplier shortlist', 'supplier-shortlist', heading('Shortlist v1'))
  const cards = cardsIn(f.page, chat, artifact.id)
  const dialog = f.page.locator('[data-confirm-dialog]')

  await test.step('a second turn that shows the artifact leaves a second card', async () => {
    await showsText(f, viewerId, 'Shortlist v1')
    await focusPanel(f, chat)
    await send(surface, script([
      { name: 'write', args: { path: '.cooperate/artifacts/supplier-shortlist/artifact.jsx', content: heading('Shortlist v2') } },
      { name: 'artifact_show', args: { artifact: 'supplier-shortlist' } },
    ]))
    await turnEnds(f.page, chatId, 2)
    await expect(cards).toHaveCount(2)
    expect(await cardLabels(f.page, chat, artifact.id)).toEqual(['Supplier shortlist', 'Supplier shortlist'])
  })

  await test.step('a rename updates every card', async () => {
    await runCate(f.page, f.terminal, 'artifact', 'rename', artifact.id, 'Supplier shortlist, final')
    await expect.poll(() => cardLabels(f.page, chat, artifact.id)).toEqual(['Supplier shortlist, final', 'Supplier shortlist, final'])
    for (const card of await cards.all()) await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
  })

  await test.step('Delete from the viewer\'s ⋯ menu: Cancel changes nothing', async () => {
    await viewerMenu(f, viewerId, 'delete')
    await expect(dialog.locator('h3')).toHaveText('Delete “Supplier shortlist, final”?')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect((await artifacts(f.page)).some(item => item.id === artifact.id)).toBe(true)
    await expect(cards.first()).toHaveAttribute('data-artifact-card-state', 'ready')
  })

  await test.step('Delete turns every card and the viewer to not found', async () => {
    await viewerMenu(f, viewerId, 'delete')
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(() => cardLabels(f.page, chat, artifact.id)).toEqual(['Supplier shortlist, final', 'Supplier shortlist, final'])
    for (const card of await cards.all()) {
      await expect(card).toHaveAttribute('data-artifact-card-state', 'not-found')
      await expect(card.locator('[data-made-open]')).toHaveCount(0)
      await expect(card.locator('[data-artifact-card-spinner]')).toHaveCount(0)
    }
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'not-found')
    expect(existsSync(path.join(f.workspace, '.cooperate/artifacts/supplier-shortlist'))).toBe(false)
  })

  await test.step('deleted cards cannot open another viewer', async () => {
    await close(f.page, viewerId)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
    await expect(cards.first()).toBeDisabled()
    await expect(cards.first()).toContainText('Deleted')
    expect((await artifacts(f.page)).some(item => item.id === artifact.id)).toBe(false)
  })
})

test('T-E-022 a chat\'s Resources lists "Artifact · <label>" rows that open the artifact; a deleted one expands its record', async () => {
  const { panelId: chat, chatId, surface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...makeArtifact('Price table', 'price-table', heading('Price table')), { name: 'artifact_open', args: { artifact: 'price-table' } },
    ...makeArtifact('Risk register', 'risk-register', heading('Risk register')), { name: 'artifact_open', args: { artifact: 'risk-register' } },
  ]))
  await turnEnds(f.page, chatId, 1)
  const [price, risk] = [await artifactNamed(f.page, 'Price table'), await artifactNamed(f.page, 'Risk register')]
  await expect.poll(() => viewerPanels(f.page)).toHaveLength(2)
  const opened = await viewerPanels(f.page)
  const priceRow = surface.locator(`[data-resource-row="artifact:${price.id}"] [role="button"]`)

  await test.step('Resources lists both artifacts, most recent first', async () => {
    await focusPanel(f, chat)
    await surface.locator('[data-slideout-button]').click()
    const rows = surface.locator('[data-resource-row^="artifact:"]')
    await expect(rows).toHaveCount(2)
    await expect(rows.locator('[data-resource-name]')).toHaveText(['Artifact · Risk register', 'Artifact · Price table'])
    expect(await rows.evaluateAll(elements => elements.map(element => element.getAttribute('data-resource-row')))).toEqual([`artifact:${risk.id}`, `artifact:${price.id}`])
  })

  await test.step('an open artifact\'s row focuses its viewer', async () => {
    const priceViewer = (await Promise.all(opened.map(async id => ({ id, label: await viewer(f.page, id).getAttribute('aria-label') })))).find(item => item.label === 'Price table')!.id
    await priceRow.click()
    await expect.poll(() => activePanel(f.page)).toBe(priceViewer)
    expect(await viewerPanels(f.page)).toHaveLength(2)
  })

  await test.step('a closed artifact\'s row opens it again beside the chat', async () => {
    await close(f.page, ...opened)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
    // The overview stays open: closing the viewers and focusing the chat again doesn't close it.
    await focusPanel(f, chat)
    await expect(surface.locator('[data-slideout]')).toHaveAttribute('data-slideout-open', 'true')
    await priceRow.click()
    const reopened = await newViewer(f.page, [])
    await showsText(f, reopened, 'Price table')
    await expect.poll(() => placedBeside(f.page, chat, reopened), { message: 'the reopened viewer is beside the chat' }).toMatchObject(BESIDE)
  })

  await test.step('a deleted artifact\'s row expands its record instead of opening anything', async () => {
    // REQ-017.3.
    expect(await f.page.evaluate(id => window.electronAPI.artifactDelete({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), artifactId: id }), risk.id)).toEqual({ ok: true })
    await focusPanel(f, chat)
    await expect(surface.locator('[data-slideout]')).toHaveAttribute('data-slideout-open', 'true')
    const riskRow = surface.locator(`[data-resource-row="artifact:${risk.id}"]`)
    await expect(riskRow).toHaveCount(1)
    const viewersNow = await viewerPanels(f.page)
    await riskRow.locator('[role="button"]').click()
    await expect(riskRow.locator('[data-expanded-record]')).toBeVisible()
    expect(await viewerPanels(f.page)).toEqual(viewersNow)
  })
})

test('T-E-023 a rename from the Navigator, from the ⋯ dialog and by the agent shows in the header, tab, cards, Resources, Navigator and search within 1 s', async () => {
  const { artifact, viewerId, panelId: chat, surface, chatId } = await chatWithArtifact(f, 'Vendor comparison', 'vendor-comparison', sample.vendors())
  await showsText(f, viewerId, 'Northwind')
  await focusPanel(f, chat)
  await surface.locator('[data-slideout-button]').click()
  await expect(surface.locator(`[data-resource-row="artifact:${artifact.id}"] [data-resource-name]`)).toHaveText('Artifact · Vendor comparison')
  await openArtifactsSection(f.page)
  const file = path.join(f.workspace, artifact.file)
  const [text, updatedAt] = [readFileSync(file, 'utf8'), artifact.updatedAt]
  const everywhere: Surface[] = ['viewer', 'tab', 'card', 'resources', 'navigator']
  const field = navRow(f.page, artifact.id).locator('input[data-artifact-rename]')

  const inline = await test.step('rename from the Navigator\'s inline field', async () => {
    expect(await rowMenu(f, artifact.id, 'rename')).toContain('Rename…')
    await expect(field).toHaveValue('Vendor comparison')
    await expect(field).toBeFocused()
    await field.fill('Vendors, compared')
    await field.press('Enter')
    const elapsed = await labelSpread(f.page, { id: artifact.id, viewerId, label: 'Vendors, compared' }, everywhere)
    await expect(field).toHaveCount(0)
    await search(f.page, 'compared')
    await expect(rankedArtifact(f.page, artifact.id).locator('.ws-filename')).toHaveText('Vendors, compared')
    await closeSearch(f.page)
    return elapsed
  })

  await test.step('an empty label is refused and the old one stays', async () => {
    // REQ-019.4.
    await rowMenu(f, artifact.id, 'rename')
    await field.fill('   ')
    await field.press('Enter')
    await expect(field).toHaveCount(0)
    await expect(navTitle(f.page, artifact.id)).toHaveText('Vendors, compared')
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)?.label).toBe('Vendors, compared')
  })

  const fromDialog = await test.step('rename from the viewer\'s ⋯ menu, in a small dialog', async () => {
    await viewerMenu(f, viewerId, 'rename')
    const dialog = f.page.locator('[data-artifact-rename-dialog]')
    await expect(dialog.locator('h3')).toHaveText('Rename artifact')
    const input = dialog.locator('input[data-artifact-rename-field]')
    await expect(input).toHaveValue('Vendors, compared')
    await expect(input).toBeFocused()
    expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 'Vendors, compared'.length])
    await input.fill('  ')
    await expect(dialog.getByRole('button', { name: 'Rename', exact: true })).toBeDisabled()
    await input.fill('Vendor shortlist')
    await input.press('Enter')
    const elapsed = await labelSpread(f.page, { id: artifact.id, viewerId, label: 'Vendor shortlist' }, everywhere)
    await expect(dialog).toHaveCount(0)
    return elapsed
  })

  const byAgent = await test.step('the agent renames it while search results for the old label are on screen', async () => {
    // Its first call waits 6 s, so the search for the old label is open before the rename lands.
    await focusPanel(f, chat)
    await send(surface, script([{ name: 'bash', args: { command: 'sleep 6' } }, { name: 'artifact_rename', args: { artifact: 'vendor-comparison', label: 'Vendor comparison 2026' } }]))
    await search(f.page, 'shortlist')
    await expect(rankedArtifact(f.page, artifact.id).locator('.ws-filename')).toHaveText('Vendor shortlist')
    const elapsed = await labelSpread(f.page, { id: artifact.id, viewerId, label: 'Vendor comparison 2026' }, [...everywhere, 'search'])
    await closeSearch(f.page)
    await turnEnds(f.page, chatId, 2)
    return elapsed
  })

  console.log(`T-E-023: every surface showed the new label ${inline} ms after the Navigator rename, ${fromDialog} ms after the dialog rename, ${byAgent} ms after the agent's rename`)
  for (const elapsed of [inline, fromDialog, byAgent]) expect(elapsed).toBeLessThan(1000)

  await test.step('the old labels no longer find it; the new one does', async () => {
    await search(f.page, 'shortlist')
    await expect(rankedArtifact(f.page, artifact.id)).toHaveCount(0)
    await search(f.page, 'comparison 2026', 'text')
    await expect(overlay(f.page).locator('[data-testid="search-file"][data-item-kind="artifact"]')).toContainText('Vendor comparison 2026')
    await closeSearch(f.page)
  })

  await test.step('the folder, the file and its updated time are untouched', async () => {
    // REQ-019.5.
    const after = (await artifacts(f.page)).find(item => item.id === artifact.id)!
    expect(after).toMatchObject({ folder: artifact.folder, file: artifact.file, updatedAt })
    expect(readFileSync(file, 'utf8')).toBe(text)
  })
})

test('T-E-024 Keep in workspace moves the artifact to the picked folder and everything keeps working; the menu then reads Move…', async () => {
  const { artifact, viewerId, panelId: chat } = await chatWithArtifact(f, 'Kept comparison', 'kept-comparison', heading('Kept v1'))
  await showsText(f, viewerId, 'Kept v1')
  await openArtifactsSection(f.page)
  const start = path.join(f.workspace, 'artifacts')
  const destination = path.join(start, 'kept-comparison')
  // A fresh workspace: nothing has made <workspace>/artifacts yet.
  expect(existsSync(start)).toBe(false)

  await test.step('cancelling the picker changes nothing and leaves no folder behind', async () => {
    await answerFolderPicker(f.app, null)
    expect(await viewerMenu(f, viewerId, 'relocate')).toContain('Keep in workspace…')
    await expect.poll(() => folderPickerCalls(f.app)).toHaveLength(1)
    // REQ-020.1: the picker opens in <workspace>/artifacts/<folder-name>, made by then, and says so.
    const [offered] = await folderPickerCalls(f.app)
    expect(offered).toMatchObject({ defaultPath: destination, startExisted: true })
    expect(offered.properties).toEqual(expect.arrayContaining(['openDirectory', 'createDirectory']))
    expect(offered.message).toContain('kept-comparison')
    await expect.poll(() => existsSync(start)).toBe(false)
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)).toMatchObject({ folder: '.cooperate/artifacts/kept-comparison', kept: false })
  })

  await test.step('a refused folder says why in one notice and changes nothing', async () => {
    await answerFolderPicker(f.app, f.workspace)
    await viewerMenu(f, viewerId, 'relocate')
    await expect(notice(f.page)).toBeVisible()
    await expect(notice(f.page).locator('[data-testid="transient-notice-what"]')).toHaveText('An artifact needs a folder of its own, not the workspace folder itself.')
    await expect(notice(f.page)).toHaveCount(1)
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)).toMatchObject({ folder: '.cooperate/artifacts/kept-comparison', kept: false })
    await expect(notice(f.page)).toHaveCount(0)
  })

  await test.step('Keep Here straight away moves it into the folder the picker made', async () => {
    await answerFolderPicker(f.app, 'suggested')
    await viewerMenu(f, viewerId, 'relocate')
    await expect.poll(async () => (await artifacts(f.page)).find(item => item.id === artifact.id)?.folder).toBe('artifacts/kept-comparison')
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)).toMatchObject({ id: artifact.id, kept: true, file: 'artifacts/kept-comparison/artifact.jsx', label: 'Kept comparison', updatedAt: artifact.updatedAt })
    expect(readFileSync(path.join(destination, 'artifact.jsx'), 'utf8')).toBe(heading('Kept v1'))
    expect(existsSync(path.join(f.workspace, '.cooperate/artifacts/kept-comparison'))).toBe(false)
    await expect(notice(f.page)).toHaveCount(0)
  })

  const fromCard = await test.step('the viewer, the card and the Navigator row keep working', async () => {
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'ready')
    expect(await frameText(f.app, f.page, viewerId)).toContain('Kept v1')
    await expect(navTitle(f.page, artifact.id)).toHaveText('Kept comparison')
    const card = cardsIn(f.page, chat, artifact.id)
    await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
    await close(f.page, viewerId)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
    await focusPanel(f, chat)
    await card.click()
    const opened = await newViewer(f.page, [])
    await showsText(f, opened, 'Kept v1')
    await navRow(f.page, artifact.id).click()
    await expect.poll(() => activePanel(f.page)).toBe(opened)
    expect(await viewerPanels(f.page)).toEqual([opened])
    return opened
  })

  await test.step('a save to the kept file still shows at once', async () => {
    // Through the app's file write (what an editor's save calls), REQ-005.4.
    await f.page.evaluate(({ file, text }) => window.electronAPI.fsWriteFile(file, text, window.__cateE2E!.selectedWorkspaceId()),
      { file: path.join(destination, 'artifact.jsx'), text: heading('Kept v2') })
    const saved = Date.now()
    await expect.poll(() => frameText(f.app, f.page, fromCard).catch(() => ''), { intervals: [20], timeout: 10_000 }).toContain('Kept v2')
    console.log(`T-E-024: the viewer showed a save to the kept file ${Date.now() - saved} ms after the save`)
    expect(Date.now() - saved).toBeLessThan(1500)
  })

  await test.step('both menus now read Move…', async () => {
    // REQ-020.4.
    expect(await viewerMenu(f, fromCard, null)).toEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Move…', 'Export HTML…', '—', 'Delete…'])
    const row = await rowMenu(f, artifact.id, null)
    expect(row).toContain('Move…')
    expect(row).not.toContain('Keep in workspace…')
  })
})

test('T-E-025 Delete from the Navigator removes the row, turns the open viewer and the card to not found, and search stops returning it', async () => {
  const { artifact, viewerId, panelId: chat } = await chatWithArtifact(f, 'Obsolete forecast', 'obsolete-forecast', heading('Forecast'))
  await showsText(f, viewerId, 'Forecast')
  await openArtifactsSection(f.page)
  await search(f.page, 'obsolete')
  await expect(rankedArtifact(f.page, artifact.id)).toHaveCount(1)
  await closeSearch(f.page)
  const dialog = f.page.locator('[data-confirm-dialog]')

  await test.step('Delete… then Cancel changes nothing', async () => {
    // REQ-021.3.
    expect(await rowMenu(f, artifact.id, 'delete')).toContain('Delete…')
    await expect(dialog.locator('h3')).toHaveText('Delete “Obsolete forecast”?')
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(navRow(f.page, artifact.id)).toHaveCount(1)
    expect(existsSync(path.join(f.workspace, artifact.file))).toBe(true)
  })

  await test.step('Delete removes the row within 1 s and turns the viewer and the card to not found', async () => {
    await rowMenu(f, artifact.id, 'delete')
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect.poll(async () => (await artifacts(f.page)).some(item => item.id === artifact.id)).toBe(false)
    const rowGone = await within(async () => await navRow(f.page, artifact.id).count() === 0, Date.now())
    console.log(`T-E-025: the row was gone ${rowGone} ms after the delete completed`)
    expect(rowGone).toBeLessThan(1000)
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'not-found')
    await expect(viewer(f.page, viewerId)).toContainText('This artifact was deleted')
    const card = cardsIn(f.page, chat, artifact.id)
    await expect(card).toHaveAttribute('data-artifact-card-state', 'not-found')
    await expect(card.locator('[data-artifact-card-label]')).toHaveText('Obsolete forecast')
    await expect(card).toContainText('Deleted')
    expect(existsSync(path.join(f.workspace, '.cooperate/artifacts/obsolete-forecast'))).toBe(false)
    await expect(notice(f.page)).toHaveCount(0)
  })

  for (const mode of ['ranked', 'text'] as const) {
    await test.step(`${mode} search no longer returns it`, async () => {
      await search(f.page, 'obsolete', mode)
      await expect(overlay(f.page).locator('[data-item-kind="artifact"]')).toHaveCount(0)
      await closeSearch(f.page)
    })
  }

  await test.step('`cooperate artifact list` no longer returns it', async () => {
    expect(await runCate(f.page, f.terminal, 'artifact', 'list', '--json')).not.toContain(artifact.id)
  })

  await test.step('a result shown before the artifact was deleted still opens, and its viewer says it was deleted', async () => {
    // T-U-056 / REQ-027 failure mode.
    const stale = await createArtifact(f.page, f.terminal, 'Stale forecast')
    await search(f.page, 'stale')
    await expect(rankedArtifact(f.page, stale.id)).toHaveCount(1)
    expect(await f.page.evaluate(id => window.electronAPI.artifactDelete({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), artifactId: id }), stale.id)).toEqual({ ok: true })
    await expect.poll(async () => (await artifacts(f.page)).some(item => item.id === stale.id)).toBe(false)
    const beforeStale = await viewerPanels(f.page)
    await rankedArtifact(f.page, stale.id).locator('.ws-headline').dblclick()
    const staleViewer = await newViewer(f.page, beforeStale)
    await expect(viewer(f.page, staleViewer)).toHaveAttribute('data-artifact-status', 'not-found')
    await expect(viewer(f.page, staleViewer)).toContainText('This artifact was deleted')
    await expect(viewer(f.page, staleViewer)).toHaveAttribute('aria-label', 'Stale forecast')
    await expect(notice(f.page)).toHaveCount(0)
  })
})

test('T-E-026 Open source opens the file in an editor beside the viewer; Reload re-renders the ready version', async () => {
  const artifact = await createArtifact(f.page, f.terminal, 'Reloadable')
  writeArtifact(f.workspace, artifact, heading('Ready version'))
  await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
  const viewerId = await newViewer(f.page, [])
  await showsText(f, viewerId, 'Ready version')

  await test.step('Open source opens the file in an editor beside the viewer', async () => {
    const editors = await panelsOf(f.page, 'editor')
    expect(await viewerMenu(f, viewerId, 'open-source')).toEqual(['Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    await expect.poll(() => panelsOf(f.page, 'editor')).toHaveLength(editors.length + 1)
    const editor = (await panelsOf(f.page, 'editor')).find(id => !editors.includes(id))!
    const file = path.join(f.workspace, artifact.file)
    expect(await f.page.evaluate(target => window.__cateE2E!.panelForFile(target), file)).toBe(editor)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.editorText(id), editor)).toContain('Ready version')
    await expect.poll(() => placedBeside(f.page, viewerId, editor), { message: 'the editor is beside the viewer' }).toMatchObject(BESIDE)
  })

  await test.step('Reload starts the frame again on the ready version, not a later unready write', async () => {
    await inFrame(f.app, f.page, viewerId, 'window.__stillHere = true')
    writeArtifact(f.workspace, artifact, heading('Unready write'))
    await viewerMenu(f, viewerId, 'reload')
    await expect.poll(() => inFrame<boolean>(f.app, f.page, viewerId, 'window.__stillHere === true').catch(() => true), { timeout: 10_000 }).toBe(false)
    await showsText(f, viewerId, 'Ready version')
    expect(await frameText(f.app, f.page, viewerId)).not.toContain('Unready write')
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'ready')
  })
})

test('T-E-027 Export HTML writes <folder-name>.html, which renders the same Card, Table, chart and Mermaid block with the network off', async () => {
  const artifact = await createArtifact(f.page, f.terminal, 'Vendor comparison', '--folder', 'vendor-report')
  writeArtifact(f.workspace, artifact, REPORT)
  await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
  const viewerId = await newViewer(f.page, [])
  const inViewer = () => inFrame<Rendered>(f.app, f.page, viewerId, RENDERED).catch(() => null)
  await expect.poll(async () => { const now = await inViewer(); return !!now && now.bars > 0 && now.diagrams === 1 }, { timeout: 30_000 }).toBe(true)
  const outDir = makeTestTemp('artifact-export-')
  extra.push(outDir)
  const outPath = path.join(outDir, 'exported.html')

  await test.step('Export HTML… saves <folder-name>.html with nothing of the app\'s in it', async () => {
    await f.app.evaluate(({ dialog }, out) => {
      const state = globalThis as unknown as { __saveDialog?: Electron.SaveDialogOptions[] }
      state.__saveDialog = []
      dialog.showSaveDialog = (async (...args: unknown[]) => { state.__saveDialog!.push(args.at(-1) as Electron.SaveDialogOptions); return { canceled: false, filePath: out } }) as typeof dialog.showSaveDialog
    }, outPath)
    const previouslyShown = (await menusShown(f.app)).length
    await clickViewerMenu(f, viewerId, 'export-html')
    // The first export loads its module in main. Wait for the file before
    // querying the debugger, which can lose an in-flight evaluation during that load.
    await expect.poll(() => existsSync(outPath), { timeout: 20_000 }).toBe(true)
    const shown = await menusShown(f.app)
    expect(shown).toHaveLength(previouslyShown + 1)
    expect(labelsOf(shown[previouslyShown])).toContain('Export HTML…')
    // REQ-022.5: the dialog suggested <folder-name>.html.
    const offered = await f.app.evaluate(() => (globalThis as unknown as { __saveDialog: Electron.SaveDialogOptions[] }).__saveDialog)
    expect(offered).toHaveLength(1)
    expect(offered[0].defaultPath).toBe('vendor-report.html')
    await expect(notice(f.page)).toHaveCount(0)

    // REQ-023.2: nothing of the app's is in the file: no preload (ipcRenderer,
    // contextBridge), no way to the viewer (sendToHost, the frame's channel), no
    // frame scheme, no workspace path.
    const html = readFileSync(outPath, 'utf8')
    for (const leak of ['ipcRenderer', 'contextBridge', 'sendToHost', 'electronAPI', 'cooperate-artifact', '"artifact-frame"', '\'artifact-frame\'', 'artifactFrame.js', f.workspace, path.basename(f.workspace), f.userData, process.cwd()]) {
      expect(html.includes(leak), `the export contains ${leak}`).toBe(false)
    }
    // The frame's host is the page's own stand-in, set once by the page and only
    // read by the frame: it opens links in a new tab and answers nothing else.
    expect(html.match(/window\.artifactHost\s*=[^=]/g) ?? [], 'what sets window.artifactHost').toHaveLength(1)
    expect(html).toContain("send(message) { if (message && message.type === 'link'")
  })

  await test.step('the file renders the same as the viewer in a fresh page with the network off', async () => {
    // REQ-023.1: a fresh page (its own empty session, no preload) with the network
    // off. Every request that is not the file itself is cancelled and recorded.
    // The window closes with the app.
    const frameSize = await inFrame<{ width: number; height: number }>(f.app, f.page, viewerId, '({ width: window.innerWidth, height: window.innerHeight })')
    const offline = await f.app.evaluate(async ({ BrowserWindow, session }, { file, size }) => {
      const state = globalThis as unknown as { __exportRequests: string[]; __exportConsole: string[] }
      state.__exportRequests = []
      state.__exportConsole = []
      const fresh = session.fromPartition(`artifact-export-check-${Date.now()}`)
      fresh.webRequest.onBeforeRequest((details, callback) => {
        const local = /^(file|blob|data|devtools):/.test(details.url)
        if (!local) state.__exportRequests.push(details.url)
        callback({ cancel: !local })
      })
      const window = new BrowserWindow({
        show: false, width: size.width, height: size.height, useContentSize: true, frame: false, paintWhenInitiallyHidden: true,
        webPreferences: { session: fresh, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      })
      window.webContents.on('console-message', (_event, _level, message) => { state.__exportConsole.push(String(message)) })
      await window.loadFile(file)
      return window.webContents.id
    }, { file: outPath, size: frameSize })
    const inExport = () => f.app.evaluate(({ webContents }, { id, code }) => webContents.fromId(id)!.executeJavaScript(code), { id: offline, code: RENDERED }) as Promise<Rendered>
    const consoleLog = () => f.app.evaluate(() => (globalThis as unknown as { __exportConsole: string[] }).__exportConsole.join('\n'))
    // eslint-disable-next-line playwright/no-conditional-expect -- the catch only adds the exported page's state and console to the failure, and rethrows
    await expect.poll(async () => { const now = await inExport().catch(() => null); return !!now && now.bars > 0 && now.diagrams === 1 },
      { timeout: 30_000, message: 'the exported page rendered its chart and diagram' }).toBe(true)
      .catch(async error => { throw new Error(`${(error as Error).message}\nexported page: ${JSON.stringify(await inExport().catch(reason => String(reason)))}\nconsole:\n${await consoleLog()}`) })
    const [shown, exported] = [(await inViewer())!, await inExport()]
    expect(exported.cards).toBeGreaterThan(0)
    expect(exported.cells).toBe(6)
    expect(exported.text).toContain('Northwind')
    // The same as in the viewer at the same width.
    expect(exported).toEqual(shown)
    expect(await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.executeJavaScript('document.title'), offline)).toBe('Vendor comparison')
    expect(await f.app.evaluate(({ webContents }, id) => webContents.fromId(id)!.executeJavaScript('[typeof window.cooperate, typeof window.electronAPI, typeof window.require].join()'), offline)).toBe('undefined,undefined,undefined')
    // It asked the network for nothing.
    expect(await f.app.evaluate(() => (globalThis as unknown as { __exportRequests: string[] }).__exportRequests)).toEqual([])
  })
})

test('T-E-028 with the creator chat closed, Open its chat reopens it and Ask the agent to fix reaches it', async () => {
  const { artifact, viewerId, panelId: chat, chatId } = await chatWithArtifact(f, 'Fragile', 'fragile', 'export default function A() { return <div>\n', 'Chart the churn. ')
  await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 15_000 })
  const showing = () => f.page.evaluate(id => {
    const panels = window.__cateE2E!.panelIdsOfType('cateAgent')
    return panels.filter(panel => window.__cateE2E!.activeCateAgentChatId(panel) === id)
  }, chatId)
  expect(await showing()).toEqual([chat])
  await close(f.page, chat)
  await expect.poll(showing).toEqual([])

  await test.step('Ask the agent to fix reopens the chat beside the artifact and sends it the message; the button then waits', async () => {
    const fix = viewer(f.page, viewerId).getByRole('button', { name: 'Ask the agent to fix' })
    await focusPanel(f, viewerId)
    await fix.click()
    await expect.poll(showing, { timeout: 20_000 }).toHaveLength(1)
    const [again] = await showing()
    expect(again).not.toBe(chat)
    const thread = f.page.locator(`[data-panel-host="${again}"]`)
    await expect(thread).toContainText("Fragile didn't load:", { timeout: 20_000 })
    await expect(thread).toContainText('Please fix it.')
    await expect(thread).toContainText('I will fix it.', { timeout: 30_000 })
    // Its earlier turn is there too: the same chat, reopened beside the artifact.
    await expect(thread).toContainText('Chart the churn.')
    await expect.poll(() => placedBeside(f.page, viewerId, again), { message: 'the reopened chat is beside the artifact' }).toMatchObject(BESIDE)
    await expect(fix).toBeDisabled()
    await expect(notice(f.page)).toHaveCount(0)
    await close(f.page, again)
    await expect.poll(showing).toEqual([])
  })

  await test.step('Open its chat from the viewer\'s ⋯ menu reopens it; chosen again, the same window comes forward', async () => {
    expect(await viewerMenu(f, viewerId, 'open-chat')).toEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    await expect.poll(showing, { timeout: 20_000 }).toHaveLength(1)
    const [reopened] = await showing()
    await expect(f.page.locator(`[data-panel-host="${reopened}"]`)).toContainText('I will fix it.', { timeout: 20_000 })
    await expect(notice(f.page)).toHaveCount(0)
    // Chosen again while it is open: the same window comes forward, no second one.
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await viewerMenu(f, viewerId, 'open-chat')
    await expect.poll(() => activePanel(f.page)).toBe(reopened)
    expect(await showing()).toEqual([reopened])
    await close(f.page, reopened)
    await expect.poll(showing).toEqual([])
  })

  await test.step('the Navigator\'s menu names the chat and opens it the same way', async () => {
    await openArtifactsSection(f.page)
    const row = await rowMenu(f, artifact.id, 'open-chat')
    expect(row[1]).toMatch(/^Open its chat — Chart the churn/)
    await expect.poll(showing, { timeout: 20_000 }).toHaveLength(1)
    const [fromRow] = await showing()
    await expect(f.page.locator(`[data-panel-host="${fromRow}"]`)).toContainText('Chart the churn.', { timeout: 20_000 })
    // Still the same chat: no second one was made, and it is still the creator.
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)?.creatorChat).toBe(artifact.creatorChat)
  })
})

test('T-E-029 with the creator chat deleted, the artifact is unchanged, Open its chat is absent, and Ask the agent to fix starts a new chat that becomes the creator', async () => {
  const { artifact, viewerId, chatId } = await chatWithArtifact(f, 'Orphan', 'orphan', 'export default function A() { return <div>\n')
  await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 15_000 })
  await openArtifactsSection(f.page)
  expect(await viewerMenu(f, viewerId, null)).toContain('Open its chat')
  const file = path.join(f.workspace, artifact.file)
  const text = readFileSync(file, 'utf8')
  const wsId = await workspaceId(f.page)
  expect(artifact.creatorChat).toBe(`cate-agent:${wsId}:cate-direct:${chatId}`)

  await test.step('deleting the creator chat changes nothing about the artifact', async () => {
    await f.page.evaluate(id => window.__cateE2E!.deleteChat(id), chatId)
    await expect.poll(async () => (await f.page.evaluate(() => window.__cateE2E!.chatList())).some(chat => chat.id === chatId)).toBe(false)
    // INV-04.
    expect((await artifacts(f.page)).find(item => item.id === artifact.id)).toMatchObject({ label: 'Orphan', folder: artifact.folder, file: artifact.file, updatedAt: artifact.updatedAt, kept: false })
    expect(readFileSync(file, 'utf8')).toBe(text)
    await expect(viewer(f.page, viewerId)).toHaveAttribute('data-artifact-status', 'broken')
    await expect(navTitle(f.page, artifact.id)).toHaveText('Orphan')
  })

  await test.step('Open its chat is gone from both menus, with no stray separator', async () => {
    await expect.poll(() => viewerMenu(f, viewerId, null)).toEqual(['Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    expect(await rowMenu(f, artifact.id, null)).toEqual(['Open', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
  })

  await test.step('Ask the agent to fix starts a new chat about the artifact, which becomes its creator chat', async () => {
    const chatsBefore = (await f.page.evaluate(() => window.__cateE2E!.chatList())).map(chat => chat.id)
    const fix = viewer(f.page, viewerId).getByRole('button', { name: 'Ask the agent to fix' })
    await focusPanel(f, viewerId)
    await fix.click()
    let fresh: { id: string; title: string; hostPanelId: string | null } | undefined
    await expect.poll(async () => (fresh = (await f.page.evaluate(() => window.__cateE2E!.chatList())).find(chat => !chatsBefore.includes(chat.id))) !== undefined, { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => (await artifacts(f.page)).find(item => item.id === artifact.id)?.creatorChat).toBe(`cate-agent:${wsId}:cate-direct:${fresh!.id}`)
    let host: string | undefined
    await expect.poll(async () => (host = await f.page.evaluate(id => window.__cateE2E!.panelIdsOfType('cateAgent').find(panel => window.__cateE2E!.activeCateAgentChatId(panel) === id), fresh!.id)) !== undefined, { timeout: 20_000 }).toBe(true)
    const thread = f.page.locator(`[data-panel-host="${host}"]`)
    await expect(thread).toContainText("Orphan didn't load:", { timeout: 20_000 })
    await expect(thread).toContainText('I will fix it.', { timeout: 30_000 })
    await expect(fix).toBeDisabled()
    await expect(notice(f.page)).toHaveCount(0)
    // Open its chat is back, for the new chat.
    await expect.poll(() => viewerMenu(f, viewerId, null)).toContain('Open its chat')
  })
})

test('T-E-032 search finds an artifact by its label and opens its viewer; the agent\'s workspace_search returns it with its id; contents never match', async () => {
  const { artifact, viewerId, panelId: chat, surface, chatId } = await chatWithArtifact(f, 'Vendor comparison', 'vendor-search', sample.vendors('Quarterly numbers'))
  await showsText(f, viewerId, 'Northwind')
  await close(f.page, viewerId)
  await expect.poll(() => viewerPanels(f.page)).toEqual([])
  // This test's app holds one artifact, so one artifact matches "vendor".
  expect(await artifacts(f.page)).toHaveLength(1)

  await test.step('a ranked result shows the glyph and the label, no path and no snippet', async () => {
    await search(f.page, 'vendor')
    const row = rankedArtifact(f.page, artifact.id)
    await expect(row).toHaveCount(1)
    await expect(row.locator('.ws-filename')).toHaveText('Vendor comparison')
    await expect(row.locator('[data-item-icon="artifact"]')).toHaveCount(1)
    await expect(row.locator('.ws-directory, .ws-location, .ws-snippet')).toHaveCount(0)
    await expect(row).not.toContainText('artifact.jsx')
  })

  await test.step('the kind filter offers Artifacts with its count once more than one kind matched', async () => {
    // REQ-027.5.
    writeFileSync(path.join(f.workspace, 'vendor-notes.txt'), 'vendor call notes: Northwind rang back\n')
    await expect.poll(async () => { await search(f.page, 'vendor'); return overlay(f.page).locator('[data-testid="search-kinds"] [data-kind="artifact"]').count() }, { timeout: 60_000 }).toBe(1)
    const kind = overlay(f.page).locator('[data-testid="search-kinds"] [data-kind="artifact"]')
    await expect(kind).toContainText('Artifacts')
    await expect(kind.locator('.ws-kind-count')).toHaveText('1')
    await kind.click()
    await expect(overlay(f.page).locator('[data-testid="search-document"]')).toHaveCount(1)
    await expect(overlay(f.page).locator('[data-testid="search-document"]:not([data-item-kind="artifact"])')).toHaveCount(0)
    await expect(rankedArtifact(f.page, artifact.id)).toHaveCount(1)
  })

  await test.step('opening the result shows the viewer; opening it again focuses it', async () => {
    // REQ-027.2.
    await rankedArtifact(f.page, artifact.id).locator('.ws-headline').dblclick()
    await expect(overlay(f.page)).toHaveCount(0)
    const panelId = await newViewer(f.page, [])
    await showsText(f, panelId, 'Northwind')
    await expect(viewer(f.page, panelId)).toHaveAttribute('aria-label', 'Vendor comparison')
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await search(f.page, 'vendor')
    await rankedArtifact(f.page, artifact.id).locator('.ws-headline').dblclick()
    await expect.poll(() => activePanel(f.page)).toBe(panelId)
    expect(await viewerPanels(f.page)).toEqual([panelId])
  })

  await test.step('text mode shows one row, the label', async () => {
    await search(f.page, 'vendor', 'text')
    const textRow = overlay(f.page).locator(`[data-testid="search-file"][data-item-kind="artifact"][data-artifact-id="${artifact.id}"]`)
    await expect(textRow).toHaveCount(1)
    await expect(textRow).toContainText('Vendor comparison')
    await expect(textRow).not.toContainText('artifact.jsx')
  })

  for (const mode of ['ranked', 'text'] as const) {
    await test.step(`${mode} search does not search what the file says`, async () => {
      // REQ-027.3: the plain file proves the word is findable.
      await search(f.page, 'Northwind', mode)
      await expect(overlay(f.page)).toContainText('vendor-notes.txt')
      await expect(overlay(f.page).locator('[data-item-kind="artifact"]')).toHaveCount(0)
      await expect(overlay(f.page)).not.toContainText('artifact.jsx')
    })
  }
  await closeSearch(f.page)

  await test.step('kept in a visible folder, its file is still not a file result', async () => {
    // REQ-027.4.
    expect(await f.page.evaluate(id => window.electronAPI.artifactRelocate({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), artifactId: id, destination: 'reports/vendors' }), artifact.id)).toMatchObject({ ok: true })
    writeFileSync(path.join(f.workspace, 'reports', 'summary.txt'), 'Fabrikam summary for the report\n')
    await expect.poll(async () => { await search(f.page, 'Fabrikam', 'text'); return overlay(f.page).textContent() }, { timeout: 60_000 }).toContain('summary.txt')
    await expect(overlay(f.page)).not.toContainText('artifact.jsx')
    await expect(overlay(f.page).locator('[data-item-kind="artifact"]')).toHaveCount(0)
    await search(f.page, 'vendor')
    await expect(rankedArtifact(f.page, artifact.id)).toHaveCount(1)
    await closeSearch(f.page)
  })

  await test.step('the agent\'s workspace_search returns it the same way, with its id', async () => {
    // REQ-027.6.
    await focusPanel(f, chat)
    await send(surface, script([{ name: 'workspace_search', args: { query: 'vendor' } }, { name: 'workspace_search', args: { query: 'Northwind', kinds: ['artifact'] } }]))
    await turnEnds(f.page, chatId, 2)
    const results = (await f.page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id), chatId) as CodingMessage[])
      .flatMap(message => message.type === 'tool' && message.name === 'workspace_search' ? [JSON.parse(message.result ?? '{}') as { hits: Array<{ path?: string; snippet?: string; artifact?: { id: string; label: string } }>; kindCounts?: Record<string, number> }] : [])
    expect(results).toHaveLength(2)
    const hit = results[0].hits.find(candidate => candidate.artifact?.id === artifact.id)
    expect(hit?.artifact).toEqual({ id: artifact.id, label: 'Vendor comparison' })
    expect(hit?.path ?? '').toBe('')
    expect(hit?.snippet ?? '').toBe('')
    expect(results[0].kindCounts?.artifact).toBe(1)
    expect(results[1].hits).toEqual([])
  })
})

test('T-E-011 a viewer that was resized and closed reopens at that size from the Navigator, the chat card and Resources', async () => {
  const { artifact, viewerId, panelId: chat, surface } = await chatWithArtifact(f, 'Resized', 'resized', heading('Resized artifact'))

  await test.step('a resized viewer\'s size is remembered on the artifact', async () => {
    await showsText(f, viewerId, 'Resized artifact')
    expect((await nodeOf(f.page, viewerId))?.size).toEqual({ width: 720, height: 640 })
    const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), viewerId)
    await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 640, height: 500 }), nodeId)
    // The size is remembered on the artifact a moment after the resize (useRememberSize).
    await expect.poll(async () => {
      const view = await f.page.evaluate(id => window.electronAPI.artifactView({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), artifactId: id }), artifact.id)
      return view.ok ? view.artifact.size : null
    }).toEqual({ width: 640, height: 500 })
    await close(f.page, viewerId)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
    await openArtifactsSection(f.page)
  })

  const entries: Array<[string, () => Promise<void>]> = [
    ['the Navigator', () => navRow(f.page, artifact.id).click()],
    ['the chat card', async () => { await focusPanel(f, chat); await cardsIn(f.page, chat, artifact.id).click() }],
    ['Resources', async () => {
      // This chat's overview was never opened.
      await focusPanel(f, chat)
      await surface.locator('[data-slideout-button]').click()
      await surface.locator(`[data-resource-row="artifact:${artifact.id}"] [role="button"]`).click()
    }],
  ]
  for (const [from, click] of entries) {
    await test.step(`reopened from ${from}, it has the remembered size`, async () => {
      await click()
      const panelId = await newViewer(f.page, [])
      expect((await nodeOf(f.page, panelId))?.size).toEqual({ width: 640, height: 500 })
      await showsText(f, panelId, 'Resized artifact')
      await close(f.page, panelId)
      await expect.poll(() => viewerPanels(f.page)).toEqual([])
    })
  }
})

test.describe('with no canvas', () => {
  test('T-E-040 the chat card, the Navigator row and a search result each open the artifact as a tab beside the chat', async () => {
    const { artifact, viewerId, panelId: chat } = await chatWithArtifact(f, 'Tabs only', 'tabs-only', heading('Tabs only artifact'))

    await test.step('the chat becomes a tab and the canvas closes, leaving the window tabs-only', async () => {
      // Closing the canvas asks first; this app answers Close.
      await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      await showsText(f, viewerId, 'Tabs only artifact')
      await close(f.page, viewerId)
      await expect.poll(() => viewerPanels(f.page)).toEqual([])
      await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), chat)
      await close(f.page, ...await panelsOf(f.page, 'canvas'))
      await expect.poll(() => panelsOf(f.page, 'canvas')).toEqual([])
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, chat)).toBe('dock')
      await openArtifactsSection(f.page)
    })

    const entries: Array<[string, () => Promise<void>]> = [
      ['the chat card', () => cardsIn(f.page, chat, artifact.id).click()],
      ['the Navigator', () => navRow(f.page, artifact.id).click()],
      ['search', async () => {
        await search(f.page, 'tabs only')
        await rankedArtifact(f.page, artifact.id).locator('.ws-headline').dblclick()
        await expect(overlay(f.page)).toHaveCount(0)
      }],
    ]
    for (const [from, click] of entries) {
      await test.step(`from ${from}, it opens as a focused tab in a stack beside the chat's`, async () => {
        await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), chat)
        await click()
        const panelId = await newViewer(f.page, [])
        expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId))?.kind).toBe('dock')
        await showsText(f, panelId, 'Tabs only artifact')
        // Its tab carries the label, and the user's own click shows what it opened.
        await expect(f.page.locator(`[data-dock-panel-id="${panelId}"]`)).toContainText('Tabs only')
        await expect.poll(() => activePanel(f.page)).toBe(panelId)
        // Beside the chat, not on top of it.
        expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), panelId)).not.toBe(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), chat))
        expect(await panelsOf(f.page, 'canvas')).toEqual([])
        await close(f.page, panelId)
        await expect.poll(() => viewerPanels(f.page)).toEqual([])
      })
    }
  })
})

// --- Tests that quit the app the way a user does and launch it again --------------

test('T-E-020 every turn that opened or changed an artifact keeps its own card; each opens the latest version, also after a relaunch', async () => {
  test.setTimeout(300_000)
  const file = '.cooperate/artifacts/vendor-comparison/artifact.jsx'
  const { panelId: chat, chatId, surface } = await startPiPanel(f, { x: 60, y: 520 }, script([
    ...makeArtifact('Vendor comparison', 'vendor-comparison', heading('Version one')), { name: 'artifact_open', args: { artifact: 'vendor-comparison' } },
  ]))
  const viewerId = await newViewer(f.page, [])
  await turnEnds(f.page, chatId, 1)
  const artifact = await artifactNamed(f.page, 'Vendor comparison')
  const cards = cardsIn(f.page, chat, artifact.id)

  await test.step('three turns that open or change it leave three full cards', async () => {
    await expect(cards).toHaveCount(1)
    await focusPanel(f, chat)
    await send(surface, script([{ name: 'write', args: { path: file, content: heading('Version two') } }, { name: 'artifact_show', args: { artifact: 'vendor-comparison' } }]))
    await turnEnds(f.page, chatId, 2)
    // Shown and opened in one turn: still one card for that turn (REQ-016.1).
    await send(surface, script([
      { name: 'write', args: { path: file, content: heading('Version three') } },
      { name: 'artifact_show', args: { artifact: 'vendor-comparison' } }, { name: 'artifact_open', args: { artifact: artifact.id } },
      { name: 'artifact_list', args: {} },
    ]))
    await turnEnds(f.page, chatId, 3)
    // Three full cards, none collapsed; create, write and list left none (REQ-016.7).
    await expect(cards).toHaveCount(3)
    await expect(f.page.locator(`[data-panel-host="${chat}"] button[data-made-card="artifact"][data-artifact-card]`)).toHaveCount(3)
    for (const card of await cards.all()) {
      await expect(card).toBeVisible()
      await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
      await expect(card.locator('[data-artifact-card-label]')).toHaveText('Vendor comparison')
      await expect(card.locator('[data-made-open]')).toHaveCount(1)
      await expect(card.locator('img')).toHaveCount(0)
    }
    await showsText(f, viewerId, 'Version three')
  })

  for (const index of [0, 1, 2]) {
    await test.step(`a click on card ${index + 1} focuses the open viewer`, async () => {
      await focusPanel(f, chat)
      const card = cards.nth(index)
      await card.evaluate(element => element.scrollIntoView({ block: 'center' }))
      await card.click()
      await expect.poll(() => activePanel(f.page)).toBe(viewerId)
      expect(await viewerPanels(f.page)).toEqual([viewerId])
    })
  }

  await test.step('closed, the earliest card reopens it beside the chat at the latest version; Enter and Space open a card like a click', async () => {
    await close(f.page, viewerId)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
    await focusPanel(f, chat)
    const first = cards.first()
    await first.evaluate(card => card.scrollIntoView({ block: 'center' }))
    await first.click()
    const reopened = await newViewer(f.page, [])
    await showsText(f, reopened, 'Version three')
    await expect.poll(() => placedBeside(f.page, chat, reopened), { message: 'the reopened viewer is beside the chat' }).toMatchObject(BESIDE)
    // REQ-016.8: the card is one control; Enter and Space open it like a click.
    for (const key of ['Enter', 'Space']) {
      await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
      await focusPanel(f, chat)
      await cards.nth(1).focus()
      await f.page.keyboard.press(key)
      await expect.poll(() => activePanel(f.page), { message: `${key} opens the card` }).toBe(reopened)
    }
    await close(f.page, reopened)
    await expect.poll(() => viewerPanels(f.page)).toEqual([])
  })

  await test.step('after the app is quit and launched again, the cards are still there and still open it', async () => {
    // REQ-016.3.
    relaunched = await relaunch(f)
    const running = relaunched
    await openFauxGate(running)
    const page = running.page
    await expect.poll(() => panelsOf(page, 'cateAgent'), { timeout: 30_000 }).toContain(chat)
    await focusPanel(running, chat)
    const restored = cardsIn(page, chat, artifact.id)
    await expect(restored).toHaveCount(3, { timeout: 30_000 })
    for (const card of await restored.all()) {
      await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
      await expect(card.locator('[data-artifact-card-label]')).toHaveText('Vendor comparison')
    }
    expect(await viewerPanels(page)).toEqual([])
    const first = restored.first()
    await first.evaluate(card => card.scrollIntoView({ block: 'center' }))
    await first.click()
    const after = await newViewer(page, [])
    await showsText(running, after, 'Version three', 20_000)
    await expect.poll(() => placedBeside(page, chat, after), { message: 'after the relaunch the viewer opens beside the chat' }).toMatchObject(BESIDE)
    await focusPanel(running, chat)
    await restored.last().click()
    await expect.poll(() => activePanel(page)).toBe(after)
    expect(await viewerPanels(page)).toEqual([after])
  })
})

test('T-E-031 the sort button shows on hover beside Hide; Sort by Name A to Z reorders, closes the menu, and is kept after a relaunch', async () => {
  test.setTimeout(300_000)
  const section = f.page.locator('[data-nav-section="artifacts"]')
  const sort = section.locator('button[data-artifact-sort]')
  const hide = section.locator('[data-nav-section-hide="artifacts"]')
  const menu = f.page.locator('[role="menu"][aria-label="Sort by"]')
  const item = (key: string) => menu.locator(`[data-artifact-sort-item="${key}"]`)

  await test.step('the section lists by Date updated, newest first', async () => {
    for (const label of ['banana bread', 'Apple pie', 'cherry tart']) await createArtifact(f.page, f.terminal, label)
    await openArtifactsSection(f.page)
    // REQ-026.2.
    await expect.poll(() => navLabels(f.page)).toEqual(['cherry tart', 'Apple pie', 'banana bread'])
  })

  await test.step('the sort button shows with the pointer over the header, beside Hide', async () => {
    // REQ-026.1.
    await f.page.mouse.move(900, 500)
    await f.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await expect(sort).toBeHidden()
    await section.locator('[data-nav-section-toggle="artifacts"]').hover()
    await expect(sort).toBeVisible()
    await expect(hide).toBeVisible()
    const [sortBox, hideBox] = [(await sort.boundingBox())!, (await hide.boundingBox())!]
    expect(sortBox.x + sortBox.width).toBeLessThanOrEqual(hideBox.x)
    expect(hideBox.x - (sortBox.x + sortBox.width)).toBeLessThan(24)
    expect(Math.abs((sortBox.y + sortBox.height / 2) - (hideBox.y + hideBox.height / 2))).toBeLessThan(6)
  })

  await test.step('the menu offers the sorts with Date updated, newest first, checked', async () => {
    await sort.click()
    await expect(menu).toBeVisible()
    await expect(menu.locator('[data-artifact-sort-heading]')).toHaveText('Sort by')
    await expect(menu.locator('[role="menuitemradio"]')).toHaveText(['Date updated', 'Date created', 'Name', 'Newest first', 'Oldest first'])
    await expect(item('updated')).toHaveAttribute('aria-checked', 'true')
    await expect(item('desc')).toHaveAttribute('aria-checked', 'true')
    for (const key of ['created', 'name', 'asc']) await expect(item(key)).toHaveAttribute('aria-checked', 'false')
  })

  await test.step('Name closes the menu and reorders A to Z, whatever the case; Z to A and back reorder too', async () => {
    await item('name').click()
    await expect(menu).toHaveCount(0)
    await expect.poll(() => navLabels(f.page)).toEqual(['Apple pie', 'banana bread', 'cherry tart'])
    await section.locator('[data-nav-section-toggle="artifacts"]').hover()
    await sort.click()
    await expect(menu.locator('[role="menuitemradio"]')).toHaveText(['Date updated', 'Date created', 'Name', 'A to Z', 'Z to A'])
    await expect(item('name')).toHaveAttribute('aria-checked', 'true')
    await expect(item('asc')).toHaveAttribute('aria-checked', 'true')
    await item('desc').click()
    await expect(menu).toHaveCount(0)
    await expect.poll(() => navLabels(f.page)).toEqual(['cherry tart', 'banana bread', 'Apple pie'])
    await section.locator('[data-nav-section-toggle="artifacts"]').hover()
    await sort.click()
    await item('asc').click()
    await expect.poll(() => navLabels(f.page)).toEqual(['Apple pie', 'banana bread', 'cherry tart'])
  })

  await test.step('after the app is quit and launched again, the sort is kept for this workspace', async () => {
    // REQ-026.3: the Navigator saves a moment after a change; quit once the sort is
    // saved with the section's per-root state.
    await expect.poll(async () => Object.values((await f.page.evaluate(() => window.electronAPI.navSidebarGet())).byRoot).map(root => root.artifactSort))
      .toContainEqual({ by: 'name', dir: 'asc' })
    relaunched = await relaunch(f)
    const page = relaunched.page
    const again = page.locator('[data-nav-section="artifacts"]')
    await expect(again).toHaveAttribute('data-open', 'true', { timeout: 30_000 })
    await expect.poll(() => navLabels(page), { timeout: 30_000 }).toEqual(['Apple pie', 'banana bread', 'cherry tart'])
    await again.locator('[data-nav-section-toggle="artifacts"]').hover()
    await again.locator('button[data-artifact-sort]').click()
    const menuAgain = page.locator('[role="menu"][aria-label="Sort by"]')
    await expect(menuAgain.locator('[data-artifact-sort-item="name"]')).toHaveAttribute('aria-checked', 'true')
    await expect(menuAgain.locator('[data-artifact-sort-item="asc"]')).toHaveAttribute('aria-checked', 'true')
  })
})
