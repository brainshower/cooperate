// Phase workspace portability — conversation continuity and diagnostics (REQ-014 through REQ-020)
// Test Plan: workspace-portability §3
import { test, expect, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { chooserProfile, launchCopy, seedProfile, quitCleanly } from './fixtures/workspace-chooser'
import { closeApp } from './fixtures/electron-app'
import { installFauxResponder } from './fixtures/faux-pi'
import { windowTab } from './fixtures/window-tabs'
import { PROJECT_DIR, PROJECT_AGENT_DIR } from '../src/shared/brandFolders'
import { E2E_TIMEOUT_45000_MS } from './fixtures/timeouts'

let profile: ReturnType<typeof chooserProfile>, root: string, page: Page, app: ElectronApplication
const panels = ['first', 'second', 'third']
const id = '12345678-1234-4123-8123-123456789ab'
const session = (i: number) => PROJECT_AGENT_DIR + '/sessions/--old--/stamp_' + id + i + '.jsonl'
function put(name: string, content: string) {
  const file = path.join(root, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}
function history(i: number, moved = false) {
  const timestamp = '2026-01-01T00:00:00Z'
  put(
    moved ? session(i).replace('--old--', '--new--') : session(i),
    [
      { type: 'session', version: 3, id: id + i, timestamp, cwd: root },
      {
        type: 'message',
        id: '1234abcd',
        parentId: null,
        timestamp,
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Saved question ' + i }],
          timestamp: Date.parse(timestamp),
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n') + '\n',
  )
}
const saved = () => JSON.parse(readFileSync(path.join(root, PROJECT_DIR, 'chats.json'), 'utf8')).chats
function seed(missing = false, moved = false, legacy = false) {
  const zones = Object.fromEntries(
    ['left', 'right', 'bottom', 'center'].map((position) => [
      position,
      {
        position,
        size: 260,
        visible: position === 'center',
        layout: position === 'center' ? { type: 'tabs', id: 'tabs', panelIds: panels, activeIndex: 0 } : null,
      },
    ]),
  )
  const chats = panels.map((hostPanelId, i) => ({
    hostPanelId,
    id: 'story' + i,
    title: 'Travel ' + i,
    sessionFile: session(i),
    createdAt: 1,
    updatedAt: 2,
    lastMessageAt: 2,
  }))
  put(
    PROJECT_DIR + '/workspace.json',
    JSON.stringify({
      version: 1,
      name: 'Research',
      color: '',
      dockState: { zones },
      panels: Object.fromEntries(panels.map((p) => [p, { type: 'cateAgent', title: p }])),
    }),
  )
  put(PROJECT_DIR + '/chats.json', JSON.stringify({ version: 1, chats }))
  if (!legacy) put(PROJECT_DIR + '/format.json', JSON.stringify({ formatVersion: 2, migrations: [] }))
  if (!missing) history(0, moved)
  history(1)
  history(2)
}
async function launch() {
  const copy = await launchCopy(profile, 'chooser')
  app = copy.app
  page = copy.page
  await installFauxResponder(
    { app, page, userData: profile.userDataDir, workspace: root },
    `(context)=>fauxAssistantMessage(JSON.stringify(context.messages).includes('Saved question')?'History retained':'No history')`,
  )
  await openFolder()
}
async function openFolder() {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog
  }, root)
  await page.getByTestId('workspace-chooser-existing').click()
  await page.getByTestId('chooser-choose').click()
  await expect(page.getByTestId('chooser-folder')).toHaveText(root)
  await page.getByTestId('chooser-create').click()
  await expect(page.getByTestId('workspace-header-toggle')).toContainText('Research')
}
async function restart() {
  await quitCleanly(app)
  await launch()
}
async function reopen() {
  const opened = await page.evaluate(async (folder) => {
    const api = window.__cateE2E!
    api.removeWorkspace(api.selectedWorkspaceId())
    const id = api.addWorkspace()
    await api.selectWorkspace(id)
    return api.setWorkspaceRoot(folder)
  }, root)
  expect(opened).toBe(true)
}
const transcript = () => page.getByTestId('pi-transcript').filter({ visible: true })
const notice = () => page.getByTestId('transient-notice')
const report = () => page.getByTestId('workspace-diagnostics')
async function settings() {
  await page.evaluate(() =>
    window.__cateE2E!.openSettings({
      screen: 'workspace',
      workspaceId: window.__cateE2E!.selectedWorkspaceId(),
      section: 'about',
    }),
  )
}
async function continued() {
  seed(true)
  await launch()
  await expect(page.getByTestId('missing-history')).toContainText('without')
  await page.getByTestId('continue-without-history').click()
  await expect.poll(() => saved().length).toBe(4)
  expect(saved()[3].continuedFromChatId).toBe('story0')
  expect(saved()[0].sessionFile).toBe(session(0))
}

test.beforeEach(() => {
  profile = chooserProfile()
  root = profile.folder('Research')
  seedProfile(profile.userDataDir, { trusted: [root, profile.folder('Second')] })
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  profile.remove()
})

test(
  'T-E-905 Close and reopen without quitting',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-014: When opening the workspace, the app shall ensure this outcome — Three original transcripts visible.',
    },
  },
  async () => {
    seed()
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await reopen()
    for (const [i, panel] of panels.entries()) {
      await windowTab(page, panel).click()
      await expect(transcript()).toContainText('Saved question ' + i)
    }
    expect(saved().map((chat: { hostPanelId: string }) => chat.hostPanelId)).toStrictEqual(panels)
  },
)

