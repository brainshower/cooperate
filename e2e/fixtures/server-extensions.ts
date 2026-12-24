// Extensions on the server pair (Always-On Server REQ-030; Test Plan §4.11): helpers for the
// cases where a joined workspace shows the server copy's extension.
//
// The extension is the `server-fixture` (fixtures/extensions.ts, files in
// extensions/server-fixture): its program serves its page, and the page reports on its root's
// data-* attributes the build marker baked into its files (variant `a` or `b`), its program's
// `/where` answer (pid, working folder, API port), and what its Write, API check, Echo and
// Read buttons got back. Variant `a` declares `workspace.read` (Read: `cate.workspace.read` of
// `SERVER_FIXTURE_READ_FILE`); `b` doesn't, so its Read is refused by the manifest of the copy
// that judges it. It is installed with the real `cooperate extension add` in an agent
// terminal of the copy named, in a folder of that copy's own, and approved in that copy's
// Needs input (as T-E-23.2.35 does). The server copy offers mirroring unless its `serverEnv`
// has `SERVE_WITHHOLD_EXTENSIONS_ENV` (fixtures/server-pair.ts).
//
// The panel is opened through the renderer harness (`createExtensionPanel`), an arrange
// path: a case whose objective is the new-panel menu (REQ-030 AC12) presses the toolbar's
// `[data-extension-tool]` itself. The assertions that prove a case stay in its spec.
import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readyActorTerminal } from './workspace-cli-terminal'
import { frame, installFromTerminal, panelData, panelLoaded, writeFixtureExtension, type ExtensionFixture } from './extensions'
import { openWorkspaceFolder, type PairCopy } from './server-pair'

export const SERVER_FIXTURE_ID = 'server-fixture'
export type ServerFixtureVariant = 'a' | 'b'

/** What the fixture's buttons write: Write sets `page-write` from the page; API check has the
 *  program set `api-check` through its own API endpoint. Both in the workspace's
 *  `.cooperate/extensions/server-fixture/storage.json` on the copy that answers. */
export const SERVER_FIXTURE_WRITES = {
  page: { key: 'page-write', value: 'written-by-page' },
  program: { key: 'api-check', value: 'checked-by-program' },
} as const

/** The file the page's Read button reads (`cate.workspace.read`), relative to the workspace. */
export const SERVER_FIXTURE_READ_FILE = 'server-fixture-read.txt'

/** The program's answer to `/where`. */
export interface FixtureProgram { pid: number; cwd: string; apiPort: number | null }

/** What the fixture's page shows. The button results are null until the button was pressed. */
export interface FixturePage {
  build: string
  program: FixtureProgram | { ok: false; error: string }
  writeResult: unknown
  apiCheck: unknown
  /** How many API check presses the page's handler took (counted before it asks its program). */
  apiAttempts: number
  echo: unknown
  readResult: unknown
}

/** Install the server fixture (variant `a` or `b`) on `copy`: the copy opens `folder` (a folder
 *  of its own, created here), starts an agent terminal there, runs `cooperate extension add`
 *  and approves it in Needs input. The extension lands in that copy's home only. */
export async function installServerFixture(copy: PairCopy, variant: ServerFixtureVariant, folder: string): Promise<void> {
  await test.step(`the ${copy.role} copy installs the server fixture, variant ${variant}`, async () => {
    await openWorkspaceFolder(copy, folder)
    const terminal = await readyActorTerminal(copy.page, { x: 80, y: 80 })
    const fixture = { page: copy.page, app: copy.app, home: copy.home, terminal } as unknown as ExtensionFixture
    const added = await installFromTerminal(fixture, writeFixtureExtension(copy.home, variant === 'b' ? 'server-fixture-b' : 'server-fixture'))
    expect(added.extension.id, 'the fixture is installed').toBe(SERVER_FIXTURE_ID)
  }, { box: true })
}

/** The toolbar's button for an extension in the workspace in front. While joined, it is there
 *  only once the server's list has been read (REQ-030 AC12). */
export function extensionTool(page: Page, extensionId = SERVER_FIXTURE_ID): Locator {
  return page.locator(`[data-extension-tool="${extensionId}"]`)
}

/** Wait until the workspace in front offers the extension in its toolbar. */
export async function waitForExtensionTool(page: Page, extensionId = SERVER_FIXTURE_ID, timeout = 30_000): Promise<void> {
  await expect(extensionTool(page, extensionId), `the toolbar offers ${extensionId}`).toBeVisible({ timeout })
}

/** Open a panel of the extension (its first panel, `main`) in the selected workspace of
 *  `copy`, through the renderer harness. Waits for the toolbar's button first, so a joined
 *  copy asks with the server's list in hand. Returns the panel id. */
export async function openFixturePanel(copy: PairCopy, at = { x: 520, y: 140 }, extensionId = SERVER_FIXTURE_ID): Promise<string> {
  return test.step(`open a ${extensionId} panel on the ${copy.role} copy`, async () => {
    await waitForExtensionTool(copy.page, extensionId)
    const panelId = await copy.page.evaluate(({ id, point }) => window.__cateE2E!.createExtensionPanel(id, 'main', point), { id: extensionId, point: at })
    await expect(frame(copy.page, panelId), 'the panel\'s frame is drawn').toHaveCount(1, { timeout: 15_000 })
    return panelId
  }, { box: true })
}

