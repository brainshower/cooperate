import { expect } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { panelTitle } from './window-tabs'
import { chooseNativeMenu } from './board-test'
import type { Actor } from '../../src/shared/types'
import type { MapRecord, MapNodeRecord } from '../../src/shared/maps'
import { bringNodeIntoView, closeApp, launchApp } from './electron-app'
import { readyActorTerminal, runCate } from './workspace-cli-terminal'
import { makeTestTemp } from '../../src/test/testTempFolder'
export interface MapFixture {
  app: ElectronApplication
  page: Page
  workspace: string
  userData: string
  terminal: string
  actor: Actor
  terminalActor(name?: string): Promise<{ terminal: string; actor: Actor }>
  create(name?: string, extra?: string[]): Promise<MapRecord>
  add(map: string, title: string, extra?: string[]): Promise<MapNodeRecord>
  mapPanel(): Locator
  showPanel(): Promise<{ nodeId: string; panelId: string }>
  close(): Promise<void>
}
export async function launchMapFixture(): Promise<MapFixture> {
  const userData = makeTestTemp('map-userdata-')
  const workspace = realpathSync(
    makeTestTemp('map-workspace-'),
  )
  const removeFolders = () =>
    Promise.all(
      [userData, workspace].map((folder) =>
        rm(folder, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        }),
      ),
    ).then(() => undefined)
  // Available before launchApp resolves, including an initialization failure.
  let close = removeFolders
  try {
    const bin = path.join(workspace, '.e2e-bin')
    mkdirSync(bin)
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
    chmodSync(path.join(bin, 'claude'), 0o755)
    const { electronApp: app, mainWindow: page } = await launchApp({
      userDataDir: userData,
      env: {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        ZDOTDIR: '/tmp/emptyzdot',
        CATE_E2E_AGENT_SHELL: '1',
        PI_OFFLINE: '1',
      },
    })
    close = async () => {
      const child = app.process()
      await closeApp(app)
      // closeApp may force-kill a wedged Electron child. Wait for its actual exit
      // before removing the directories Chromium was still writing into.
      await expect
        .poll(() => child.exitCode !== null || child.signalCode !== null, {
          timeout: 5_000,
        })
        .toBe(true)
      await removeFolders()
    }
    const native = await app.browserWindow(page)
    await native.evaluate((win) => win.setBounds({ width: 1600, height: 1000 }))
    await expect
      .poll(
        () => page.evaluate(() => window.electronAPI.runtimeLocalStatus()),
        { timeout: 60_000 },
      )
      .toMatchObject({ phase: 'connected' })
    const opened = page.evaluate(
      (root) => window.__cateE2E!.setWorkspaceRoot(root),
      workspace,
    )
    await page
      .getByRole('button', { name: 'Trust and open' })
      .click({ timeout: 10_000 })
      .catch(() => undefined)
    expect(await opened).toBe(true)
    let terminalCount = 0
    async function terminalActor(name?: string) {
      const terminal = await readyActorTerminal(page, {
        x: 80,
        y: 80 + terminalCount++ * 300,
      })
      if (name) await runCate(page, terminal, 'agent', 'name', name)
      const actor = JSON.parse(
        await runCate(page, terminal, 'agent', 'whoami', '--json'),
      ) as Actor
      return { terminal, actor }
    }
    const { terminal, actor } = await terminalActor('Map Owner')
    const mapPanel = () =>
      page.getByRole('region', { name: 'Map', exact: true })
    async function showPanel() {
      await expect(mapPanel()).toBeVisible({ timeout: 15_000 })
      const nodeId = await mapPanel().evaluate((element) =>
        element.closest('[data-node-id]')?.getAttribute('data-node-id'),
      )
      expect(nodeId, 'Map panel is on the canvas').toBeTruthy()
      const panelId = await page.evaluate(
        (id) =>
          window.__cateE2E!.nodes().find((node) => node.id === id)?.panelId,
        nodeId!,
      )
      expect(panelId).toBeTruthy()
      await bringNodeIntoView(page, nodeId!, { x: 360, y: 150 })
      // Agent-created panels intentionally do not steal focus. A human focuses
      // the canvas node before interacting with its content.
      const overlay = page.locator(
        `[data-node-id="${nodeId}"] [data-unfocused-overlay]`,
      )
      if (
        (await overlay.count()) &&
        (await overlay.evaluate(
          (element) => getComputedStyle(element).pointerEvents !== 'none',
        ))
      )
        await overlay.click({ position: { x: 20, y: 20 } })
      return { nodeId: nodeId!, panelId: panelId! }
    }
    return {
      app,
      page,
      workspace,
      userData,
      terminal,
      actor,
      terminalActor,
      mapPanel,
      showPanel,
      close,
      async create(name = 'Plan', extra = []) {
        return (
          JSON.parse(
            await runCate(
              page,
              terminal,
              'map',
              'create',
              name,
              ...extra,
              '--json',
            ),
          ) as { map: MapRecord }
        ).map
      },
      async add(map, title, extra = []) {
        return (
          JSON.parse(
            await runCate(
              page,
              terminal,
              'map',
              'add',
              '--map',
              map,
              '--parent',
              'root',
              '--title',
              title,
              ...extra,
              '--json',
            ),
          ) as { node: MapNodeRecord }
        ).node
      },
    }
  } catch (error) {
    // Cleanup must not replace the original initialization error.
    await close().catch(() => undefined)
    throw error
  }
}

