// Quick chat — keeping a note conversation across quit — Phase 25 (REQ-001, REQ-002)
// Test Plan: provenance-foundations §4.1.1
// Both launches share this test's scratch profile. A scripted provider answers in the note pane.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchApp, closeApp } from './fixtures/electron-app'
import { quitCleanly } from './fixtures/workspace-chooser'
import { installFauxResponder } from './fixtures/faux-pi'
import type { Chat } from '../src/shared/types'

let app: ElectronApplication, page: Page, base: string, workspace: string, userData: string
async function launch() {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, start: workspace }))
}

test.beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'orbit-quick-')))
  workspace = path.join(base, 'notes')
  userData = path.join(base, 'profile')
  await mkdir(workspace)
  await mkdir(path.join(workspace,'.cooperate'))
  await writeFile(path.join(workspace,'.cooperate/chats.json'),JSON.stringify({ version:1, chats:[{ id:'visible',title:'Visible chat',createdAt:1,updatedAt:1 }] }))
  const note = path.join(workspace,'orbit.md')
  await writeFile(note, '# Violet orbit')
  await launch()
  await installFauxResponder({ workspace,userData,app,page }, "() => fauxAssistantMessage('The violet orbit lasts a month.')")
  await page.evaluate(file => window.__cateE2E!.openFile(file, {x:150,y:120}), note)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  await rm(base, { recursive:true, force:true })
})

async function savedChats(): Promise<Chat[]> {
  const data = await readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8')
  return JSON.parse(data).chats
}

test('T-E-25.1.01 a quick chat stays out of the sidebar while open and survives closing and restarting with its transcript intact', async () => {
  const pane = page.locator('[data-attached-chat]')

  const closed = await test.step('Ask about the note and close the pane', async () => {
    await page.locator('[data-attach-chat]').click()
    await pane.locator('textarea').first().fill('How long is the orbit?')
    await pane.getByRole('button',{ name:'Send', exact:true }).click()
    await expect(pane.getByText('The violet orbit lasts a month.')).toBeVisible({timeout:45000})
    const open = (await savedChats()).find(chat => chat.quick)
    expect(open).toBeDefined()
    expect(open!.archivedAt).toBeUndefined()
    await expect(page.locator('[data-chat-row="visible"]')).toBeVisible()
    await expect(page.locator(`[data-chat-row="${open!.id}"]`)).toHaveCount(0)

    await pane.getByRole('button',{name:'Close quick chat'}).click()
    await expect(pane).toHaveCount(0)
    // Startup recovery must not hide a missing archive at close.
    const saved = (await savedChats()).find(chat => chat.id === open!.id)
    expect(saved?.archivedAt).toBeGreaterThan(0)
    return saved!
  })

  await test.step('Quit cleanly and reopen the same workspace', async () => {
    await quitCleanly(app)
    // The chat list names files inside the workspace relative to its folder.
    // Only the asynchronous load sweep can add this sibling to chats.json.
    const orphanId = randomUUID()
    const orphan = path.join(path.dirname(path.dirname(path.resolve(workspace, closed.sessionFile!))), orphanId)
    await mkdir(orphan)
    await writeFile(path.join(orphan, 'orphan.jsonl'), '{"type":"session","timestamp":"2026-12-18T00:00:00Z"}\n')
    await launch()
    await expect.poll(async () => (await savedChats()).find(chat => chat.id === orphanId)?.archivedAt).toBeGreaterThan(0)
    const quick = (await savedChats()).find(chat => chat.id === closed.id)
    expect(quick).toMatchObject({ quick:true, archivedAt:expect.any(Number), quickSubject:{ kind:'file',name:'orbit.md' } })
    expect(await readFile(path.resolve(workspace, quick!.sessionFile!), 'utf8')).toContain('The violet orbit lasts a month.')
    await expect(page.locator('[data-chat-row="visible"]')).toBeVisible()
    await expect(page.locator('[data-chat-row="' + quick!.id + '"]')).toHaveCount(0)
  })
})
