// Project folder name — every per-project state file lands in the registry's project folder — Phase 20 (REQ-002, REQ-003)
// Test Plan: cooperate-rename §4.1.2
// One app per test (the board fixture: a fresh profile, home and project folder, and an agent
// terminal running the real CLI). The project is opened, a chat is started in the agent panel on the
// scripted provider (fixtures/faux-pi.ts, no real model) and a board item is added from the
// terminal; then the project folder on disk is read. The folder names come from the registry
// (`BRAND.pinned.projectDirName`, `agentDirName`), never spelled here, so the case holds when the
// values change.
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures/board-test'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { BRAND } from '../src/shared/brand'

const PROJECT_DIR = BRAND.pinned.projectDirName
const AGENT_DIR = BRAND.pinned.agentDirName
/** Made by the board fixture before launch (its stand-in `claude` on PATH), not by the app. */
const FIXTURE_FOLDER = '.e2e-bin'

/** Every file below `folder`, relative to it, with `/` separators. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort()
}

test('T-E-20.1.01 a project, a chat and a board item keep every state file in the registry\'s project folder and nowhere else', async ({ boardFixture: f }) => {
  test.setTimeout(180_000)
  const project = path.join(f.workspace, PROJECT_DIR)

  await test.step('start a chat in the agent panel and get its reply', async () => {
    await installFauxResponder(f, '() => fauxAssistantMessage([fauxText("Ready when you are")])')
    const chat = await startPiPanel(f, { x: 640, y: 160 }, 'Say you are ready')
    await expect(chat.surface.getByText('Ready when you are', { exact: true })).toBeVisible({ timeout: 30_000 })
  })

  await test.step('add a board item from the agent terminal', async () => {
    const board = await f.create('Launch plan')
    await f.add(board.id, 'Write the release notes')
  })

  // The board, the chat list and the workspace are saved as they change; wait for each on disk,
  // wherever in the project it lands.
  await expect.poll(() => filesUnder(f.workspace).filter(file => file.endsWith('.card.md')), { timeout: 15_000 }).toHaveLength(1)
  await expect.poll(() => filesUnder(f.workspace).filter(file => /(^|\/)(chats|workspace)\.json$/.test(file)), { timeout: 15_000 }).toHaveLength(2)

  // Nothing else in the project: no second state folder, no stray file at the root.
  expect(readdirSync(f.workspace).sort()).toEqual([FIXTURE_FOLDER, PROJECT_DIR].sort())

  // The project folder holds the workspace, its lock, the chat list, the board and the agent's folder.
  expect(readdirSync(project)).toEqual(expect.arrayContaining(['.gitignore', 'boards', AGENT_DIR, 'chats.json', 'session.json', 'workspace.json', 'workspace.lock']))
  const files = filesUnder(project)
  // The board and its card are under the project folder's boards/.
  expect(files.filter(file => file.endsWith('.card.md'))).toEqual([expect.stringMatching(/^boards\/launch-plan\/[^/]+\.card\.md$/)])
  // The agent's own folder is the registry's agent folder, and the chat's session is in it.
  expect(statSync(path.join(project, AGENT_DIR)).isDirectory()).toBe(true)
  expect(files.filter(file => file.startsWith(`${AGENT_DIR}/sessions/`) && file.endsWith('.jsonl'))).toHaveLength(1)
})