test(
  'T-E-906 Quit and relaunch',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-014: When opening the workspace, the app shall ensure this outcome — Original transcript visible.',
    },
  },
  async () => {
    seed()
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await restart()
    await expect(transcript()).toContainText('Saved question 0')
  },
)

test(
  'T-E-907 Continue restored conversation',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-014: When opening the workspace, the app shall ensure this outcome — Agent receives previous context.',
    },
  },
  async () => {
    seed()
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await reopen()
    await expect(transcript()).toContainText('Saved question 0')
    const input = page.getByTestId('chat-composer-input').filter({ visible: true })
    await input.fill('Carry on')
    await input.press('Enter')
    await expect(transcript()).toContainText('History retained', { timeout: E2E_TIMEOUT_45000_MS })
  },
)

test(
  'T-E-908 Close panel then select chat',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-014: When opening the workspace, the app shall ensure this outcome — Same transcript returns.',
    },
  },
  async () => {
    seed()
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await page.evaluate(() => window.__cateE2E!.closePanel('first'))
    await expect.poll(() => saved()[0].hostPanelId).toBeUndefined()
    await page.evaluate(() => window.__cateE2E!.openChat('story0', true))
    await expect(transcript()).toContainText('Saved question 0')
  },
)

test(
  'T-E-909 Open relocated transcript',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-016: When opening the workspace, the app shall ensure this outcome — Original messages rendered.',
    },
  },
  async () => {
    seed(false, true)
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    expect(saved()[0].sessionFile).toContain('--new--')
  },
)

test(
  'T-E-910 Open missing transcript',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-017: When opening the workspace, the app shall ensure this outcome — Named chat remains visible.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(page.getByTestId('chat-row-story0')).toContainText('Travel 0')
    await expect(page.getByTestId('missing-history')).toBeVisible()
    expect(saved()[0].sessionFile).toBe(session(0))
  },
)

test(
  'T-E-911 Continue missing chat',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-017: When opening the workspace, the app shall ensure this outcome — Explain context gap and preserve link.',
    },
  },
  async () => {
    await continued()
    expect(saved()[3].continuedFromChatId).toBe(saved()[0].id)
  },
)

test(
  'T-E-912 Return original after continuation',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-017: When opening the workspace, the app shall ensure this outcome — Both conversations survive.',
    },
  },
  async () => {
    await continued()
    history(0)
    await restart()
    await expect(windowTab(page, 'first')).toBeVisible()
    await page.getByTestId('chat-row-story0').click()
    await expect(transcript()).toContainText('Saved question 0')
    expect(saved()).toHaveLength(4)
  },
)

