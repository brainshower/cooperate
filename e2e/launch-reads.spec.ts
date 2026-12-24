// What a launch reads — Phase: none, a smaller feature
// NO-TRACE: requested directly (Matt, 2026-12-01); no requirement covers it. How a chat's skills, its last turn and its
// saved keys are read is proven in src/main/agents/agentSkillHistoryRuntime.test.ts, src/agent/main/sessionTail.test.ts
// and the key stores' tests.
// One app (extension fixture) with scripted chats. One chat stays open, one is closed; both are made several megabytes
// long while the app is closed. fixtures/launch-reads-recorder.cjs records what the next launch reads.
import { test, expect } from '@playwright/test'
import { readFileSync, readdirSync, writeFileSync, appendFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { EXTENSION_AGENT, launchExtensionFixture, quitCleanly, type ExtensionFixture } from './fixtures/extensions'
import { launchApp } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { SEARCH_PROVIDER_IDS } from '../src/shared/search/providers'
import { PROJECT_DIR, AGENT_DIR } from '../src/shared/brandFolders'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture(); await installFauxResponder(f, EXTENSION_AGENT) })

test.afterEach(async () => { await f?.close() })

const OPEN_MB = 2, CLOSED_MB = 20

/** Make the saved chat whose first message is `said` about `mb` megabytes long, as tool results would. */
function lengthen(workspace: string, said: string, mb: number): void {
  const dir = path.join(workspace, PROJECT_DIR, AGENT_DIR, 'sessions')
  const file = readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => path.join(dir, name)).find(name => statSync(name).isFile() && name.endsWith('.jsonl') && readFileSync(name, 'utf8').includes(said))!
  let parentId = (JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!) as { id: string }).id
  const text = 'made up line\n'.repeat(7_500)
  for (let i = 0; i < mb * 10; i++) {
    const id = `${said.length}x${i}`.padEnd(8, '0')
    appendFileSync(file, JSON.stringify({ type: 'message', id, parentId, timestamp: new Date().toISOString(), message: { role: 'toolResult', toolCallId: `c${i}`, toolName: 'read', content: [{ type: 'text', text }], isError: false, timestamp: Date.now() } }) + '\n')
    parentId = id
  }
}

test('AUX-launch-reads a launch reads the open chat and not the closed one, and decrypts no saved key', async () => {
  test.setTimeout(150_000)
  const open = await startPiPanel(f, { x: 60, y: 520 }, 'the open chat')
  const closed = await startPiPanel(f, { x: 900, y: 520 }, 'the other, closed chat')
  await expect(open.surface.locator('[data-message-role="assistant"]')).not.toHaveCount(0, { timeout: 30_000 })
  await expect(closed.surface.locator('[data-message-role="assistant"]')).not.toHaveCount(0, { timeout: 30_000 })
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id), closed.panelId)
  await focusPanel(f, open.panelId)
  await quitCleanly(f.app)
  lengthen(f.workspace, 'the open chat', OPEN_MB)
  lengthen(f.workspace, 'the other, closed chat', CLOSED_MB)
  const key = Buffer.from('made up').toString('base64')
  writeFileSync(path.join(f.userData, 'search-api-keys.json'), JSON.stringify(Object.fromEntries(SEARCH_PROVIDER_IDS.map(id => [id, key]))))
  writeFileSync(path.join(f.userData, 'speech-api-keys.json'), JSON.stringify({ deepgram: key }))

  const reads = path.join(f.home, 'launch-reads.log')
  writeFileSync(reads, '')
  const launched = await launchApp({
    userDataDir: f.userData, homeDir: f.home, firstPaint: '[data-app-sidebar="left"]',
    env: { ZDOTDIR: '/tmp/emptyzdot', PI_OFFLINE: '1', LAUNCH_READS_FILE: reads }, mainPreload: [path.join(__dirname, 'fixtures', 'launch-reads-recorder.cjs')],
  })
  f.app = launched.electronApp
  f.page = launched.mainWindow
  await expect(f.page.locator('[data-message-role="user"]').filter({ hasText: 'the open chat' })).toHaveCount(1, { timeout: 30_000 })
  const recorded = () => readFileSync(reads, 'utf8').split('\n')
  const megabytes = () => recorded().reduce((sum, line) => sum + (line.startsWith('bytes ') ? Number(line.slice(6)) : 0), 0) / 1e6
  expect(megabytes()).toBeGreaterThan(OPEN_MB)
  // Whatever was going to read the closed chat has had its time.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- a negative over time has no signal to poll
  await f.page.waitForTimeout(5_000)
  expect(megabytes()).toBeLessThan(CLOSED_MB)
  expect(recorded().filter(line => line === 'decrypt')).toEqual([])
})
