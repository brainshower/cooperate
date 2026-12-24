// Phase 20 (CoOperate Rename), REQ-020. Test Plan: cooperate-rename
// The release services (update feed, "Check for Updates…", analytics, crash
// reports, the startup report and post-update rating prompt) are off in every
// build while the registry names no service addresses of the fork's own
// (T-U-20.1.38, real switch, build flag both ways). The earlier cases mock the
// switch on and off to show the gates still work if addresses are added.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const { EventEmitter } = require('events') as typeof import('events')
  return {
    autoUpdater: Object.assign(new EventEmitter(), {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowPrerelease: false,
      forceDevUpdateConfig: false,
      disableDifferentialDownload: false,
      checkForUpdatesAndNotify: vi.fn(() => Promise.resolve(null)),
      checkForUpdates: vi.fn(() => Promise.resolve(null)),
    }),
    app: {
      isPackaged: true,
      name: 'CoOperate',
      getVersion: () => '1.0.0',
      getLocale: () => 'en',
      getPath: () => '/tmp',
      isInApplicationsFolder: () => true,
    },
    netRequest: vi.fn(),
    buildFromTemplate: vi.fn((_template: unknown) => ({ items: [] })),
    sentryInit: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: h.app,
  dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 1 })) },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  net: { request: h.netRequest },
  BrowserWindow: {},
  Menu: { buildFromTemplate: h.buildFromTemplate, setApplicationMenu: vi.fn() },
}))
vi.mock('electron-updater', () => ({ autoUpdater: h.autoUpdater }))
vi.mock('@sentry/electron/main', () => ({ init: h.sentryInit }))
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('./store', () => ({ getSettingSync: () => false, setSettingsFromMain: vi.fn() }))
vi.mock('./settingsFile', () => ({ getSetting: vi.fn(() => ({})) }))
vi.mock('./updateInstaller', () => ({ canSelfUpdate: () => true }))
vi.mock('./windowRegistry', () => ({
  broadcastToAll: vi.fn(), getActiveMainWindow: vi.fn(), getFocusedWindow: vi.fn(),
  sendToWindow: vi.fn(), windowForRenderer: vi.fn(),
}))
vi.mock('./workspaceStateStore', () => ({ getNavSidebar: () => ({ hidden: [] }) }))
vi.mock('./windows/pdfPagesWindow', () => ({ routePdfPagesZoom: () => false }))
vi.mock('./appContext', () => ({
  getCommonContext: () => ({
    install_id: 'test', app_version: '1.0.0', platform: 'darwin', arch: 'arm64',
    electron_version: '0', node_version: '0', chrome_version: '0', locale: 'en',
    is_packaged: true, os_release: 'test',
  }),
}))
vi.mock('./installId', () => ({ installIdPreexisted: () => true }))
vi.mock('./jsonFileStore', () => ({
  readJsonFile: (_f: string, fallback: unknown) => fallback,
  writeJsonFile: () => undefined,
  readTextFile: () => null,
  writeTextFile: () => undefined,
  appendLine: () => undefined,
  removeFile: () => undefined,
}))
vi.mock('./jsonStateFile', () => ({
  createJsonStateFile: () => {
    let value = { pendingVersion: null, attempts: 0 }
    return {
      load: () => value, get: () => value, set: (v: typeof value) => { value = v },
      update: (fn: (v: typeof value) => typeof value) => { value = fn(value) },
    }
  },
}))

/** Addresses a fork of its own would put in the registry to switch the services on. */
const FORK_ADDRESSES = {
  analyticsEndpoint: 'https://analytics.example.invalid/api/app-events',
  defaultSentryDsn: 'https://key@example.invalid/1',
  updateFeedOwner: 'example-owner',
  updateFeedRepo: 'example-repo',
}

/** Load `modulePath` fresh, with this build marked as a local build or not. */
async function load<T>(modulePath: string, local: boolean): Promise<T> {
  vi.resetModules()
  vi.doMock('../shared/localBuild', () => ({ IS_LOCAL_BUILD: local, RELEASE_SERVICES_ENABLED: !local, RELEASE_SERVICE_ADDRESSES: FORK_ADDRESSES }))
  return import(modulePath) as Promise<T>
}

