import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { tmpdir } from 'os'

// settingsFile reads app.getPath('userData'). Point it at a per-test temp dir
// (mutated in beforeEach) so each case starts from a clean userData folder.
const dirRef = { current: tmpdir() }
vi.mock('electron', () => ({
  app: { getPath: () => dirRef.current },
}))
vi.mock('./logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
// chokidar isn't exercised here; stub it so importing the module is cheap.
vi.mock('chokidar', () => ({ watch: () => ({ on: vi.fn(), close: vi.fn() }) }))

import { DEFAULT_SETTINGS } from '../shared/types'
import { testTempFolder } from '../test/testTempFolder'

let counter = 0
let lastModule: Awaited<ReturnType<typeof freshModule>> | null = null

// Re-import a fresh copy of the module so its cached state (loaded/current)
// resets between tests.
async function freshModule() {
  vi.resetModules()
  const m = await import('./settingsFile')
  lastModule = m
  return m
}

function settingsPath() {
  return path.join(dirRef.current, 'settings.json')
}

beforeEach(() => {
  dirRef.current = path.join(testTempFolder(), `settings-test-${process.pid}-${counter++}`)
  fs.mkdirSync(dirRef.current, { recursive: true })
})

afterEach(() => {
  // Drain the previous module's debounced write before switching dirRef —
  // its file path resolves app.getPath('userData') at write time, so a stale
  // timer firing later would drop a settings.json into the NEXT test's dir
  // (e.g. overwriting the corrupt file the quarantine test just planted).
  lastModule?.flushPendingWritesSync()
  lastModule = null
  fs.rmSync(dirRef.current, { recursive: true, force: true })
})

describe('settingsFile', () => {
  it('seeds settings.json with defaults on first run', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    expect(fs.existsSync(settingsPath())).toBe(true)
    const onDisk = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'))
    expect(onDisk.showMinimap).toBe(DEFAULT_SETTINGS.showMinimap)
    expect(onDisk.cliAgentReadEnabled).toBe(true)
    expect(onDisk.cliAgentControlEnabled).toBe(true)
    expect(m.getSetting('showMinimap')).toBe(DEFAULT_SETTINGS.showMinimap)
  })

  it('loads an existing settings.json over defaults', async () => {
    fs.writeFileSync(settingsPath(), JSON.stringify({ terminalScrollback: 9000 }))
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.getSetting('terminalScrollback')).toBe(9000)
    expect(m.getSetting('showMinimap')).toBe(DEFAULT_SETTINGS.showMinimap)
  })

  it('validates setSetting and persists on sync flush', async () => {
    const m = await freshModule()
    m.loadSettingsSync()

    expect(m.setSetting('warnBeforeQuit', true)).toBe(true)
    // Wrong type is rejected and leaves the value unchanged.
    expect(m.setSetting('warnBeforeQuit', 'nope' as never)).toBe(false)
    expect(m.getSetting('warnBeforeQuit')).toBe(true)

    m.flushPendingWritesSync()
    const onDisk = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'))
    expect(onDisk.warnBeforeQuit).toBe(true)
  })

  it('resets a key back to its default', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    m.setSetting('editorFontSize', 22)
    expect(m.getSetting('editorFontSize')).toBe(22)
    m.resetSetting('editorFontSize')
    expect(m.getSetting('editorFontSize')).toBe(DEFAULT_SETTINGS.editorFontSize)
  })

  it('ensureSettingsFile creates the file when missing', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    fs.rmSync(settingsPath(), { force: true })
    const p = await m.ensureSettingsFile()
    expect(p).toBe(settingsPath())
    await expect(fsp.access(p)).resolves.toBeUndefined()
  })

  it('isSettingsKey distinguishes known keys', async () => {
    const m = await freshModule()
    expect(m.isSettingsKey('editorFontSize')).toBe(true)
    expect(m.isSettingsKey('optimizationCapture'), 'T-U-24.1.37 capture settings belong to this computer').toBe(true)
    expect(m.isSettingsKey('recentProjects')).toBe(false)
  })

  it('quarantines a corrupt settings.json and falls back to defaults', async () => {
    fs.writeFileSync(settingsPath(), '{ not valid json,,, ')
    const m = await freshModule()
    m.loadSettingsSync()
    // Corrupt file → defaults, not a crash.
    expect(m.getSetting('editorFontSize')).toBe(DEFAULT_SETTINGS.editorFontSize)
    // The corrupt file is preserved as a .corrupt-* backup for recovery.
    const backups = fs.readdirSync(dirRef.current).filter((f) => f.startsWith('settings.json.corrupt-'))
    expect(backups.length).toBeGreaterThanOrEqual(1)
    expect(fs.readFileSync(path.join(dirRef.current, backups[0]), 'utf-8')).toContain('not valid json')
  })

  it('round-trips the beta-updates opt-in (defaults off)', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.isSettingsKey('betaUpdatesEnabled')).toBe(true)
    expect(m.getSetting('betaUpdatesEnabled')).toBe(DEFAULT_SETTINGS.betaUpdatesEnabled)
    expect(DEFAULT_SETTINGS.betaUpdatesEnabled).toBe(false)

    expect(m.setSetting('betaUpdatesEnabled', true)).toBe(true)
    expect(m.getSetting('betaUpdatesEnabled')).toBe(true)
    m.flushPendingWritesSync()
    const onDisk = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'))
    expect(onDisk.betaUpdatesEnabled).toBe(true)
  })

  it('validates remembered thinking levels and accepts null', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.isSettingsKey('agentDefaultThinkingLevel')).toBe(true)
    expect(m.getSetting('agentDefaultThinkingLevel')).toBeNull()
    expect(m.setSetting('agentDefaultThinkingLevel', 'medium')).toBe(true)
    expect(m.setSetting('agentDefaultThinkingLevel', 'extreme' as never)).toBe(false)
    expect(m.setSetting('agentDefaultThinkingLevel', null)).toBe(true)
  })
})