test(
  'T-E-913 Auto repair a moved chat',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-019: When opening the workspace, the app shall ensure this outcome — No warning for repaired resource.',
    },
  },
  async () => {
    seed(false, true)
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await expect(notice()).toHaveCount(0)
  },
)

test(
  'T-E-914 Open workspace with losses',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-019: When opening the workspace, the app shall ensure this outcome — Brief summary and Review.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(notice()).toContainText('Research')
    await page.getByTestId('transient-notice-action').click()
    await expect(report()).toContainText('Travel 0')
  },
)

test(
  'T-E-915 Reopen with same findings',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-019: When opening the workspace, the app shall ensure this outcome — No repeat warning.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(notice()).toBeVisible()
    await restart()
    await expect(page.getByTestId('chat-row-story0')).toBeVisible()
    await expect(notice()).toHaveCount(0)
  },
)

test(
  'T-E-916 Restore then lose the same resource',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-019: When opening the workspace, the app shall ensure this outcome — Warn again.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(notice()).toBeVisible()
    history(0)
    await restart()
    await expect(transcript()).toContainText('Saved question 0')
    rmSync(path.join(root, session(0)))
    await restart()
    await expect(notice()).toContainText('Research')
  },
)

test(
  'T-E-917 Open diagnostics and check again',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-020: When opening the workspace, the app shall ensure this outcome — Resolved finding disappears.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await settings()
    await expect(report()).toContainText('Travel 0')
    history(0)
    await page.getByTestId('check-workspace').click()
    await expect(report()).toContainText('No outstanding')
  },
)

test(
  'T-E-918 Open with missing worktrees',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-020: When opening the workspace, the app shall ensure this outcome — No disruptive checkout notice.',
    },
  },
  async () => {
    seed()
    put(
      PROJECT_DIR + '/session.json',
      JSON.stringify({ version: 1, panels: {}, worktrees: [{ id: 'work', color: 'red', path: 'unavailable' }] }),
    )
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await expect(notice()).toHaveCount(0)
    await settings()
    await expect(report()).toContainText('unavailable')
  },
)

test(
  'T-E-919 Open different workspaces',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-020: When opening the workspace, the app shall ensure this outcome — Correct workspace report.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await settings()
    await expect(report()).toContainText('Travel 0')
    await quitCleanly(app)
    root = profile.folder('Second')
    seed()
    await launch()
    await settings()
    await expect(report()).toContainText('No outstanding')
  },
)

test(
  'T-E-920 Upgrade legacy folder and reopen twice',
  {
    annotation: {
      type: 'requirement',
      description:
        'REQ-014: When opening the workspace, the app shall ensure this outcome — Same chat and one migration.',
    },
  },
  async () => {
    seed(false, false, true)
    await launch()
    await expect(transcript()).toContainText('Saved question 0')
    await reopen()
    await expect(transcript()).toContainText('Saved question 0')
    await reopen()
    await expect(transcript()).toContainText('Saved question 0')
    expect(JSON.parse(readFileSync(path.join(root, PROJECT_DIR, 'format.json'), 'utf8')).migrations).toHaveLength(1)
  },
)

test(
  'T-E-921 recheck restores a returned session into the existing window',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-017: When a transcript returns during use, the workspace shall restore its messages on recheck.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(page.getByTestId('missing-history')).toBeVisible()
    await settings()
    await expect(report()).toContainText('Travel 0')
    history(0, true)
    await page.getByTestId('check-workspace').click()
    await expect(report()).toContainText('No outstanding')
    await page.keyboard.press('Escape')
    await expect(transcript()).toContainText('Saved question 0')
  },
)

test(
  'T-E-922 retry recovers a session which returned at another path',
  {
    annotation: {
      type: 'requirement',
      description: 'REQ-017: When a transcript moves, the workspace shall attempt verified recovery on retry.',
    },
  },
  async () => {
    seed(true)
    await launch()
    await expect(page.getByTestId('missing-history')).toBeVisible()
    history(0, true)
    await page.getByTestId('retry-chat-history').click()
    await expect(transcript()).toContainText('Saved question 0')
  },
)
