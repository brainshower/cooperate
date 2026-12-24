import { expect, it, test } from 'vitest'
import { boardOps } from '../boards/boardOps'
import { mapOps } from '../maps/mapOps'
import { BOARD_ACCESS, MAP_ACCESS, pauseBlocksMethod } from './pauseStore'
import { resourceAccess } from './agentResourceAccess'
import { cliPermissionForRequest } from '../../shared/cliPermissions'
test('T-U-033 enumerates real board/map host operations and requires an explicit access class', () => {
  expect(Object.keys(BOARD_ACCESS).sort()).toStrictEqual(Object.keys(boardOps).sort())
  expect(Object.keys(MAP_ACCESS).sort()).toStrictEqual(Object.keys(mapOps).sort())
  expect(Object.entries(BOARD_ACCESS).filter(([, access]) => access === 'read').map(([method]) => method).sort()).toStrictEqual(['history', 'list', 'readCard', 'show'])
  expect(Object.entries(MAP_ACCESS).filter(([, access]) => access === 'read').map(([method]) => method).sort()).toStrictEqual(['changes', 'export', 'history', 'list', 'read', 'search', 'show'])
})
test('T-U-032 classifies board/map reads, consuming reads, terminal and browser operations', () => {
  for (const method of ['cate.board.show', 'cate.board.readCard', 'cate.board.history', 'cate.map.read', 'cate.map.search', 'cate.terminal.read', 'cate.panel.list']) expect(resourceAccess(method, {}), method).toBe('read')
  for (const [command, expected] of [[['snapshot', '-i'], 'read'], [['open', 'https://example.com'], 'write'], [['cookies', '--list'], 'write'], [['storage', '--get'], 'write']] as const) expect(resourceAccess('cate.browser.readCommand', { command }), command.join(' ')).toBe(expected)
  for (const method of ['cate.board.changes', 'cate.board.next', 'cate.board.add', 'cate.map.apply', 'cate.terminal.type', 'cate.browser.navigate']) expect(resourceAccess(method, {}), method).toBe('write')
})
test('T-U-032 classifies editor read/open and panel list/create/close', () => {
  // Editor read (which file it shows) has no editor verb since API v3; cate.panel.list answers it.
  expect(resourceAccess('cate.panel.list', {})).toBe('read')
  for (const method of ['cate.editor.openFile', 'cate.canvas.createPanel', 'cate.panel.close']) expect(resourceAccess(method, {}), method).toBe('write')
})
test('T-U-048 overview is Read-tier and readable while paused', () => {
  expect(cliPermissionForRequest('cate.agent.overview', {})?.access).toBe('Read')
  expect(pauseBlocksMethod('cate.agent.overview', {})).toBe(false)
})
test('T-U-032 artifact operations follow agent control like boards and maps', async () => {
  const { ARTIFACT_ACCESS } = await import('./pauseStore')
  const { ARTIFACT_OPERATIONS } = await import('../../shared/artifacts')
  expect(Object.keys(ARTIFACT_ACCESS).sort()).toStrictEqual([...ARTIFACT_OPERATIONS].sort())
  for (const op of ['list', 'screenshot', 'changes']) {
    expect(resourceAccess(`cate.artifact.${op}`, {}), op).toBe('read')
    expect(pauseBlocksMethod(`cate.artifact.${op}`, {}), op).toBe(false)
  }
  for (const op of ['create', 'open', 'show', 'rename']) {
    expect(resourceAccess(`cate.artifact.${op}`, {}), op).toBe('write')
    expect(pauseBlocksMethod(`cate.artifact.${op}`, {}), op).toBe(true)
  }
  // Unknown artifact operations (there is no delete) fail closed as writes.
  expect(resourceAccess('cate.artifact.delete', {})).toBe('write')
  expect(pauseBlocksMethod('cate.artifact.delete', {})).toBe(true)
  // The CLI's agent-control cell governs them: reads need Read, the rest Control.
  expect(cliPermissionForRequest('cate.artifact.list', {})).toMatchObject({ key: 'cliAgentReadEnabled', access: 'Read' })
  expect(cliPermissionForRequest('cate.artifact.create', {})).toMatchObject({ key: 'cliAgentControlEnabled', access: 'Control' })
})