test('validates and persists idle chat sleep minutes, with zero disabling sleep', async () => {
  const m = await freshModule(); m.loadSettingsSync()
  expect(m.getSetting('agentSleepMinutes')).toBe(5)
  expect(m.setSetting('agentSleepMinutes', 2)).toBe(true)
  expect(m.setSetting('agentSleepMinutes', -1)).toBe(false)
  expect(m.setSetting('agentSleepMinutes', NaN)).toBe(false)
  expect(m.setSetting('agentSleepMinutes', 0)).toBe(true)
  m.flushPendingWritesSync()
  expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).agentSleepMinutes).toBe(0)
})

test('T-U-3b.3.06 persists and loads max through the settings validator', async () => {
  fs.writeFileSync(settingsPath(), JSON.stringify({ agentDefaultThinkingLevel: 'max' }))
  const settings = await freshModule()
  expect(settings.getSetting('agentDefaultThinkingLevel')).toBe('max')
  settings.setSetting('agentDefaultThinkingLevel', 'max')
  settings.flushPendingWritesSync()
  expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).agentDefaultThinkingLevel).toBe('max')
})

test('T-U-032 persists all voice settings and rejects malformed selections', async () => {
  const m = await freshModule()
  m.loadSettingsSync()
  const defaults = {
    voiceSpeechChain: [{ service: 'deepgram' }], voiceSpeechChainChosen: false, voiceLiveWords: false, voiceModel: null, voiceSendImmediately: true,
    voiceSoundsEnabled: true, voiceFinishedChime: 'soft', voiceInputDeviceId: null,
    voiceDeckFolded: false,
  }
  for (const [key, value] of Object.entries(defaults)) {
    expect(m.getSetting(key as keyof typeof DEFAULT_SETTINGS)).toStrictEqual(value)
    expect(m.setSetting(key as keyof typeof DEFAULT_SETTINGS, value as never)).toBe(true)
  }
  // No key-like field: the voice settings are exactly these fields, and none can hold a credential.
  const voiceKeys = Object.keys(DEFAULT_SETTINGS).filter((key) => /voice|deepgram|groq|speech/i.test(key))
  expect(voiceKeys.sort()).toStrictEqual(Object.keys(defaults).sort())
  expect(voiceKeys.filter((key) => /key|secret|token|credential|password|auth/i.test(key))).toStrictEqual([])
  expect(m.setSetting('voiceApiKey' as never, 'secret' as never)).toBe(false)
  expect(m.setSetting('deepgramApiKey' as never, 'secret' as never)).toBe(false)
  expect(m.setSetting('voiceSpeechService' as never, 'groq' as never)).toBe(false)
  expect(m.setSetting('voiceSpeechChain' as never, 'groq' as never)).toBe(false)
  expect(m.setSetting('voiceSpeechChain', [{ service: 'groq' }, { service: 'deepgram' }])).toBe(true)
  expect(m.setSetting('voiceModel' as never, { key: 'secret' } as never)).toBe(false)
  expect(m.setSetting('voiceInputDeviceId' as never, 'device-1' as never)).toBe(true)
  m.flushPendingWritesSync()
  expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).voiceInputDeviceId).toBe('device-1')
  expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).voiceSpeechChain).toStrictEqual([{ service: 'groq' }, { service: 'deepgram' }])
})

