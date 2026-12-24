// =============================================================================
// store.ts — SETTINGS_SET / SETTINGS_RESET broadcast the full settings as
// SETTINGS_RELOADED. AppSettings live in settings.json and the workspace-state
// keys live in their own files (see ./workspaceStateStore). boot.json is backed
// by jsonStateFile (quarantine, merged partial writes, will-quit sync flush).
// =============================================================================

import { afterAll, beforeAll, describe, expect, test, vi, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { makeTestTemp } from '../test/testTempFolder'

const userData = makeTestTemp('store-test-')
// Seeded before the store module ever loads boot.json: the first boot access
// must quarantine this and fall back to an empty snapshot.
fs.writeFileSync(path.join(userData, 'boot.json'), '{ definitely not json', 'utf-8')

const handlers = new Map<string, (...args: any[]) => any>()
const appListeners = new Map<string, (...args: any[]) => any>()
vi.mock('electron', () => {
  const electron = {
    app: {
      getPath: () => userData,
      getVersion: () => '0.0.0-test',
      getName: () => 'cate-test',
      isPackaged: false,
      on: vi.fn((event: string, fn: any) => appListeners.set(event, fn)),
    },
    ipcMain: { on: vi.fn(), handle: vi.fn((c: string, fn: any) => handlers.set(c, fn)) },
    nativeTheme: { on: vi.fn(), themeSource: 'system' },
    BrowserWindow: { getAllWindows: () => [] },
    shell: {},
    // REQ-046 observes research-cookie changes when the IPC handlers register.
    session: { fromPartition: vi.fn(() => ({ cookies: { on: vi.fn() } })) },
  }
  return { ...electron, default: electron }
})
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('./logger', () => ({
  default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
}))
// settingsFile + jsonStateFile start chokidar watchers; stub it so the test
// doesn't create real filesystem watchers on the temp userData dir.
vi.mock('chokidar', () => ({ watch: () => ({ on: vi.fn(), close: vi.fn() }) }))
// ./menu pulls in the auto-updater graph; stub the one function store.ts uses.
vi.mock('./menu', () => ({ setLayoutNames: vi.fn() }))

const { registerHandlers, readBootSnapshot, writeBootSnapshot, flushBootSnapshotSync } = await import('./store')
const { SETTINGS_SET, SETTINGS_RESET, SETTINGS_RELOADED } = await import('../shared/ipc-channels')
const { DEFAULT_SETTINGS } = await import('../shared/types')
const { broadcastToAll } = await import('./windowRegistry')
const broadcastMock = broadcastToAll as unknown as ReturnType<typeof vi.fn>

beforeAll(async () => {
  registerHandlers()
})

afterAll(() => {
  try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* noop */ }
})

describe('SETTINGS_SET / SETTINGS_RESET broadcast', () => {
  it('SETTINGS_SET broadcasts the full settings as SETTINGS_RELOADED', async () => {
    broadcastMock.mockClear()
    const setHandler = handlers.get(SETTINGS_SET)
    expect(setHandler).toBeTypeOf('function')
    await setHandler!({}, 'editorFontSize', 19)

    const reloaded = broadcastMock.mock.calls.find((c: unknown[]) => c[0] === SETTINGS_RELOADED)
    expect(reloaded).toBeTruthy()
    // The funnel broadcasts the complete settings object (a pure projection),
    // reflecting the change just written.
    expect((reloaded![1] as Record<string, unknown>).editorFontSize).toBe(19)
  })

  it('a rejected SETTINGS_SET (wrong type) does not broadcast', async () => {
    broadcastMock.mockClear()
    const setHandler = handlers.get(SETTINGS_SET)
    await setHandler!({}, 'editorFontSize', 'not-a-number')
    expect(broadcastMock.mock.calls.some((c: unknown[]) => c[0] === SETTINGS_RELOADED)).toBe(false)
  })

  it('SETTINGS_RESET broadcasts the full settings as SETTINGS_RELOADED', async () => {
    broadcastMock.mockClear()
    const resetHandler = handlers.get(SETTINGS_RESET)
    expect(resetHandler).toBeTypeOf('function')
    await resetHandler!({}, 'editorFontSize')

    const reloaded = broadcastMock.mock.calls.find((c: unknown[]) => c[0] === SETTINGS_RELOADED)
    expect(reloaded).toBeTruthy()
    expect((reloaded![1] as Record<string, unknown>).editorFontSize).toBe(DEFAULT_SETTINGS.editorFontSize)
  })
})

