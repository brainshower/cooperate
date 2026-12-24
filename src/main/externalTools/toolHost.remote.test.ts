// Test Plan: external-tools §4.1.5
import { ipcMain } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolRecord, ToolTestResult } from '../../shared/externalTools/types'
import { EXTERNAL_TOOLS_HEALTH, EXTERNAL_TOOLS_LIST, EXTERNAL_TOOLS_SAVE, EXTERNAL_TOOLS_TEST } from '../../shared/ipc-channels'
import { registerExternalToolHandlers } from './ipc'
import { createToolHost } from './toolHost'
import { createToolSecrets } from './toolSecrets'
import { createToolStore } from './toolStore'
import { startFakeHttpMcp } from './testServers/http'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))

let dir: string
let host: ReturnType<typeof createToolHost>
const remoteWindow = { sender: { id: 8 }, workspace: 'cooperate-runtime://srv_test/remote/project' }
const basic = { id: 'sample', name: 'Sample', enabled: true, signIn: 'none', actions: {} } as const

beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-remote-settings-'))
  host = createToolHost(createToolStore(dir), createToolSecrets(dir))
  registerExternalToolHandlers(host)
})
afterEach(async () => {
  await host.dispose()
  await rm(dir, { force: true, recursive: true })
})

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([registered]) => channel === registered)?.[1]
  expect(handler).toBeDefined()
  return Promise.resolve(handler!(remoteWindow as unknown as Electron.IpcMainInvokeEvent, ...args))
}

test('T-I-21a.1.14 from a remote workspace window, Test uses a local program and local loopback', async () => {
  const web = await startFakeHttpMcp()
  try {
    const program: ToolRecord = {
      ...basic, kind: 'program', command: process.execPath,
      args: [fileURLToPath(new URL('./testServers/stdio.mjs', import.meta.url)), path.join(dir, 'started'), 'local'],
    }
    const network: ToolRecord = { ...basic, kind: 'web', url: web.url }
    const programResult = await invoke<ToolTestResult>(EXTERNAL_TOOLS_TEST, program)
    const webResult = await invoke<ToolTestResult>(EXTERNAL_TOOLS_TEST, network)
    expect(programResult.actions?.map(action => action.name)).toStrictEqual(['read_sample'])
    expect(webResult.actions?.map(action => action.name)).toStrictEqual(['read_sample'])
    expect(web.connections).toBe(1)
  } finally {
    await web.close()
  }
})

test('T-I-21a.1.15 from a remote workspace window, a program that cannot start keeps its entry and health', async () => {
  const tool: ToolRecord = { ...basic, kind: 'program', command: path.join(dir, 'missing-program') }
  await invoke(EXTERNAL_TOOLS_SAVE, tool)
  await invoke(EXTERNAL_TOOLS_TEST, tool, undefined, true)
  await expect(invoke(EXTERNAL_TOOLS_LIST)).resolves.toStrictEqual([tool])
  await expect(invoke(EXTERNAL_TOOLS_HEALTH, tool.id)).resolves.toMatchObject({
    status: 'not-working',
    reason: { key: 'externalTools:health.missingProgram', params: { command: 'missing-program' } },
  })
})