describe('the speech chain setting', () => {
  it.each([
    ['groq', true, [{ service: 'groq' }, { service: 'deepgram' }]],
    ['groq', false, [{ service: 'groq' }]],
    ['deepgram', true, [{ service: 'deepgram' }, { service: 'groq' }]],
    ['deepgram', false, [{ service: 'deepgram' }]],
  ] as const)('T-U-011 carries over voiceSpeechService %s with automatic fallback %s, once', async (service, autoFallback, chain) => {
    fs.writeFileSync(settingsPath(), JSON.stringify({ voiceSpeechService: service, voiceAutoFallback: autoFallback, uiScale: 1.25 }))
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.getSetting('voiceSpeechChain')).toStrictEqual(chain)
    m.flushPendingWritesSync()
    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.voiceSpeechChain).toStrictEqual(chain)
    expect(written).not.toHaveProperty('voiceSpeechService')
    expect(written).not.toHaveProperty('voiceAutoFallback')
    expect(written.uiScale).toBe(1.25)
    // A carried-over chain was the person's choice: the first service set up never replaces it (T-U-020).
    expect(written.voiceSpeechChainChosen).toBe(true)
  })

  it('T-U-011 a file that has a chain never looks at the old settings again', async () => {
    const chain = [{ service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }]
    fs.writeFileSync(settingsPath(), JSON.stringify({ voiceSpeechChain: chain, voiceSpeechService: 'groq', voiceAutoFallback: true }))
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.getSetting('voiceSpeechChain')).toStrictEqual(chain)
  })

  it('T-U-011 only the old fallback switch, or an unknown old service, still carries over from Deepgram', async () => {
    fs.writeFileSync(settingsPath(), JSON.stringify({ voiceSpeechService: 'whisper-somewhere', voiceAutoFallback: true }))
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.getSetting('voiceSpeechChain')).toStrictEqual([{ service: 'deepgram' }, { service: 'groq' }])
  })

  it('T-U-011 a new settings file starts with Deepgram as the Primary and no fallbacks', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.getSetting('voiceSpeechChain')).toStrictEqual([{ service: 'deepgram' }])
    expect(m.getSetting('voiceSpeechChainChosen')).toBe(false)
  })

  const endpointEntry = { service: 'speech-server', endpointId: 'custom-openai-speech-box', model: 'speech-model-small' }
  it.each([
    ['an empty chain', []],
    ['not a list', { service: 'groq' }],
    ['an unknown service id', [{ service: 'whisper-cloud' }]],
    ['a Deepgram entry with a model', [{ service: 'deepgram', model: 'nova-2' }]],
    ['a Groq entry with an endpoint', [{ service: 'groq', endpointId: 'custom-openai-speech-box' }]],
    ['an endpoint entry without a model', [{ service: 'speech-server', endpointId: 'custom-openai-speech-box' }]],
    ['an endpoint entry without an endpoint', [{ service: 'speech-server', model: 'speech-model-small' }]],
    ['an endpoint id outside the managed names', [{ ...endpointEntry, endpointId: 'openai' }]],
    ['a blank model', [{ ...endpointEntry, model: '  ' }]],
    ['a model with a line break', [{ ...endpointEntry, model: 'speech\nmodel' }]],
    ['an extra field', [{ service: 'groq', key: 'made-up-secret' }]],
    ['the same entry twice', [{ service: 'groq' }, { service: 'groq' }]],
    ['the same endpoint model twice', [endpointEntry, { ...endpointEntry }]],
    ['more than eight entries', Array.from({ length: 9 }, (_, i) => ({ ...endpointEntry, model: `speech-model-${i}` }))],
  ])('T-U-012 rejects %s, from a set and from the file', async (_case, chain) => {
    const m = await freshModule()
    m.loadSettingsSync()
    expect(m.setSetting('voiceSpeechChain', chain as never)).toBe(false)
    fs.writeFileSync(settingsPath(), JSON.stringify({ voiceSpeechChain: chain }))
    const reloaded = await freshModule()
    reloaded.loadSettingsSync()
    expect(reloaded.getSetting('voiceSpeechChain')).toStrictEqual([{ service: 'deepgram' }])
  })

  it('T-U-012 accepts a mixed chain of hosted services and endpoint models', async () => {
    const m = await freshModule()
    m.loadSettingsSync()
    const chain = [endpointEntry, { service: 'groq' }, { ...endpointEntry, model: 'speech-model-large' }, { service: 'deepgram' }]
    expect(m.setSetting('voiceSpeechChain', chain as never)).toBe(true)
    expect(m.getSetting('voiceSpeechChain')).toStrictEqual(chain)
  })
})

