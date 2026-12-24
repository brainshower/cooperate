// Test Plans: cooperate-rename §4.1.8, journal-improvements §3.1
import { inlineBrand } from './inlineBrand'
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi, test } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { BRAND } from '../../shared/brand'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { swappedAppRoot, swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'

const app = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getAppPath: () => app.root || process.cwd() },
}))
vi.mock('./codingDir', () => ({
  hostCodingDir: () => '/host/.cooperate/agent',
  hostJoin: (_runtimeId: string, ...segments: string[]) => segments.join('/'),
}))
vi.mock('../../main/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn() },
}))

import { createBundledExtensionInstaller } from './extensionInstall'

function runtime(writeFile = vi.fn(async () => undefined)) {
  return {
    id: 'local',
    file: {
      stat: vi.fn(async () => { throw new Error('missing') }),
      readFile: vi.fn(),
      mkdir: vi.fn(async () => undefined),
      writeFile,
    },
  } as any
}

describe(createBundledExtensionInstaller, () => {
  beforeEach(() => vi.clearAllMocks())

  it('shares concurrent work and skips a completed install', async () => {
    const host = runtime()
    const install = createBundledExtensionInstaller('plan-mode', '[test]')

    await Promise.all([install(host, '/repo'), install(host, '/repo')])
    await install(host, '/repo')

    expect(host.file.writeFile).toHaveBeenCalledTimes(3)
    expect(host.file.writeFile.mock.calls.map((call: unknown[]) => call[0])).toStrictEqual([
      '/host/.cooperate/agent/extensions/cooperate-plan-mode/index.ts',
      '/host/.cooperate/agent/extensions/cooperate-plan-mode/package.json',
      '/host/.cooperate/agent/extensions/cooperate-plan-mode/activity.ts',
    ])
  })

  it('does not poison the install-once cache after a transient write failure', async () => {
    const writeFile = vi.fn()
      .mockRejectedValueOnce(new Error('remote disconnected'))
      .mockResolvedValue(undefined)
    const host = runtime(writeFile)
    const install = createBundledExtensionInstaller('plan-mode', '[test]')

    await install(host, '/repo')
    await install(host, '/repo')

    expect(writeFile).toHaveBeenCalledTimes(4)
  })

  it('fails closed when worker permission enforcement cannot be installed, and permits a later retry', async () => {
    const writeFile = vi.fn().mockRejectedValueOnce(new Error('permission denied')).mockResolvedValue(undefined)
    const host = runtime(writeFile)
    const install = createBundledExtensionInstaller('team', '[required-worker-tools]', true)
    await expect(install(host, '/repo')).rejects.toThrow('permission denied')
    await expect(install(host, '/repo')).resolves.toBeUndefined()
    expect(writeFile).toHaveBeenCalledTimes(4)
  })

  it('copies the real bundled orchestrator source and manifest into the host runtime', async () => {
    const host = runtime()
    const install = createBundledExtensionInstaller('orchestrator', '[test-orchestrator]')

    await install(host, '/repo')

    expect(host.file.writeFile).toHaveBeenCalledTimes(2)
    const writes = new Map(
      host.file.writeFile.mock.calls.map((call: unknown[]) => [call[0], call[1]]),
    )
    expect(writes.get('/host/.cooperate/agent/extensions/cooperate-orchestrator/index.ts'))
      .toContain('same recursive workflow')
    expect(JSON.parse(String(
      writes.get('/host/.cooperate/agent/extensions/cooperate-orchestrator/package.json'),
    ))).toMatchObject({ name: 'cooperate-orchestrator' })
  })

  it('T-U-20.1.18 installs a bundled add-on under the configured add-on prefix, with a matching package name', async () => {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    app.root = swappedAppRoot()
    try {
      const { createBundledExtensionInstaller: create } = await import('./extensionInstall')
      const host = runtime()
      await create('orchestrator', '[test-swap]')(host, '/repo')
      const writes = new Map<string, string>(host.file.writeFile.mock.calls.map((call: unknown[]) => [String(call[0]), String(call[1])] as [string, string]))
      const folder = `/host/.cooperate/agent/extensions/${SWAPPED_PINNED.addonPrefix}orchestrator`
      expect([...writes.keys()]).toStrictEqual([`${folder}/index.ts`, `${folder}/package.json`])
      expect(JSON.parse(writes.get(`${folder}/package.json`) ?? '{}').name).toBe(`${SWAPPED_PINNED.addonPrefix}orchestrator`)
      expect(writes.get(`${folder}/package.json`)).not.toContain('cooperate-orchestrator')
      // Not found under the configured name: nothing is installed under another one.
      const missing = runtime()
      await create('no-such-addon', '[test-swap]')(missing, '/repo')
      expect(missing.file.writeFile).not.toHaveBeenCalled()
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
      rmSync(app.root, { recursive: true, force: true })
      app.root = ''
    }
  })

  it('ships the extension source directory in packaged builds', () => {
    const builderConfig = createRequire(import.meta.url)('../../../electron-builder.cjs')
    expect(builderConfig.extraResources).toContainEqual(
      { from: 'src/agent/extensions', to: 'bundled-addons', filter: ['**/*', '!**/*.test.ts'] },
    )
    expect(JSON.stringify(builderConfig)).not.toContain('cate-subagent-runtime')
  })
})

