// Test Plan: external-tools §4.1.3
import { ipcRenderer } from 'electron'
import { expect, vi, test } from 'vitest'
import { EXTERNAL_TOOLS_CLEAR_SECRET, EXTERNAL_TOOLS_SECRET_STATUS, EXTERNAL_TOOLS_SET_SECRET } from '../shared/ipc-channels'
import { externalTools } from './externalTools'

vi.mock('electron', () => ({ ipcRenderer: { invoke: vi.fn() } }))

test('T-U-21a.1.09 exposes set, clear and status with no read-secret method', async () => {
  expect(Object.keys(externalTools).filter(name => /key|secret|credential/i.test(name)).sort())
    .toStrictEqual(['clearSecret', 'secretStatus', 'setSecret'])
  await externalTools.setSecret('sample', 'key', 'fixture-key')
  await externalTools.clearSecret('sample', 'key')
  await externalTools.secretStatus('sample')
  expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(1, EXTERNAL_TOOLS_SET_SECRET, 'sample', 'key', 'fixture-key')
  expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(2, EXTERNAL_TOOLS_CLEAR_SECRET, 'sample', 'key')
  expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(3, EXTERNAL_TOOLS_SECRET_STATUS, 'sample')
})