test('T-U-039 (Video Support) caption size and high contrast default, persist, and refuse bad values', async () => {
  const m = await freshModule()
  m.loadSettingsSync()
  expect(m.getSetting('captionTextSize')).toBe('medium')
  expect(m.getSetting('captionHighContrast')).toBe(false)
  for (const size of ['small', 'medium', 'large', 'extraLarge'] as const) expect(m.setSetting('captionTextSize', size)).toBe(true)
  expect(m.setSetting('captionTextSize', 'huge' as never)).toBe(false)
  expect(m.setSetting('captionTextSize', 24 as never)).toBe(false)
  expect(m.setSetting('captionHighContrast', 'yes' as never)).toBe(false)
  expect(m.setSetting('captionHighContrast', true)).toBe(true)
  m.flushPendingWritesSync()
  const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
  expect([saved.captionTextSize, saved.captionHighContrast]).toStrictEqual(['extraLarge', true])
  fs.writeFileSync(settingsPath(), JSON.stringify({ captionTextSize: 'gigantic', captionHighContrast: 1 }))
  const reloaded = await freshModule()
  expect([reloaded.getSetting('captionTextSize'), reloaded.getSetting('captionHighContrast')]).toStrictEqual(['medium', false])
})

test('defaults dot visibility to hidden and restores its saved value after restart', async () => {
  const m = await freshModule()
  m.loadSettingsSync()
  expect(m.getSetting('fileExplorerShowDotFiles')).toBe(false)
  m.setSetting('fileExplorerShowDotFiles', true)
  m.flushPendingWritesSync()
  const restarted = await freshModule()
  restarted.loadSettingsSync()
  expect(restarted.getSetting('fileExplorerShowDotFiles')).toBe(true)
})

async function expectBounds(key: 'tabTextScale' | 'canvasTextScale' | 'markdownPreviewFontSize',
  min: number, max: number, below: number, above: number) {
  const module = await freshModule(); module.loadSettingsSync()
  expect(module.setSetting(key, min)).toBe(true)
  expect(module.setSetting(key, below)).toBe(false)
  expect(module.getSetting(key)).toBe(min)
  expect(module.setSetting(key, max)).toBe(true)
  expect(module.setSetting(key, above)).toBe(false)
  expect(module.getSetting(key)).toBe(max)
}

test.each(['tabTextScale', 'canvasTextScale'] as const)(
  'phase17 T-U-053 %s defaults to 1, takes 0.5-2 and rejects 0.4 and 2.5',
  async key => {
    expect(DEFAULT_SETTINGS[key]).toBe(1)
    const fresh = await freshModule(); fresh.loadSettingsSync()
    expect(fresh.getSetting(key)).toBe(1)
    await expectBounds(key, .5, 2, .4, 2.5)
  },
)

test('phase17 T-U-054 markdownPreviewFontSize defaults to 13, takes 8-32 and rejects 7 and 33', async () => {
  expect(DEFAULT_SETTINGS.markdownPreviewFontSize).toBe(13)
  const fresh = await freshModule(); fresh.loadSettingsSync()
  expect(fresh.getSetting('markdownPreviewFontSize')).toBe(13)
  await expectBounds('markdownPreviewFontSize', 8, 32, 7, 33)
})


test('phase17 T-U-016 a fresh profile uses CoOperate Light',async()=>{
  const settings=await freshModule();settings.loadSettingsSync()
  expect(settings.getSetting('activeThemeId')).toBe('cooperate-light')
  settings.flushPendingWritesSync()
  expect(JSON.parse(fs.readFileSync(settingsPath(),'utf8')).activeThemeId).toBe('cooperate-light')
})

test('a retired sidebar opacity value in settings.json is dropped on the next save',async()=>{
  fs.mkdirSync(path.dirname(settingsPath()),{recursive:true})
  fs.writeFileSync(settingsPath(),JSON.stringify({sidebarTintOpacity:0.6,terminalScrollback:9000}))
  const settings=await freshModule();settings.loadSettingsSync()
  expect(settings.setSetting('sidebarTintOpacity' as never,0.5 as never)).toBe(false)
  expect(settings.setSetting('terminalScrollback',8000)).toBe(true)
  settings.flushPendingWritesSync()
  const stored=JSON.parse(fs.readFileSync(settingsPath(),'utf8'))
  expect(stored.terminalScrollback).toBe(8000)
  expect(stored).not.toHaveProperty('sidebarTintOpacity')
})

