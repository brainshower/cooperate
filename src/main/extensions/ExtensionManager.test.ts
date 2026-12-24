// =============================================================================
// ExtensionManager — the per-runtime provisioning layer. Covers the unified
// install path's bookkeeping: an extension is provisioned onto a host THROUGH the
// runtime, the result is cached + de-duped per (runtime, extension), and a bytes
// change (reinstall) bumps a generation so the NEXT use force re-extracts on the
// host (a same-version repair must actually repair the host copy). Also: enabled
// extensions are eagerly provisioned onto a host as it connects.
//
// All host I/O is mocked at the install.ts seam (provisionCatalogToRuntime), so
// this is a pure unit test of the manager's caching/generation/eager logic.
// =============================================================================

import { describe, it, expect, beforeEach, vi } from 'vitest'

const enabled = vi.hoisted(() => ({ ids: ['cate.test'] }))
const sideload = vi.hoisted(() => ({ folders: [] as string[], manifests: new Map<string, unknown>() }))
const setSetting = vi.hoisted(() => vi.fn())
// Catalog-advertised (latest) version + the versions staged on disk, made
// configurable so a test can model "catalog bumped past what's installed".
const catalogState = vi.hoisted(() => ({ version: '1.0.0' }))
const stagedState = vi.hoisted(() => ({ versions: ['1.0.0'] }))
// A gate the catalog read awaits, so a test can hold a scan mid-flight and probe
// what a concurrent refresh() observes before the scan finishes.
const catalogGate = vi.hoisted(() => ({ wait: async (): Promise<void> => {} }))
// The connected back end's hello: a joined server app may offer `serve.extensions` (REQ-030).
const hello = vi.hoisted(() => ({ features: undefined as string[] | undefined }))
let connectCb: ((id: string, runtime: unknown) => void) | null = null
let disconnectCb: ((id: string) => void) | null = null
const disposeForRuntime = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/u', getAppPath: () => '/tmp/a' } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../settingsFile', () => ({
  getSetting: (k: string) =>
    k === 'enabledExtensions' ? enabled.ids : k === 'extensionSideloadPaths' ? sideload.folders : [],
  setSetting,
}))
vi.mock('./manifest', () => ({ loadManifestFromDir: vi.fn(async (dir: string) => sideload.manifests.get(dir) ?? null) }))
vi.mock('./catalog', () => ({
  getCachedCatalog: async () => {
    await catalogGate.wait()
    return [
      { manifest: { id: 'cate.test', name: 'Test', version: catalogState.version, panels: [{ id: 'm', label: 'M' }] }, artifactUrl: 'file:///x.tgz' },
    ]
  },
  fetchCatalog: vi.fn(),
  writeCatalogCache: vi.fn(),
}))
vi.mock('./download', () => ({
  stageArtifact: vi.fn(async () => ({ id: 'cate.test', version: catalogState.version, tgzPath: '/tmp/x.tgz' })),
  stagedVersions: vi.fn(async () => stagedState.versions),
  isStaged: vi.fn((_id: string, version: string) => stagedState.versions.includes(version)),
  removeStaged: vi.fn(),
  removeStagedVersionsExcept: vi.fn(),
}))

const provisionCatalog = vi.hoisted(() => vi.fn())
const provisionStaged = vi.hoisted(() => vi.fn())
vi.mock('./install', () => ({
  provisionCatalogToRuntime: provisionCatalog,
  provisionStagedToRuntime: provisionStaged,
  provisionSideloadToRuntime: vi.fn(async () => '/host/sideload'),
}))

const fakeRuntime = { id: 'srv_1' }
vi.mock('../runtime/runtimeManager', () => ({
  runtimes: {
    onConnected: (cb: (id: string, runtime: unknown) => void) => { connectCb = cb; return () => {} },
    onDisconnected: (cb: (id: string) => void) => { disconnectCb = cb; return () => {} },
    registeredIds: () => ['srv_1'],
    resolve: () => fakeRuntime,
    backEndHello: () => (hello.features ? { features: hello.features } : null),
  },
}))
// The disconnect handler lazy-imports ExtensionServerManager; stub it so we can
// assert disposeForRuntime is invoked for the dropped runtime.
vi.mock('./ExtensionServerManager', () => ({
  extensionServerManager: { disposeForRuntime },
}))

import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { ExtensionManager } from './ExtensionManager'
import { installJoinedRuntimeCheck } from '../serve/joinedRuntimes'
import { createAgentExtensions } from './agentExtensions'
import { resetInstalledExtensions } from './installedExtensions'
import { writeExtensionFolder } from './__fixtures__/extensionFolder'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

