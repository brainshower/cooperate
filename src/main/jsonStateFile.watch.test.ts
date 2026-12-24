import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))
vi.mock('./logger', () => ({ default: { warn: vi.fn() } }))
import { createJsonStateFile } from './jsonStateFile'
import { makeTestTemp } from '../test/testTempFolder'
let directory = '',
  stop: () => void = () => {}
afterEach(async () => {
  stop()
  if (directory) await fs.rm(directory, { recursive: true, force: true })
})
test('observes external edits after the first atomic save creates a previously absent config directory', async () => {
  directory = makeTestTemp('config-watch-')
  const dir = path.join(directory, '.cooperate'),
    file = path.join(dir, 'workspace-config.json')
  const store = createJsonStateFile({
    dir,
    filename: 'workspace-config.json',
    pollIntervalMs: 1000,
    defaults: { enabled: true },
    normalize: (value: any) => ({ enabled: value.enabled === true }),
  })
  store.load()
  const changed = vi.fn()
  store.startWatching(changed)
  stop = () => store.stopWatching()
  store.setSync({ enabled: false })
  await fs.writeFile(file, JSON.stringify({ enabled: true }))
  await vi.waitFor(() => expect(store.get().enabled).toBe(true), { timeout: 3000 })
  expect(changed).toHaveBeenCalledWith({ enabled: true })
  await fs.writeFile(`${file}.tmp`, JSON.stringify({ enabled: false }))
  await fs.rename(`${file}.tmp`, file)
  await vi.waitFor(() => expect(store.get().enabled).toBe(false), { timeout: 3000 })
})

test('uses the default watcher without polling', async () => {
  const fsSync = await import('node:fs')
  const watchFile = vi.spyOn(fsSync.default, 'watchFile')
  directory = makeTestTemp('default-watch-')
  const store = createJsonStateFile({
    dir: directory,
    filename: 'state.json',
    defaults: {},
    normalize: () => ({}),
  })
  store.load()
  store.startWatching(() => {})
  stop = () => store.stopWatching()
  expect(watchFile).not.toHaveBeenCalled()
  watchFile.mockRestore()
})