const REMOVED_KEYS = [
  'agentHookInjection',
  'fileExclusions',
  'worktreeSymlinkPaths',
  'canvasGridStyle',
  'canvasBackgroundImagePath',
  'canvasBackgroundImageOpacity',
  'voiceTurnLog',
  'cliSkillInstallEnabled',
  'browserShowBookmarksBar',
  'browserShowTabSidebar',
] as const

test('phase17 T-U-020 drops the ten removed keys on load and write; keeps the kept keys', async () => {
  const old = {
    agentHookInjection: { '/project': false },
    fileExclusions: ['dist/**'],
    worktreeSymlinkPaths: ['node_modules'],
    canvasGridStyle: 'lines',
    canvasBackgroundImagePath: '/pictures/background.png',
    canvasBackgroundImageOpacity: 0.4,
    voiceTurnLog: true,
    cliSkillInstallEnabled: false,
    browserShowBookmarksBar: false,
    browserShowTabSidebar: false,
    agentSleepMinutes: 45,
    terminalScrollback: 20000,
    uiScale: 1.25,
  }
  fs.writeFileSync(settingsPath(), JSON.stringify(old))
  const settings = await freshModule()
  settings.loadSettingsSync()
  const loaded = settings.getAllSettings() as unknown as Record<string, unknown>
  for (const key of REMOVED_KEYS) {
    expect(loaded, key).not.toHaveProperty(key)
    expect(settings.isSettingsKey(key), key).toBe(false)
  }
  expect(settings.isSettingsKey('agentSleepMinutes')).toBe(true)
  expect(settings.isSettingsKey('terminalScrollback')).toBe(true)
  expect(settings.getSetting('agentSleepMinutes')).toBe(45)
  expect(settings.getSetting('terminalScrollback')).toBe(20000)
  expect(settings.getSetting('uiScale')).toBe(1.25)

  expect(settings.setSetting('showMinimap', !DEFAULT_SETTINGS.showMinimap)).toBe(true)
  settings.flushPendingWritesSync()
  const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
  for (const key of REMOVED_KEYS) expect(written, key).not.toHaveProperty(key)
  expect(written).toMatchObject({ agentSleepMinutes: 45, terminalScrollback: 20000, uiScale: 1.25 })
})

test('T-U-022 toolbar position defaults to bottom, round-trips right, and lives only in app settings', async () => {
  const m = await freshModule()
  m.loadSettingsSync()
  expect(m.getSetting('toolbarPosition')).toBe('bottom')
  expect(m.setSetting('toolbarPosition', 'right')).toBe(true)
  m.flushPendingWritesSync()
  expect(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).toolbarPosition).toBe('right')
  const reloaded = await freshModule()
  reloaded.loadSettingsSync()
  expect(reloaded.getSetting('toolbarPosition')).toBe('right')
  // REQ-009.4: an app-wide setting, never part of workspace configuration.
  const types = fs.readFileSync(path.join(__dirname, '../shared/types.ts'), 'utf8')
  expect(types.match(/\btoolbarPosition\b/g)).toHaveLength(2)
})

test('T-U-023 an unknown toolbar position loads as bottom with one schema warning', async () => {
  for (const bad of ['Right', '', 1, null]) {
    fs.writeFileSync(settingsPath(), JSON.stringify({ toolbarPosition: bad }))
    const m = await freshModule()
    const log = (await import('./logger')).default
    vi.mocked(log.warn).mockClear()
    m.loadSettingsSync()
    expect(m.getSetting('toolbarPosition')).toBe('bottom')
    const warnings = vi.mocked(log.warn).mock.calls.filter((c) => c.includes('toolbarPosition'))
    expect(warnings).toHaveLength(1)
    expect(m.setSetting('toolbarPosition', bad as never)).toBe(false)
  }
})

test('restores agent display and timeline preferences and ignores malformed choices', async () => {
  const saved = { agentDetailsDefault: 'shown', agentTextWidth: 'wide', agentTimeline: false,
    agentTimelineModel: { provider: 'local', model: 'small' } }
  fs.writeFileSync(settingsPath(), JSON.stringify(saved))
  const m = await freshModule()
  m.loadSettingsSync()
  expect(m.getAllSettings()).toMatchObject(saved)
  fs.writeFileSync(settingsPath(), JSON.stringify({ agentDetailsDefault: 'all', agentTextWidth: 'tiny',
    agentTimeline: 1, agentTimelineModel: {} }))
  const fresh = await freshModule()
  fresh.loadSettingsSync()
  expect(fresh.getAllSettings()).toMatchObject({ agentDetailsDefault: 'hidden', agentTextWidth: 'medium',
    agentTimeline: true, agentTimelineModel: null })
})