// Fresh instance per test so the per-runtime provision cache + generation state
// can't leak across cases (the app uses a singleton, but isolation matters here).
let extensionManager: ExtensionManager

beforeEach(() => {
  enabled.ids = ['cate.test']
  hello.features = undefined
  sideload.folders = []
  sideload.manifests.clear()
  setSetting.mockClear()
  catalogState.version = '1.0.0'
  stagedState.versions = ['1.0.0']
  catalogGate.wait = async () => {}
  connectCb = null
  disconnectCb = null
  disposeForRuntime.mockClear()
  provisionCatalog.mockReset()
  provisionStaged.mockReset()
  // Each provision returns the host dir for its (id, version).
  provisionCatalog.mockImplementation(async () => '/host/cate.test/1.0.0')
  provisionStaged.mockImplementation(async () => '/host/cate.test/1.0.0')
  // A fresh installed list per test: what one test installs or adopts must not reach the next.
  resetInstalledExtensions(createAgentExtensions({ dir: makeTestTemp('ext-manager-') }))
  extensionManager = new ExtensionManager()
})

describe('ExtensionManager provisioning', () => {
  it('caches a provision per (runtime, extension): a second call does not re-provision', async () => {
    await extensionManager.refresh(true)
    const a = await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    const b = await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(a).toBe('/host/cate.test/1.0.0')
    expect(b).toBe('/host/cate.test/1.0.0')
    expect(provisionCatalog).toHaveBeenCalledTimes(1)
  })

  it('de-dupes concurrent provisions into a single host upload', async () => {
    await extensionManager.refresh(true)
    const [a, b] = await Promise.all([
      extensionManager.ensureProvisioned('cate.test', fakeRuntime as never),
      extensionManager.ensureProvisioned('cate.test', fakeRuntime as never),
    ])
    expect(a).toBe(b)
    expect(provisionCatalog).toHaveBeenCalledTimes(1)
  })

  it('reinstall force re-extracts on the host (generation bump) even for the same version', async () => {
    await extensionManager.refresh(true)
    await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenLastCalledWith(fakeRuntime, expect.anything(), false)

    // Reinstall bumps the bytes generation; the next provision must force.
    await extensionManager.reinstall('cate.test')
    await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenLastCalledWith(fakeRuntime, expect.anything(), true)
  })

  it('init() subscribes to host connect; provisionAllEnabled provisions enabled extensions', async () => {
    extensionManager.init()
    // init wires the eager-provision handler onto runtime connects.
    expect(connectCb).toBeTypeOf('function')
    // The handler's effect (driven directly to avoid the fire-and-forget timing).
    await extensionManager.refresh(true)
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenCalledWith(fakeRuntime, expect.anything(), false)
  })

  it('init() invalidates the provision cache and disposes server sessions on disconnect', async () => {
    extensionManager.init()
    expect(disconnectCb).toBeTypeOf('function')

    // Prime a cached provision for srv_1, then simulate a live drop.
    await extensionManager.refresh(true)
    await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenCalledTimes(1)

    disconnectCb!('srv_1')
    // disposeForRuntime is dispatched through a dynamic import (lazy, to dodge the
    // static cycle), so let the microtasks settle before asserting.
    await new Promise((r) => setTimeout(r, 0))
    // The extension server sessions bound to the dead runtime are released.
    expect(disposeForRuntime).toHaveBeenCalledWith('srv_1')

    // The cache for srv_1 was dropped, so the next provision re-uploads (the host
    // copy can't be trusted across a reconnect).
    await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenCalledTimes(2)
  })

  it('does not provision an extension that was never enabled on connect', async () => {
    enabled.ids = []
    await extensionManager.refresh(true)
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    expect(provisionCatalog).not.toHaveBeenCalled()
  })

  it('T-U-122 an extension enabled before the installed list keeps running, and stops when the user removes it', async () => {
    const { installedExtensions } = await import('./installedExtensions')
    await extensionManager.refresh(true)
    expect(extensionManager.isEnabled('cate.test')).toBe(true)
    expect(installedExtensions().installed('cate.test')).toMatchObject({ origin: 'legacy', state: 'ready' })
    expect(extensionManager.list().find(e => e.manifest.id === 'cate.test')!.enabled).toBe(true)

    await installedExtensions().remove('cate.test')
    await extensionManager.extensionCodeChanged('cate.test')
    expect(extensionManager.isEnabled('cate.test')).toBe(false)
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    expect(provisionCatalog).not.toHaveBeenCalled()
  })

  it('T-U-122 a folder named in the sideload setting after the first scan is not installed by being enabled there', async () => {
    const { installedExtensions } = await import('./installedExtensions')
    await extensionManager.refresh(true)
    expect(installedExtensions().installed('cate.test')).toMatchObject({ origin: 'legacy' })
    // Something writes a folder and its id into settings.json later (no user approval anywhere).
    sideload.folders = ['/somewhere/later']
    sideload.manifests.set('/somewhere/later', { id: 'later.example', name: 'Later', panels: [{ id: 'm', label: 'M' }], cateApi: ['terminal'] })
    enabled.ids = ['cate.test', 'later.example']
    await extensionManager.refresh(true)
    expect(installedExtensions().entry('later.example')).toBeUndefined()
    expect(extensionManager.isEnabled('later.example')).toBe(false)
    expect(extensionManager.list().find(e => e.manifest.id === 'later.example')).toMatchObject({ enabled: false })
    const { provisionSideloadToRuntime } = await import('./install')
    vi.mocked(provisionSideloadToRuntime).mockClear()
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    expect(provisionSideloadToRuntime).not.toHaveBeenCalled()
    // What was adopted the first time still runs.
    expect(extensionManager.isEnabled('cate.test')).toBe(true)
  })

  it('T-U-017 T-U-018: an installed extension is served from the kept copy of its code, so a pending or declined replace serves the installed version', async () => {
    const { installedExtensions } = await import('./installedExtensions')
    const home = mkdtempSync(path.join(testTempFolder(), 'ext-manager-home-'))
    const source = writeExtensionFolder(path.join(home, 'notes-fixture'), NOTES_MANIFEST, { 'panel.js': 'version one\n' })
    const chat = { workspaceId: 'ws', local: true, actorId: 'agent:a', chat: true }
    const result = await installedExtensions().add(source, chat) as { requestId: string }
    await installedExtensions().answerApproval(result.requestId, 'install')
    await extensionManager.refresh(true)
    const servedRoot = () => extensionManager.list().find(e => e.manifest.id === 'notes-fixture')!.rootDir
    const first = servedRoot()
    expect(first).not.toBe(source)
    expect(readFileSync(path.join(first, 'panel.js'), 'utf8')).toBe('version one\n')

    // The agent edits the source and asks for more access: a Replace card waits.
    writeExtensionFolder(source, { ...NOTES_MANIFEST, cateApi: ['workspace.read', 'ui.notify', 'browser'] }, { 'panel.js': 'version two\n' })
    const replace = await installedExtensions().add(source, chat) as { status: string; requestId: string }
    expect(replace.status).toBe('pending')
    // A fresh load, a Reload, a restarted server (each re-reads what is installed) still gets version 1.
    await extensionManager.extensionCodeChanged('notes-fixture')
    expect(servedRoot()).toBe(first)
    expect(readFileSync(path.join(servedRoot(), 'panel.js'), 'utf8')).toBe('version one\n')
    expect(extensionManager.getManifest('notes-fixture')).toMatchObject({ version: '1', cateApi: ['workspace.read', 'ui.notify', 'storage', 'theme'] })

    await installedExtensions().answerApproval(replace.requestId, 'not-now')
    await extensionManager.extensionCodeChanged('notes-fixture')
    expect(readFileSync(path.join(servedRoot(), 'panel.js'), 'utf8')).toBe('version one\n')

    // Replace, pressed later on the same card: now version 2 is what is served.
    await installedExtensions().answerApproval(replace.requestId, 'install')
    await extensionManager.refresh(true)
    expect(servedRoot()).not.toBe(first)
    expect(readFileSync(path.join(servedRoot(), 'panel.js'), 'utf8')).toBe('version two\n')
    expect(extensionManager.getManifest('notes-fixture')).toMatchObject({ version: '2' })
  })

  it('T-U-019 installing through extension add writes no setting', async () => {
    const { installedExtensions } = await import('./installedExtensions')
    const home = mkdtempSync(path.join(testTempFolder(), 'ext-manager-home-'))
    const source = writeExtensionFolder(path.join(home, 'notes-fixture'), NOTES_MANIFEST)
    const chat = { workspaceId: 'ws', local: true, actorId: 'agent:a', chat: true }
    const result = await installedExtensions().add(source, chat) as { requestId: string }
    await installedExtensions().answerApproval(result.requestId, 'install')
    await extensionManager.extensionCodeChanged('notes-fixture')
    writeFileSync(path.join(source, 'panel.js'), 'next\n')
    await installedExtensions().add(source, chat)
    await extensionManager.extensionCodeChanged('notes-fixture')
    expect(extensionManager.isEnabled('notes-fixture')).toBe(true)
    // enabledExtensions and extensionSideloadPaths are written only through setSetting.
    expect(setSetting).not.toHaveBeenCalled()
    // The old enable path does write one, so this check can fail.
    enabled.ids = []
    await extensionManager.enable('cate.test')
    expect(setSetting).toHaveBeenCalledWith('enabledExtensions', ['cate.test'])
  })

  it('T-U-059 an extension the agent installed is known, runs, and is served from the copy of its installed code; a code change drops its provision state', async () => {
    const { installedExtensions } = await import('./installedExtensions')
    const home = mkdtempSync(path.join(testTempFolder(), 'ext-manager-home-'))
    const source = writeExtensionFolder(path.join(home, 'notes-fixture'), NOTES_MANIFEST)
    const result = await installedExtensions().add(source, { workspaceId: 'ws', local: true, actorId: 'agent:a', chat: true }) as { requestId: string }
    await installedExtensions().answerApproval(result.requestId, 'install')
    await extensionManager.refresh(true)

    expect(extensionManager.isKnown('notes-fixture')).toBe(true)
    expect(extensionManager.isEnabled('notes-fixture')).toBe(true)
    expect(extensionManager.getManifest('notes-fixture')).toMatchObject({ id: 'notes-fixture', name: 'Notes Fixture', version: '1', cateApi: ['workspace.read', 'ui.notify', 'storage', 'theme'] })
    expect(extensionManager.list().find(e => e.manifest.id === 'notes-fixture')).toMatchObject({ source: 'sideload', rootDir: installedExtensions().codeFolder(installedExtensions().installed('notes-fixture')!), enabled: true })

    const { provisionSideloadToRuntime } = await import('./install')
    vi.mocked(provisionSideloadToRuntime).mockClear()
    await extensionManager.ensureProvisioned('notes-fixture', fakeRuntime as never)
    await extensionManager.ensureProvisioned('notes-fixture', fakeRuntime as never)
    expect(provisionSideloadToRuntime).toHaveBeenCalledTimes(1)
    // The manifest is read again and the next use provisions again.
    writeExtensionFolder(source, { ...NOTES_MANIFEST, name: 'Notes Two' })
    await installedExtensions().add(source, { workspaceId: 'ws', local: true, actorId: 'agent:a', chat: true })
    await extensionManager.extensionCodeChanged('notes-fixture')
    expect(extensionManager.getManifest('notes-fixture')).toMatchObject({ name: 'Notes Two', version: '2' })
    await extensionManager.ensureProvisioned('notes-fixture', fakeRuntime as never)
    expect(provisionSideloadToRuntime).toHaveBeenCalledTimes(2)
  })

  it('concurrent refresh() calls both observe a fully-populated known map', async () => {
    // Two callers race (startup `void refresh()` + a panel's proxy-url await).
    // Hold the first scan mid-flight; the second must NOT short-circuit on `loaded`
    // and resolve against a still-empty map — it must await the in-flight scan.
    let release: () => void = () => {}
    catalogGate.wait = () => new Promise<void>((r) => { release = r })

    const p1 = extensionManager.refresh()
    const p2 = extensionManager.refresh()
    let p2Done = false
    void p2.then(() => { p2Done = true })

    // Let microtasks settle: the buggy version resolves p2 immediately (loaded was
    // set before the scan) while `known` is still empty.
    await Promise.resolve()
    await Promise.resolve()
    expect(p2Done).toBe(false)
    expect(extensionManager.isKnown('cate.test')).toBe(false)

    release()
    await Promise.all([p1, p2])
    expect(extensionManager.isKnown('cate.test')).toBe(true)
  })

  it('provisions the INSTALLED (pinned) version, not the catalog latest', async () => {
    // Catalog advertises 2.0 but only 1.0 is staged on disk (a catalog refresh
    // bumped latest past what's installed).
    catalogState.version = '2.0.0'
    stagedState.versions = ['1.0.0']
    await extensionManager.refresh(true)

    const before = extensionManager.list().find((e) => e.manifest.id === 'cate.test')!
    expect(before.installedVersion).toBe('1.0.0')
    expect(before.updateAvailable).toBe(true)

    // Opening/provisioning a panel must serve 1.0, NOT silently pull 2.0. Because
    // the single-version catalog entry only points at 2.0's artifact, the pinned
    // 1.0 must be served from its ALREADY-STAGED bytes (provisionStagedToRuntime),
    // never re-fetched through provisionCatalogToRuntime (that would download 2.0's
    // bytes into the 1.0 dir, sha256-matching 2.0, and run the wrong code).
    await extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)
    expect(provisionCatalog).not.toHaveBeenCalled()
    const stagedCall = provisionStaged.mock.calls.at(-1)!
    expect(stagedCall[1]).toBe('cate.test')
    expect(stagedCall[2]).toBe('1.0.0')

    // installedVersion stays 1.0 and updateAvailable stays true (no silent update).
    const after = extensionManager.list().find((e) => e.manifest.id === 'cate.test')!
    expect(after.installedVersion).toBe('1.0.0')
    expect(after.updateAvailable).toBe(true)
  })

  it('reports its own refusals with a code and a message key beside the English', async () => {
    const { messageText } = await import('../../shared/i18n')
    const empty = await extensionManager.addCatalogSource('')
    expect(empty).toStrictEqual({
      ok: false,
      error: 'Empty catalog source URL',
      code: 'empty-source',
      messageRef: { key: 'settings:extensions.errors.emptySource' },
    })
    const folder = await extensionManager.addSideload('/nowhere')
    expect(folder).toMatchObject({ ok: false, error: 'No valid manifest.json found in that folder.', code: 'no-manifest' })
    const unknown = await extensionManager.reinstall('cate.nope')
    expect(unknown).toMatchObject({ ok: false, error: 'Unknown extension: cate.nope', code: 'unknown-extension' })
    for (const result of [empty, folder, unknown]) expect(messageText(result.messageRef!)).toBe(result.error)
  })

  it('reports a failure that is not its own as detail only', async () => {
    const { extensionFailure } = await import('./ExtensionManager')
    expect(extensionFailure(new Error('ENOSPC: no space left'))).toStrictEqual({ ok: false, error: 'ENOSPC: no space left' })
  })
})