test('REQ-008 installed Kanban bundle embeds manifest data without app-relative imports', async () => {
  const { installKanbanExtension } = await import('./installKanban')
  const host = runtime()
  await installKanbanExtension(host, '/fresh-manifest-workspace')
  const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith('/cooperate-kanban/index.ts'))?.[1])
  expect(source).toContain('const TOOL_MANIFEST = ')
  expect(source).toContain('"hostNamespace":"cate.board"')
  expect(source).not.toContain("from '../../../shared/toolManifest'")
})

test('installs all map lifecycle tools with an embedded host manifest', async () => {
  const { installMapExtension } = await import('./installMap')
  const host = runtime()
  await installMapExtension(host, '/map-lifecycle-workspace')
  const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith('/cooperate-map/index.ts'))?.[1])
  for (const name of ['map_create', 'map_list', 'map_join', 'map_relocate']) expect(source).toContain(name)
  expect(source).toContain('"hostNamespace":"cate.map"')
  expect(source).not.toContain("from '../../../shared/toolManifest'")
})

test('T-U-030 installs the cooperate-artifact tool pack as one self-contained file', async () => {
  const { installArtifactExtension } = await import('./installArtifact')
  const host = runtime()
  await installArtifactExtension(host, '/artifact-tools-workspace')
  const written = host.file.writeFile.mock.calls.map((call: unknown[]) => String(call[0]))
  for (const file of ['index.ts', 'package.json']) expect(written.some((name: string) => name.endsWith(`/cooperate-artifact/${file}`)), file).toBe(true)
  const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith('/cooperate-artifact/index.ts'))?.[1])
  for (const name of ['artifact_create', 'artifact_screenshot', 'cate.artifact.']) expect(source).toContain(name)
  expect(source).not.toMatch(/from ['"](?:\.\.\/)+shared\//)
})

test('T-U-12.1.W1.05 installs the cooperate-workspace extension with its activity templates', async () => {
  const { installWorkspaceExtension } = await import('./installWorkspace')
  const host = runtime()
  await installWorkspaceExtension(host, '/workspace-tools-workspace')
  const written = host.file.writeFile.mock.calls.map((call: unknown[]) => String(call[0]))
  for (const file of ['index.ts', 'package.json', 'activity.ts']) expect(written.some((name: string) => name.endsWith(`/cooperate-workspace/${file}`)), file).toBe(true)
  const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith('/cooperate-workspace/index.ts'))?.[1])
  for (const name of ['workspace_search', 'workspace_read', 'workspace_outline', '## Workspace files']) expect(source).toContain(name)
})

test('installs the browser tool with the app’s minimum size and no app-source import', async () => {
  const { installBrowserExtension } = await import('./installBrowser')
  const host = runtime()
  await installBrowserExtension(host, '/browser-workspace')
  const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith('/cooperate-browser/index.ts'))?.[1])
  expect(source).not.toContain('shared/panels')
  expect(source).toContain(`const minimumBrowserSize = ${JSON.stringify(PANEL_DEFINITIONS.browser.minimumSize)}`)
})

