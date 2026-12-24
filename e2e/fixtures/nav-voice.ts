// Voice conversations in the nav (Voice Chats in Nav): a workspace whose chats
// are written to disk before the app starts, the voice-mode app on it, and the
// nav's own locators. Seeding is arranging; every act and final assertion in a
// spec goes through the nav.
import { expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { removeTempFolders } from './electron-app'
import { launchVoiceAt, STACK_RESPONDER } from './voice-mode'
import { chooseNativeMenu } from './board-test'
import type { BoardFixture } from './board'
import type { SpeechScript } from './voiceFakes'
import { makeTestTemp } from '../../src/test/testTempFolder'

export type NavVoiceFixture = Awaited<ReturnType<typeof launchVoiceAt>>

export interface SeedChat { id: string; title: string; /** How long ago its last message was, in minutes. */ minutesAgo: number; pinned?: boolean; pinOrder?: number; summary?: string }

const MINUTE = 60_000
const record = (chat: SeedChat, now: number) => ({
  id: chat.id, title: chat.title, createdAt: now - chat.minutesAgo * MINUTE, updatedAt: now - chat.minutesAgo * MINUTE, lastMessageAt: now - chat.minutesAgo * MINUTE,
  ...(chat.pinned ? { pinned: true, pinOrder: chat.pinOrder ?? 0 } : {}),
})
/** A typed chat as the app saves one: no window. */
export const typedChat = (chat: SeedChat, now = Date.now()) => record(chat, now)
/** A finished, seen voice conversation as the app saves one. */
export const voiceChat = (chat: SeedChat, now = Date.now()) => {
  const at = now - chat.minutesAgo * MINUTE
  return {
    ...record(chat, now), model: { provider: 'faux', model: 'faux-1' },
    voice: { model: { provider: 'faux', id: 'faux-1' }, thinkingLevel: 'off', createdVia: 'key', lastActiveAt: at, seenFinishedAt: at, overviewAutoOpened: true, ...(chat.summary ? { summary: chat.summary } : {}) },
  }
}

/** Fresh user data and a workspace holding `chats`. The caller removes both. */
export function seededFolders(chats: unknown[]): { userData: string; workspace: string } {
  const userData = makeTestTemp('nav-voice-userdata-')
  const workspace = realpathSync(makeTestTemp('nav-voice-workspace-'))
  mkdirSync(path.join(workspace, '.cooperate'), { recursive: true })
  writeFileSync(path.join(workspace, '.cooperate/chats.json'), JSON.stringify({ version: 1, chats }))
  return { userData, workspace }
}
/** The closing app can still write into its workspace for a moment after it
 *  exits; the shared remover retries, and never fails a test on its cleanup. */
export function removeFolders(folders: string[]): void {
  removeTempFolders(...folders.splice(0))
}

/** The voice-mode app (fake microphone and speech service, faux agent) on the seeded folders. */
export function launchNavVoice(folders: { userData: string; workspace: string }, options: { script?: SpeechScript } = {}): Promise<NavVoiceFixture> {
  return launchVoiceAt(folders, { responder: STACK_RESPONDER, tokensPerSecond: 100, ...options })
}

/** Quit the way a user does: any quit question answered Quit, and a clean exit
 *  required, so everything the app saves on quit is saved. */
export async function quitCleanly(app: ElectronApplication): Promise<void> {
  const child = app.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await app.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'the app must quit cleanly').toBe(0)
}

export const navRow = (page: Page, chatId: string) => page.locator(`[data-nav-sidebar] [data-chat-row="${chatId}"]`)
/** The chat ids under one heading, top to bottom. */
export const navGroup = (page: Page, name: 'pinned' | 'recents' | 'voice' | 'typed') =>
  page.locator(`[data-nav-sidebar] [data-nav-chat-group="${name}"] [data-chat-row]`).evaluateAll(rows => rows.map(row => row.getAttribute('data-chat-row')))
export const conversationsHeader = (page: Page) => page.locator('[data-nav-sidebar] [data-nav-conversations-header]')
export const conversationsToggle = (page: Page) => page.locator('[data-nav-sidebar] [data-nav-conversations-toggle]')
export const groupingButton = (page: Page) => page.locator('[data-nav-sidebar] [data-nav-chat-grouping]')
/** The row marked as the conversation the voice key continues. It is drawn only while the Voice view is visible. */
export const currentRows = (page: Page) => page.locator('[data-nav-sidebar] [data-chat-current="true"]')
/** Open the Voice view the way a person does, by the toolbar's Voice button (the canvas
 *  bar, or the rail in a workspace with no canvas); the current row is marked only while it shows. */
export async function openVoiceView(page: Page): Promise<void> {
  await page.locator('[data-toolbar-layout="horizontal"] [data-toolbar-voice], [data-toolbar-layout="rail"] [data-toolbar-voice]').first().click()
  await expect(page.locator('[data-voice-view]')).toBeVisible()
}
/** The conversation the Voice view shows. */
export const shownConversation = (page: Page) => page.locator('[data-voice-view] [data-voice-conversation]').last()
/** The microphone button beside New chat: it does what the new-conversation key does. */
export const newVoiceButton = (page: Page) => page.locator('[data-nav-sidebar] [data-nav-new-voice]')
/** A voice row's microphone control: it does what the continue key does, for that conversation. */
export const continueControl = (page: Page, chatId: string) => navRow(page, chatId).locator('[data-chat-continue]')

/** Something selected outside the nav, for a recording's capture: a map made the
 *  way a user makes one on an empty canvas (the canvas Map menu's New map…, a
 *  name, its first node and a child), with the child selected and focus in the
 *  map. Returns the child's title. */
export async function selectMapNode(f: { app: ElectronApplication; page: Page; workspace: string }, child = 'Beta feedback triage'): Promise<string> {
  await chooseNativeMenu(f as unknown as BoardFixture, 'New map…')
  await f.page.getByRole('button', { name: 'Map', exact: true }).first().click()
  const form = f.page.getByRole('form', { name: 'New map', exact: true })
  await form.getByRole('textbox', { name: 'New map name' }).fill('Launch plan')
  await form.getByRole('button', { name: 'Create map', exact: true }).click()
  const panel = f.page.getByRole('region', { name: 'Map', exact: true })
  await expect(panel).toBeVisible({ timeout: 15_000 })
  await panel.getByRole('button', { name: 'Add the first node' }).click()
  await panel.getByRole('textbox', { name: 'New node title' }).fill('Q4 launch')
  await panel.getByRole('textbox', { name: 'New node title' }).press('Enter')
  const face = (title: string) => panel.locator('[data-node-face]').filter({ has: f.page.locator('[data-node-title]', { hasText: new RegExp(`^${title}$`) }) })
  await expect(face('Q4 launch')).toBeVisible()
  await panel.getByRole('button', { name: 'Add a child to Q4 launch', exact: true }).click()
  await panel.getByRole('textbox', { name: 'New node title' }).fill(child)
  await panel.getByRole('textbox', { name: 'New node title' }).press('Enter')
  await expect(face(child)).toBeVisible()
  await face(child).click()
  await expect(face(child)).toHaveAttribute('aria-selected', 'true')
  return child
}
