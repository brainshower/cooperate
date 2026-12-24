// Video Support e2e fixture: one app with its own profile and a workspace
// folder holding the committed media fixtures (fixtures/media/, made by
// make-media-fixtures.sh). Helpers open a media file as a document panel and
// read the panel's player element, which has no visible numeric form.

import { panelTitle } from './window-tabs'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import fs from 'node:fs/promises'
import path from 'node:path'
import { bringNodeIntoView, closeApp, launchApp } from './electron-app'
import { makeTestTemp, testTempFolder } from '../../src/test/testTempFolder'

export const MEDIA_FIXTURES = path.resolve(__dirname, 'media')

export interface MediaApp {
  electronApp: ElectronApplication
  page: Page
  workspace: string
  userData: string
}

const running: ElectronApplication[] = []
const folders: string[] = []

/** Close every app and remove every folder made by launchMediaApp; call from afterEach. */
export async function cleanupMediaApps(): Promise<void> {
  for (const app of running.splice(0)) await closeApp(app)
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
}

/** A fixture to copy: its name under fixtures/media, or `[fixture, path under rec/]`. */
export type MediaFixture = string | readonly [from: string, to: string]

/** Launch an app whose workspace folder holds the named fixtures under `rec/`. */
export async function launchMediaApp(files: MediaFixture[]): Promise<MediaApp> {
  return test.step('launch the app on a workspace with media files', async () => {
    const workspace = await fs.realpath(makeTestTemp('media-'))
    const userData = await fs.mkdtemp(path.join(testTempFolder(), 'media-profile-'))
    folders.push(workspace, userData)
    await fs.mkdir(path.join(workspace, 'rec'))
    for (const file of files) {
      const [from, to] = typeof file === 'string' ? [file, file] : file
      await fs.mkdir(path.dirname(path.join(workspace, 'rec', to)), { recursive: true })
      await fs.copyFile(path.join(MEDIA_FIXTURES, from), path.join(workspace, 'rec', to))
    }
    return startOn(workspace, userData)
  }, { box: true })
}

async function startOn(workspace: string, userData: string): Promise<MediaApp> {
  const { electronApp, mainWindow: page } = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1', CATE_E2E_AUTH_FILE: '' } })
  running.push(electronApp)
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
  const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opening).toBe(true)
  return { electronApp, page, workspace, userData }
}

/** Quit the app and start it again on the same profile and workspace. */
export async function restartMediaApp(app: MediaApp): Promise<MediaApp> {
  return test.step('restart the app', async () => {
    const index = running.indexOf(app.electronApp)
    if (index >= 0) running.splice(index, 1)
    await closeApp(app.electronApp)
    return startOn(app.workspace, app.userData)
  }, { box: true })
}

/** Open `rec/<file>` as a document panel at a canvas point (no placement picker). */
export async function openMedia(app: MediaApp, file: string, point = { x: 200, y: 160 }): Promise<string> {
  return test.step(`open ${file}`, async () => {
    const panelId = await app.page.evaluate(([filePath, at]) => window.__cateE2E!.openFile(filePath, at), [path.join(app.workspace, 'rec', file), point] as const)
    // The panel, not its player: a file that can't play replaces the player at once.
    await expect(app.page.locator(`[data-panel-host="${panelId}"]`)).toBeVisible()
    return panelId
  }, { box: true })
}

export function panelHost(page: Page, panelId: string): Locator {
  return page.locator(`[data-panel-host="${panelId}"]`)
}

export function player(page: Page, panelId: string): Locator {
  return panelHost(page, panelId).locator('video, audio')
}

export interface PlayerReading {
  time: number
  duration: number
  paused: boolean
  readyState: number
  rate: number
}

/** The player's clock, read from the element (it has no visible numeric form). */
export async function readPlayer(page: Page, panelId: string): Promise<PlayerReading> {
  return player(page, panelId).evaluate((el: HTMLMediaElement) => ({
    time: el.currentTime, duration: el.duration, paused: el.paused, readyState: el.readyState, rate: el.playbackRate,
  }))
}

/** The RGB of the video's centre pixel, drawn from the element itself. */
export async function centrePixel(page: Page, panelId: string): Promise<[number, number, number]> {
  return player(page, panelId).evaluate((el: HTMLVideoElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = el.videoWidth
    canvas.height = el.videoHeight
    const context = canvas.getContext('2d')!
    context.drawImage(el, 0, 0)
    const [r, g, b] = context.getImageData(Math.floor(el.videoWidth / 2), Math.floor(el.videoHeight / 2), 1, 1).data
    return [r, g, b] as [number, number, number]
  })
}

/** The panel's caption strip. */
export function captionStrip(page: Page, panelId: string): Locator {
  return panelHost(page, panelId).locator('[data-caption-strip]')
}

/** Seek the player directly (the control bar has no numeric form). */
export async function seekPlayer(page: Page, panelId: string, seconds: number): Promise<void> {
  // Resolves once the seek has finished and the new frame is decoded, as a person sees it before acting on it.
  await player(page, panelId).evaluate((el: HTMLMediaElement, at) => new Promise<void>(resolve => {
    el.addEventListener('seeked', () => resolve(), { once: true })
    el.currentTime = at
  }), seconds)
  await expect.poll(() => player(page, panelId).evaluate((el: HTMLMediaElement) => !el.seeking && el.readyState >= 2)).toBe(true)
}

/** Open the captions menu from the title strip's caret; the menu renders in document.body. */
export async function openCaptionsMenu(page: Page, panelId: string): Promise<Locator> {
  await page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
  await panelTitle(panelHost(page, panelId)).locator('[data-media-captions-menu]').click()
  const menu = page.getByRole('menu', { name: 'Captions menu' })
  await expect(menu).toBeVisible()
  return menu
}

/** Make the native transcript picker return `filePath` without showing a dialog. */
export async function stubTranscriptPicker(app: MediaApp, filePath: string): Promise<void> {
  await app.electronApp.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog
  }, filePath)
}

/** Size the panel's canvas node and pan it into view, so all of it (picture and strip) is on screen. */
export async function showWholePanel(page: Page, panelId: string, size = { width: 520, height: 420 }): Promise<void> {
  const node = await page.evaluate(([id, wanted]) => {
    const found = window.__cateE2E!.nodeForPanel(id)
    if (found) window.__cateE2E!.resizeNode(found, wanted)
    return found
  }, [panelId, size] as const)
  if (!node) throw new Error(`showWholePanel: panel ${panelId} is not on the canvas`)
  await bringNodeIntoView(page, node, { x: 420, y: 120 })
  await page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
}