// Always-On Server REQ-030 AC10, AC11 (run log "Plan: extension mirroring", build step 2): the
// end of GAP-051. Test Plan §4.11, T-U-23.2.36's provisioning half.
describe('T-U-23.2.36 this computer\'s extensions are copied only to a server that doesn\'t serve its own', () => {
  it('a joined server offering serve.extensions gets nothing: not on connect, not on a panel\'s use, not on enable', async () => {
    hello.features = ['pty.attach', 'serve.services', 'serve.extensions']
    await extensionManager.refresh(true)
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    await expect(extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)).rejects.toMatchObject({ code: 'served-by-server' })
    ;(extensionManager as unknown as { reprovisionConnected(id: string): void }).reprovisionConnected('cate.test')
    await new Promise((r) => setTimeout(r, 0))
    expect(provisionCatalog).not.toHaveBeenCalled()
    expect(provisionStaged).not.toHaveBeenCalled()
  })

  it('a joined server whose hello isn\'t here gets nothing until its hello says it is older', async () => {
    hello.features = undefined
    installJoinedRuntimeCheck(() => false, () => false, (runtimeId) => runtimeId === 'srv_1')
    try {
      await extensionManager.refresh(true)
      await extensionManager.provisionAllEnabled(fakeRuntime as never)
      await expect(extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)).rejects.toMatchObject({ code: 'served-by-server' })
      ;(extensionManager as unknown as { reprovisionConnected(id: string): void }).reprovisionConnected('cate.test')
      await new Promise((r) => setTimeout(r, 0))
      expect(provisionCatalog).not.toHaveBeenCalled()
      expect(provisionStaged).not.toHaveBeenCalled()
    } finally {
      installJoinedRuntimeCheck(() => false, () => false, () => false)
    }
  })

  it('a back end of its own whose hello isn\'t here yet keeps today\'s copying', async () => {
    hello.features = undefined
    await extensionManager.refresh(true)
    await expect(extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)).resolves.toBe('/host/cate.test/1.0.0')
  })

  it('an older server app (no serve.extensions) and a back end of its own keep today\'s copying', async () => {
    hello.features = ['pty.attach', 'serve.services', 'serve.lists']
    await extensionManager.refresh(true)
    await extensionManager.provisionAllEnabled(fakeRuntime as never)
    expect(provisionCatalog).toHaveBeenCalledWith(fakeRuntime, expect.anything(), false)
    hello.features = ['files', 'pty']
    await expect(extensionManager.ensureProvisioned('cate.test', fakeRuntime as never)).resolves.toBe('/host/cate.test/1.0.0')
  })
})