test('T-U-24.3.12 every installed pack that shares the failure helper carries it inline and still parses', async () => {
  const { transform } = await import('esbuild')
  const installers: Array<[string, string, string]> = [
    ['agent-wait', './installAgentWait', 'installAgentWaitExtension'], ['artifact', './installArtifact', 'installArtifactExtension'],
    ['ask-user', './installAskUser', 'installAskUserExtension'], ['browser', './installBrowser', 'installBrowserExtension'],
    ['data', './installData', 'installDataExtension'], ['extensions', './installExtensions', 'installExtensionsExtension'],
    ['kanban', './installKanban', 'installKanbanExtension'], ['lock', './installLock', 'installLockExtension'],
    ['map', './installMap', 'installMapExtension'], ['media', './installMedia', 'installMediaExtension'],
    ['pptx', './installPptx', 'installPptxExtension'], ['team', './installTeam', 'installTeamExtension'],
    ['terminal', './installTerminal', 'installTerminalExtension'], ['workspace', './installWorkspace', 'installWorkspaceExtension'],
  ]
  for (const [slug, modulePath, exported] of installers) {
    expect(readFileSync(`src/agent/extensions/cooperate-${slug}/index.ts`, 'utf8'), slug).toContain('shared/toolFailure')
    vi.resetModules() // each installer copies once per process: a fresh one copies again
    const install = (await import(/* @vite-ignore */ modulePath))[exported] as (host: unknown, cwd: string) => Promise<void>
    const host = runtime()
    await install(host, `/installed-${slug}-workspace`)
    const source = String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith(`/cooperate-${slug}/index.ts`))?.[1])
    expect([...source.matchAll(/from ['"](\.[^'"]+)['"]/g)].map(match => match[1]).filter(name => name.startsWith('../')), slug).toStrictEqual([])
    expect(source, slug).toContain('function toolFailureProblems')
    // A name the helper declares beside one of the pack's own would fail to load.
    await expect(transform(source, { loader: 'ts', format: 'esm' }), slug).resolves.toBeTruthy()
  }
})

describe('brand in installed extensions', () => {
  const extensionsDir = 'src/agent/extensions'
  const slugs = readdirSync(extensionsDir).filter((slug) => existsSync(`${extensionsDir}/${slug}/index.ts`))

  it('inlines the brand registry so no installed file imports app source or keeps a token', async () => {
    expect(slugs.length).toBeGreaterThan(10)
    for (const slug of slugs) {
      for (const file of ['index.ts', 'package.json', 'activity.ts']) {
        if (!existsSync(`${extensionsDir}/${slug}/${file}`)) continue
        const installed = inlineBrand(readFileSync(`${extensionsDir}/${slug}/${file}`, 'utf8'))
        expect(installed, `${slug}/${file}`).not.toContain('shared/brand')
        expect(installed, `${slug}/${file}`).not.toContain('shared/processEnvNames')
        expect(installed, `${slug}/${file}`).not.toMatch(/process\.env\.CATE_/)
        expect(installed, `${slug}/${file}`).not.toContain('{{brand.')
      }
    }
  })

  it('installs the terminal extension with the product name in its prompt and manifest', async () => {
    const { installTerminalExtension } = await import('./installTerminal')
    const host = runtime()
    await installTerminalExtension(host, '/brand-workspace')
    const written = (file: string) => String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith(`/cooperate-terminal/${file}`))?.[1])
    expect(written('index.ts')).toContain(`const BRAND = {"name":"${BRAND.name}"`)
    expect(written('index.ts')).not.toContain("from '../../../shared/brand'")
    expect(written('index.ts')).toContain('function cliText(')
    expect(written('index.ts')).not.toContain("from '../../../shared/i18n/cliText'")
    expect(JSON.parse(inlineBrand(readFileSync(`${extensionsDir}/cooperate-voice/package.json`, 'utf8'))).description)
      .toBe(`${BRAND.name} voice agent: reply instructions and the repeated-write skip`)
  })
})