test.each([
  ['fileExclusions', ['dist/**']],
  ['canvasBackgroundImagePath', '/pictures/background.png'],
])('phase17 T-I-055 SETTINGS_SET refuses removed key %s with no side effect', async (key, value) => {
  const { SETTINGS_GET_ALL } = await import('../shared/ipc-channels')
  const before = await handlers.get(SETTINGS_GET_ALL)!({})
  broadcastMock.mockClear()
  await expect(handlers.get(SETTINGS_SET)!({}, key, value)).resolves.toBeUndefined()
  expect(broadcastMock).not.toHaveBeenCalled()
  const after = await handlers.get(SETTINGS_GET_ALL)!({})
  expect(after).toStrictEqual(before)
  expect(Object.keys(after)).not.toContain(key)
})

test('T-U-020 a speech chain written from a window marks it chosen; one written from main does not', async () => {
  const { SETTINGS_GET_ALL } = await import('../shared/ipc-channels')
  const { setSettingsFromMain } = await import('./store')
  await setSettingsFromMain({ voiceSpeechChain: [{ service: 'groq' }] })
  expect((await handlers.get(SETTINGS_GET_ALL)!({})).voiceSpeechChainChosen).toBe(false)
  // A refused chain is no choice either.
  await handlers.get(SETTINGS_SET)!({}, 'voiceSpeechChain', [])
  expect((await handlers.get(SETTINGS_GET_ALL)!({})).voiceSpeechChainChosen).toBe(false)
  await handlers.get(SETTINGS_SET)!({}, 'voiceSpeechChain', [{ service: 'groq' }, { service: 'deepgram' }])
  const after = await handlers.get(SETTINGS_GET_ALL)!({})
  expect(after.voiceSpeechChain).toStrictEqual([{ service: 'groq' }, { service: 'deepgram' }])
  expect(after.voiceSpeechChainChosen).toBe(true)
})

describe('boot snapshot (boot.json via jsonStateFile)', () => {
  const bootPath = path.join(userData, 'boot.json')
  const readDisk = (): Record<string, unknown> => JSON.parse(fs.readFileSync(bootPath, 'utf-8'))

  it('a corrupt boot.json is quarantined at first load and reads as empty', () => {
    // The module-scope seed above was unparseable; the first boot access (here
    // or during a settings test's theme-cache rebuild) must not throw and must
    // preserve the broken content aside as boot.json.corrupt-<ts>.
    expect(readBootSnapshot()).toBeTypeOf('object')
    const quarantined = fs.readdirSync(userData).filter((f) => f.startsWith('boot.json.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(fs.readFileSync(path.join(userData, quarantined[0]), 'utf-8')).toBe('{ definitely not json')
  })

  it('writeBootSnapshot merges partials from several writers into one file', () => {
    writeBootSnapshot({ geometry: { x: 1, y: 2, width: 300, height: 200 } })
    writeBootSnapshot({ lastWorkspaceId: 'ws-1' })
    flushBootSnapshotSync()
    const onDisk = readDisk()
    expect(onDisk.geometry).toStrictEqual({ x: 1, y: 2, width: 300, height: 200 })
    expect(onDisk.lastWorkspaceId).toBe('ws-1')
    expect(readBootSnapshot().lastWorkspaceId).toBe('ws-1')
  })

  it('the will-quit hook flushes a pending debounced write synchronously', () => {
    // registerHandlers registered the app-level will-quit flush. A write inside
    // the debounce window must land on disk when the hook runs (previously the
    // 250ms hand-rolled debounce simply lost it on quit).
    const willQuit = appListeners.get('will-quit')
    expect(willQuit).toBeTypeOf('function')
    writeBootSnapshot({ lastWorkspaceId: 'ws-quit' })
    willQuit!()
    expect(readDisk().lastWorkspaceId).toBe('ws-quit')
  })
})