/** A panel made from a menu lands on the canvas: when the app asks "Pick a spot", the first
 *  spot is taken (as extension-menus.spec.ts does). */
export async function placeOnCanvas(page: Page, panelId: string): Promise<void> {
  await test.step('the new panel is placed on the canvas', async () => {
    const onCanvas = async () => (await page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId))?.kind === 'canvas'
    await expect.poll(async () => await onCanvas() || await page.getByText('Pick a spot', { exact: false }).isVisible(), { timeout: 15_000 }).toBe(true)
    if (!await onCanvas()) await page.keyboard.press('1')
    await expect.poll(onCanvas, { message: 'the panel is on the canvas' }).toBe(true)
  }, { box: true })
}

/** The frame's mode (`[data-extension-mode]`: pending, content, not-on-server, removed,
 *  local-only, …), or null when the frame isn't drawn. */
export async function extensionMode(page: Page, panelId: string): Promise<string | null> {
  const drawn = frame(page, panelId)
  return await drawn.count() === 0 ? null : drawn.getAttribute('data-extension-mode')
}

/** What the fixture's page shows, once it has loaded (its `/where` answered). */
export async function fixturePage(copy: PairCopy, panelId: string): Promise<FixturePage> {
  return parsePage(await panelLoaded(copy.app, copy.page, panelId))
}

/** What the fixture's page shows now, without waiting; null before it drew. */
export async function fixturePageNow(copy: PairCopy, panelId: string): Promise<FixturePage | null> {
  const data = await panelData(copy.app, copy.page, panelId)
  return data ? parsePage(data) : null
}

function parsePage(data: Record<string, string>): FixturePage {
  const json = (value: string | undefined) => value === undefined ? null : JSON.parse(value) as unknown
  return {
    build: data.build ?? '',
    program: json(data.program) as FixturePage['program'],
    writeResult: json(data.writeResult),
    apiCheck: json(data.apiCheck),
    apiAttempts: Number(data.apiAttempts ?? 0),
    echo: json(data.echo),
    readResult: json(data.readResult),
  }
}

/** The working folders of running `node` processes under `root` (`lsof`: a fixture program
 *  runs in its install folder, under the home of the copy that started it). */
export function nodeFoldersUnder(root: string): string[] {
  let listed = ''
  try { listed = execFileSync('lsof', ['-a', '-d', 'cwd', '-c', 'node', '-Fn'], { encoding: 'utf8' }) } catch { /* no node process: lsof exits 1 */ }
  return listed.split('\n').filter(line => line.startsWith('n') && line.slice(1).startsWith(root)).map(line => line.slice(1))
}

/** The processes listening on loopback TCP `port` (`lsof -iTCP:<port> -sTCP:LISTEN`); none: []. */
export function listenersOn(port: number): number[] {
  let listed = ''
  try { listed = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' }) } catch { /* nobody listens: lsof exits 1 */ }
  return [...new Set(listed.split('\n').filter(line => line.startsWith('p')).map(line => Number(line.slice(1))))]
}

/** `pid` and every process descended from it (`ps`): an app copy's main process, its helpers
 *  and its runtime back end. */
export function processTree(pid: number): number[] {
  const parents = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).split('\n')
    .map(line => line.trim().split(/\s+/).map(Number)).filter(pair => pair.length === 2 && pair.every(Number.isFinite))
  const tree = [pid]
  for (let i = 0; i < tree.length; i++) for (const [child, parent] of parents) if (parent === tree[i] && !tree.includes(child)) tree.push(child)
  return tree
}

/** Every `storage.json` under `root` whose text has `value` (`find`, which also looks in
 *  dot-folders such as `.cooperate`): where an extension's workspace storage holds it. */
export function storageFilesHolding(root: string, value: string): string[] {
  const files = execFileSync('find', [root, '-type', 'f', '-name', 'storage.json'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  return files.filter(file => readFileSync(file, 'utf8').includes(value))
}

/** The pids of running `node` processes whose working folder is under `root` (`lsof`). */
export function nodePidsUnder(root: string): number[] {
  let listed = ''
  try { listed = execFileSync('lsof', ['-a', '-d', 'cwd', '-c', 'node', '-Fpn'], { encoding: 'utf8' }) } catch { /* no node process: lsof exits 1 */ }
  const pids: number[] = []
  let pid = 0
  for (const line of listed.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && line.slice(1).startsWith(root)) pids.push(pid)
  }
  return pids
}

/** How many `/api-check` requests the fixture's program `pid` has had, asked of the program
 *  itself on the port it listens on (`lsof`), so a press refused before the program is reached
 *  and one that never left the page read the same. */
export async function programApiRequests(pid: number): Promise<number> {
  const listed = execFileSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' })
  const port = listed.split('\n').find(line => line.startsWith('n'))?.split(':').pop()
  if (!port) throw new Error(`the fixture program ${pid} listens on no port`)
  const answer = await fetch(`http://127.0.0.1:${port}/requests`)
  return ((await answer.json()) as { apiCheck: number }).apiCheck
}
