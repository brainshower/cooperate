// Release services off — no update menu items, no Updates or Privacy settings, no request to the upstream project, Help links to the fork — Phase 20 (REQ-020, REQ-021)
// Test Plan: cooperate-rename §4.3.3, §4.3.4
// One app per test, launched by electron-app.ts. The native menus are read in main
// (`Menu.getApplicationMenu()`); Help's items are clicked there with `shell.openExternal` stubbed,
// so nothing really opens. The launch's requests are recorded by fixtures/network-recorder.cjs,
// which main loads before the app's own code (launchApp `mainPreload`): Chromium's net log (every
// session, webview and Electron `net` request) plus every Node http(s)/fetch request of the main
// process. Not covered: Node processes main starts (the runtime daemon, the agent), which make
// their own requests outside Chromium. A local probe request made through both paths after launch proves the
// recording works before its absence of upstream requests is believed. Requests made later than the
// launch (e.g. by a timer that fires after minutes) are outside this case.
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import http from 'node:http'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { BRAND } from '../src/shared/brand'
import mainText from '../src/shared/i18n/locales/en/main.json'
import settingsText from '../src/shared/i18n/locales/en/settings.json'
import { makeTestTemp } from '../src/test/testTempFolder'

/** The upstream project's hosts (REQ-020.4, INV-07). */
const UPSTREAM = /(^|[/.@"])cero-ai\.com|github\.com\/0-AI-UG\b|raw\.githubusercontent\.com\/0-AI-UG\b/i
/** The fork's repository, where Help's links must go (REQ-021.1). */
const FORK = /^https:\/\/github\.com\/planoramadesign\/cooperate(\/|$)/
const fill = (text: string) => text.replace(/\{\{appName\}\}/g, BRAND.name)

let app: ElectronApplication
let page: Page
let folder = ''
let networkLog = ''

test.beforeEach(async () => {
  folder = makeTestTemp('release-services-')
  networkLog = path.join(folder, 'requests.jsonl')
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: path.join(folder, 'profile'),
    mainPreload: [path.join(__dirname, 'fixtures', 'network-recorder.cjs')],
    env: { E2E_NETWORK_LOG: networkLog },
  }))
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  removeTempFolders(folder)
})

interface MenuRow { label: string; submenu?: MenuRow[] }

/** The application menu as main holds it: each item's label and submenu. */
function applicationMenu(): Promise<MenuRow[]> {
  return app.evaluate(({ Menu }) => {
    const rows = (menu: Electron.Menu): MenuRow[] => menu.items.map(item => ({ label: item.label, ...(item.submenu ? { submenu: rows(item.submenu) } : {}) }))
    return rows(Menu.getApplicationMenu()!)
  })
}

/** A recording file's text, or '' while it has not been written yet. */
const readIfThere = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')

/** Every label in a menu tree. */
const labels = (rows: MenuRow[]): string[] => rows.flatMap(row => [row.label, ...labels(row.submenu ?? [])])

test('T-E-20.1.06 no update menu items or Updates and Privacy settings, no request to the upstream project at launch, and Help opens the fork\'s pages', async () => {
  test.setTimeout(120_000)

  await test.step('the app and Help menus have no Check for Updates…', async () => {
    const menu = await applicationMenu()
    const appMenu = menu[0]
    const help = menu.find(row => row.label === mainText.menu.help.title)
    // Positive controls: both menus are there and have their other items.
    expect(labels(appMenu.submenu ?? [])).toContain(mainText.menu.app.preferences)
    expect(labels(help?.submenu ?? [])).toEqual(expect.arrayContaining([fill(mainText.menu.documentation), mainText.menu.help.reportIssue]))
    expect(labels(menu)).not.toContain(mainText.menu.app.checkForUpdates)
    expect(labels(menu)).not.toContain(mainText.menu.help.checkForUpdates)
  })

  await test.step('Help → Documentation and Report Issue open the fork\'s pages', async () => {
    const opened = await app.evaluate(async ({ Menu, shell }, wanted) => {
      const urls: string[] = []
      shell.openExternal = async (url: string) => { urls.push(url) }
      const help = Menu.getApplicationMenu()!.items.find(item => item.label === wanted.help)!.submenu!
      for (const label of [wanted.documentation, wanted.reportIssue]) {
        const item = help.items.find(candidate => candidate.label === label)!
        item.click()
      }
      return urls
    }, { help: mainText.menu.help.title, documentation: fill(mainText.menu.documentation), reportIssue: mainText.menu.help.reportIssue })
    expect(opened).toHaveLength(2)
    expect(opened[0]).toMatch(FORK)
    expect(opened[1]).toMatch(FORK)
    expect(opened[1]).toMatch(/\/issues$/)
  })

  await test.step('Settings → General has no Updates or Privacy rows', async () => {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'general' }))
    const dialog = page.locator('[data-settings-dialog]')
    // Positive control: General is on screen, with its quitting row.
    await expect(dialog.getByText(settingsText.general.warnBeforeQuit.label, { exact: true }).first()).toBeVisible()
    await expect(dialog.getByText(settingsText.general.groups.quittingOnly, { exact: true })).toBeVisible()
    await expect(dialog.locator('[data-anchor="updates"]')).toHaveCount(0)
    await expect(dialog.getByText(settingsText.general.updates.beta.label, { exact: true })).toHaveCount(0)
    await expect(dialog.getByText(settingsText.general.privacy.label, { exact: true })).toHaveCount(0)
    await expect(dialog.getByText(settingsText.general.groups.quitting, { exact: true })).toHaveCount(0)
  })

  await test.step('no request reached the upstream project during launch', async () => {
    // Positive control: a local request made now, once through Chromium (`net`) and once
    // through Node's fetch, is in the recording, so the launch before it was recorded too.
    const probe = http.createServer((_req, res) => res.end('ok'))
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(probe.address() as { port: number }).port}`
    try {
      await app.evaluate(async ({ net }, url) => {
        await (await net.fetch(`${url}/chromium-probe`)).text()
        await (await fetch(`${url}/node-probe`)).text()
      }, base)
    } finally { probe.close() }
    const netlog = () => readIfThere(`${networkLog}.netlog.json`)
    const nodeRequests = () => readIfThere(networkLog)
    await expect.poll(netlog, { timeout: 30_000, message: 'Chromium net log records the probe' }).toContain(`${base}/chromium-probe`)
    await expect.poll(nodeRequests, { timeout: 10_000, message: 'Node request log records the probe' }).toContain(`${base}/node-probe`)

    const upstream = [...netlog().split('\n'), ...nodeRequests().split('\n')].filter(line => UPSTREAM.test(line))
    expect(upstream, 'recorded requests naming an upstream host').toEqual([])
  })
})