type MenuItem = { label?: string; submenu?: MenuItem[] }
function menuLabels(): string[] {
  const template = h.buildFromTemplate.mock.calls.at(-1)![0] as MenuItem[]
  return template.flatMap((top) => (top.submenu ?? []).map((item) => item.label ?? ''))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  h.autoUpdater.removeAllListeners()
  h.app.isPackaged = true
  process.env.SENTRY_DSN = 'https://key@example.invalid/1'
})

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../shared/localBuild')
  delete process.env.SENTRY_DSN
})

describe('update feed', () => {
  it('a release build checks for updates on launch', async () => {
    const { initAutoUpdater } = await load<typeof import('./auto-updater')>('./auto-updater', false)
    initAutoUpdater()
    vi.advanceTimersByTime(10_000)
    expect(h.autoUpdater.checkForUpdatesAndNotify).toHaveBeenCalled()
  })

  it('a local build never checks — not on launch, on the timer, manually, or when betas are toggled', async () => {
    const { initAutoUpdater, checkForUpdatesManually, setBetaUpdatesEnabled } =
      await load<typeof import('./auto-updater')>('./auto-updater', true)
    initAutoUpdater()
    vi.advanceTimersByTime(60 * 60 * 1000)
    checkForUpdatesManually()
    setBetaUpdatesEnabled(true)
    expect(h.autoUpdater.checkForUpdatesAndNotify).not.toHaveBeenCalled()
    expect(h.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(h.autoUpdater.listenerCount('update-downloaded')).toBe(0)
  })
})

describe('"Check for Updates…" menu items', () => {
  it('a release build shows them in the app and Help menus', async () => {
    const { buildApplicationMenu } = await load<typeof import('./menu')>('./menu', false)
    buildApplicationMenu()
    expect(menuLabels().filter((l) => l.startsWith('Check for Updates'))).toHaveLength(2)
  })

  it('a local build leaves both out and keeps the items around them', async () => {
    const { buildApplicationMenu } = await load<typeof import('./menu')>('./menu', true)
    buildApplicationMenu()
    const labels = menuLabels()
    expect(labels.filter((l) => l.startsWith('Check for Updates'))).toHaveLength(0)
    expect(labels).toContain('Global Settings…')
  })
})

describe('usage analytics', () => {
  it('a release build sends', async () => {
    const { sendEvent } = await load<typeof import('./analytics')>('./analytics', false)
    await sendEvent('app_start')
    expect(h.netRequest).toHaveBeenCalledTimes(1)
  })

  it('a local build sends nothing', async () => {
    const { sendEvent } = await load<typeof import('./analytics')>('./analytics', true)
    await expect(sendEvent('app_start')).resolves.toBe(false)
    expect(h.netRequest).not.toHaveBeenCalled()
  })
})

describe('startup report and post-update rating prompt', () => {
  const startup = { checkAndReportUpdate: vi.fn(() => Promise.resolve()), trackAppStart: vi.fn() }
  async function fireWith(local: boolean): Promise<void> {
    vi.resetModules()
    vi.doMock('./analytics', () => startup)
    const { fireStartupTelemetry } = await load<typeof import('./lifecycle/telemetry')>('./lifecycle/telemetry', local)
    fireStartupTelemetry({} as never)
    vi.doUnmock('./analytics')
  }

  it('a release build runs the version-change check (which may prompt for a rating) and app start', async () => {
    await fireWith(false)
    expect(startup.checkAndReportUpdate).toHaveBeenCalledTimes(1)
    expect(startup.trackAppStart).toHaveBeenCalledTimes(1)
  })

  it('a local build runs neither, so a rebuild never asks to rate an "update"', async () => {
    await fireWith(true)
    expect(startup.checkAndReportUpdate).not.toHaveBeenCalled()
    expect(startup.trackAppStart).not.toHaveBeenCalled()
  })
})

describe('crash reports', () => {
  it('a release build starts crash reporting', async () => {
    const { initSentry } = await load<typeof import('./sentry')>('./sentry', false)
    initSentry()
    expect(h.sentryInit).toHaveBeenCalledTimes(1)
  })

  it('a local build does not, even with a crash-report address set', async () => {
    const { initSentry } = await load<typeof import('./sentry')>('./sentry', true)
    initSentry()
    expect(h.sentryInit).not.toHaveBeenCalled()
  })
})

describe('the real switch with the current registry', () => {
  const g = globalThis as { __LOCAL_BUILD__?: boolean }
  const startup = { checkAndReportUpdate: vi.fn(() => Promise.resolve()), trackAppStart: vi.fn() }
  afterEach(() => { delete g.__LOCAL_BUILD__; vi.doUnmock('./analytics') })

  /** Load with the real shared/localBuild, the build flag set as given. */
  async function loadReal<T>(modulePath: string, localBuild: boolean): Promise<T> {
    vi.resetModules()
    vi.doUnmock('../shared/localBuild')
    g.__LOCAL_BUILD__ = localBuild
    return import(modulePath) as Promise<T>
  }

  for (const localBuild of [false, true]) {
    it(`T-U-20.1.38 ${localBuild ? 'a local build' : 'any other build'}: no update check, menu item, analytics, crash reports or startup report`, async () => {
      const { RELEASE_SERVICES_ENABLED, IS_LOCAL_BUILD } = await loadReal<typeof import('../shared/localBuild')>('../shared/localBuild', localBuild)
      expect(IS_LOCAL_BUILD).toBe(localBuild)
      expect(RELEASE_SERVICES_ENABLED).toBe(false)

      const updater = await loadReal<typeof import('./auto-updater')>('./auto-updater', localBuild)
      updater.initAutoUpdater()
      vi.advanceTimersByTime(60 * 60 * 1000)
      updater.checkForUpdatesManually()
      expect(h.autoUpdater.checkForUpdatesAndNotify).not.toHaveBeenCalled()
      expect(h.autoUpdater.checkForUpdates).not.toHaveBeenCalled()

      const { buildApplicationMenu } = await loadReal<typeof import('./menu')>('./menu', localBuild)
      buildApplicationMenu()
      expect(menuLabels().filter((l) => l.startsWith('Check for Updates'))).toStrictEqual([])
      expect(menuLabels()).toContain('Report Issue...')

      const { sendEvent } = await loadReal<typeof import('./analytics')>('./analytics', localBuild)
      await expect(sendEvent('app_start')).resolves.toBe(false)
      expect(h.netRequest).not.toHaveBeenCalled()

      const { initSentry } = await loadReal<typeof import('./sentry')>('./sentry', localBuild)
      initSentry()
      expect(h.sentryInit).not.toHaveBeenCalled()

      vi.resetModules()
      vi.doMock('./analytics', () => startup)
      g.__LOCAL_BUILD__ = localBuild
      const { fireStartupTelemetry } = await import('./lifecycle/telemetry')
      fireStartupTelemetry({} as never)
      expect(startup.checkAndReportUpdate).not.toHaveBeenCalled()
      expect(startup.trackAppStart).not.toHaveBeenCalled()
    })
  }

  it('T-U-20.1.38 the services need every address; a partial set leaves them off', async () => {
    const { hasReleaseServiceAddresses } = await loadReal<typeof import('../shared/localBuild')>('../shared/localBuild', false)
    const all = { analyticsEndpoint: 'https://a.invalid', defaultSentryDsn: 'https://k@a.invalid/1', updateFeedOwner: 'o', updateFeedRepo: 'r' }
    expect(hasReleaseServiceAddresses(all)).toBe(true)
    for (const key of Object.keys(all)) expect(hasReleaseServiceAddresses({ ...all, [key]: undefined }), key).toBe(false)
    expect(hasReleaseServiceAddresses({})).toBe(false)
  })
})