/** A ragged five-tier map, shared with the real-Pi disk fixture. */
export async function tree(f: MapFixture, wide = false) {
  const { seedMap } = await import('./map')
  const nodes = [
    { id: 'nod_000001', title: 'Alpha' },
    { id: 'nod_000002', title: 'Beta', parent: 'nod_000001' },
    { id: 'nod_000003', title: 'Gamma', parent: 'nod_000002' },
    { id: 'nod_000004', title: 'Delta', parent: 'nod_000003' },
    { id: 'nod_000005', title: 'Epsilon', parent: 'nod_000004' },
    { id: 'nod_000006', title: 'Other' },
    { id: 'nod_000007', title: 'Lateral', parent: 'nod_000006' },
    { id: 'nod_000008', title: 'Target', parent: 'nod_000007' },
    { id: 'nod_000009', title: 'Loose' },
    ...(wide
      ? Array.from({ length: 32 }, (_, i) => ({
          id: `nod_${(100 + i).toString().padStart(6, '0')}`,
          title: `Row ${i}`,
          parent: 'nod_000001',
          order: `b${String(i).padStart(2, '0')}`,
        }))
      : []),
    ...(wide
      ? Array.from({ length: 5 }, (_, i) => ({
          id: `nod_${(200 + i).toString().padStart(6, '0')}`,
          title: `Section ${i}`,
        }))
      : []),
  ]
  const seeded = await seedMap(f.workspace, { owner: f.actor.id, nodes })
  await runCate(f.page, f.terminal, 'map', 'open', '--path', seeded.folder)
  await f.showPanel()
  return seeded
}
export function face(f: MapFixture, title: string) {
  return f
    .mapPanel()
    .locator('[data-node-face]')
    .filter({
      has: f.page.locator('[data-node-title]', {
        hasText: new RegExp(`^${title}$`),
      }),
    })
}
export async function level(f: MapFixture, value: number) {
  const title = panelTitle(f.mapPanel())
  await title.locator('[aria-label="Levels"]').getByRole('button', { name: String(value), exact: true }).click()
}

export function mapPath(f: MapFixture) {
  return panelTitle(f.mapPanel()).locator('nav[aria-label="Map path"]')
}

export async function chooseMapControl(f: MapFixture, label: string) {
  await chooseNativeMenu(f, label)
  await panelTitle(f.mapPanel()).getByRole('button', { name: 'More controls', exact: true }).click()
}

export async function view(f: MapFixture) {
  const title = panelTitle(f.mapPanel())
  return {
    path: await mapPath(f).textContent(),
    levels: await title.locator('[aria-label="Levels"] [aria-pressed="true"]').textContent(),
    nodes: await f.mapPanel().locator('[data-node-face]').evaluateAll(faces => faces.map(el => ({
      id: el.getAttribute('data-node-id'),
      chrome: el.getAttribute('data-chrome'),
      selected: el.getAttribute('aria-selected'),
      expanded: el
        .querySelector('[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    }))),
  }
}
export async function reopen(f: MapFixture, folder: string) {
  const { nodeId } = await f.showPanel()
  await f.page
    .locator(`[data-node-id="${nodeId}"]`)
    .getByTestId('window-close')
    .click({ position: { x: 2, y: 16 } })
  await expect(f.mapPanel()).toHaveCount(0)
  await runCate(f.page, f.terminal, 'map', 'open', '--path', folder)
  await f.showPanel()
}
