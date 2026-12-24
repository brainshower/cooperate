// Test Plan: cooperate-rename §4.1.5
import path from 'path'
import { afterEach, expect, vi, test } from 'vitest'
import { BRAND } from '../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'

const app = vi.hoisted(() => ({ getPath: vi.fn(() => '/appData'), setPath: vi.fn() }))
vi.mock('electron', () => ({ app }))

afterEach(() => {
  vi.doUnmock('../shared/brand')
  vi.resetModules()
  app.getPath.mockClear()
  app.setPath.mockClear()
})

test('T-U-20.1.09 pins userData to the registry folder name, independent of the display name', async () => {
  vi.resetModules()
  await import('./pinUserData')
  expect(app.getPath).toHaveBeenCalledWith('appData')
  expect(app.setPath).toHaveBeenCalledExactlyOnceWith('userData', path.join('/appData', BRAND.pinned.userDataDirName))
})

test('T-U-20.1.09 a different registry value moves userData with it', async () => {
  vi.resetModules()
  vi.doMock('../shared/brand', () => swappedBrandModule())
  await import('./pinUserData')
  expect(app.setPath).toHaveBeenCalledExactlyOnceWith('userData', path.join('/appData', SWAPPED_PINNED.userDataDirName))
})
