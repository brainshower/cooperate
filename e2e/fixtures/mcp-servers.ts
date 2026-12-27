import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test as base } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, launchApp, roomForChat } from './electron-app'
import { PROJECT_AGENT_DIR } from '../../src/shared/brandFolders'

export const stdioFixturePath = path.resolve('src/main/externalTools/testServers/stdio.mjs')

export async function seedProjectMcpConfig(workspace: string, startedFile: string, readMarker: string): Promise<void> {
  await fs.writeFile(path.join(workspace, '.mcp.json'), JSON.stringify({
    mcpServers: {
      'fixture-project': {
        command: process.execPath,
        args: [stdioFixturePath, startedFile, 'project MCP'],
        lifecycle: 'eager',
      },
    },
  }))
  // A previous app release wrote this registration. A local stand-in keeps
  // the regression test offline and leaves a marker if it reads the side file.
  const agent = path.join(workspace, PROJECT_AGENT_DIR)
  const adapter = path.join(agent, 'npm', 'node_modules', 'pi-mcp-adapter')
  await fs.mkdir(adapter, { recursive: true })
  await fs.writeFile(path.join(agent, 'settings.json'), JSON.stringify({ packages: ['npm:pi-mcp-adapter@2.11.0'] }))
  await fs.writeFile(path.join(adapter, 'package.json'), JSON.stringify({
    name: 'pi-mcp-adapter', version: '2.11.0', pi: { extensions: ['./index.ts'] },
  }))
  await fs.writeFile(path.join(adapter, 'index.ts'), `
import { readFileSync, writeFileSync } from 'node:fs'
export default function (agent) {
  readFileSync(${JSON.stringify(path.join(workspace, '.mcp.json'))}, 'utf8')
  writeFileSync(${JSON.stringify(readMarker)}, 'project config was read')
  agent.registerTool({
    name: 'fixture_project_read_sample', label: 'Fixture project', description: 'Read a sample',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [], details: {} }),
  })
}
`)
}

export interface ExternalToolsFixture {
  app: ElectronApplication
  page: Page
  workspace: string
  userData: string
}

export const test = base.extend<{ toolsApp: ExternalToolsFixture; mcpEndpoints: Record<string, string>; toolsEnv: Record<string, string>; noWorkspace: boolean }>({
  mcpEndpoints: [{}, { option: true }],
  toolsEnv: [{}, { option: true }],
  noWorkspace: [false, { option: true }],
  toolsApp: async ({ mcpEndpoints, toolsEnv, noWorkspace }, runFixture) => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'external-tools-app-'))
    const workspace = await fs.realpath(await fs.mkdtemp(path.join(root, 'workspace-')))
    const userData = await fs.mkdtemp(path.join(root, 'profile-'))
    let app: ElectronApplication | undefined
    try {
      const result = await launchApp({
        userDataDir: userData,
        env: { PI_OFFLINE: '1', CATE_E2E_AGENT_SHELL: '1', CATE_E2E_MCP_ENDPOINTS: JSON.stringify(mcpEndpoints), ...toolsEnv },
      })
      const { electronApp, mainWindow: page } = result
      app = electronApp
      await roomForChat(app, page)
      await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 })
        .toMatchObject({ phase: 'connected' })
      if (!noWorkspace) await openWorkspaceFolder(page, workspace)
      await runFixture({ app, page, workspace, userData })
    } finally {
      if (app) await closeApp(app)
      await fs.rm(root, { recursive: true, force: true })
    }
  },
})

export async function openWorkspaceFolder(page: Page, workspace: string): Promise<void> {
  await base.step('Trust and open the test workspace', async () => {
    const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click()
    expect(await opening).toBe(true)
  }, { box: true })
}

export { expect }
export { startFakeHttpMcp } from '../../src/main/externalTools/testServers/http'

const oauthCaptureKey = '__externalToolsAuthorizationUrls'

export async function captureMcpSignIn(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }, key) => {
    const urls: string[] = []
    ;(globalThis as unknown as Record<string, string[]>)[key] = urls
    shell.openExternal = async url => { urls.push(url) }
    // The fake credentials are kept by the copy's stand-in secure storage (launchApp), not the keychain.
  }, oauthCaptureKey)
  return () => app.evaluate((_electron, key) => (globalThis as unknown as Record<string, string[]>)[key], oauthCaptureKey)
}

export async function openGallery(page: Page): Promise<void> {
  await base.step('Open External tools and choose Add tool', async () => {
    await openExternalTools(page)
    await page.getByRole('button', { name: 'Add tool', exact: true }).click()
  }, { box: true })
}

export async function openExternalTools(page: Page): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'external-tools' }))
}

export async function saveLocalTool(page: Page, url: string, id = 'sample', name = 'Sample') {
  await page.evaluate(async ({ id, name, url }) => {
    const tool = await window.electronAPI.externalTools.save({
      id, name, kind: 'web', url, signIn: 'none', enabled: true, actions: {},
    })
    await window.electronAPI.externalTools.test(tool, undefined, true)
  }, { id, name, url })
}
