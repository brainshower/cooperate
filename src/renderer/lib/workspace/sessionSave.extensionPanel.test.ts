// Extensions REQ-015.6 (T-U-046): an extension panel keeps the item it shows,
// and the record it last landed on, through the workspace file and back.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { buildWorkspaceFile, projectFilesToSnapshot } from './sessionSerialize'
import type { SessionSnapshot } from '../../../shared/types'

const snapshotOf = (panel: Partial<NonNullable<SessionSnapshot['panels']>[string]>): SessionSnapshot => ({ workspaceId: 'ws', workspaceName: 'Test', rootPath: '/repo', panels: {
  board: { id: 'board', type: 'extension', title: 'Vendor renewal', isDirty: false, owner: null, creatorActorId: 'human:x', extensionId: 'sticky-board', extensionPanelId: 'main', ...panel },
} })
const roundTrip = (snapshot: SessionSnapshot) => {
  const file = JSON.parse(JSON.stringify(buildWorkspaceFile(snapshot, '/repo')))
  return { file, restored: projectFilesToSnapshot(file, null, '/repo') }
}

test('T-U-046 extensionItemId and extensionRecordId survive workspace save and restore', () => {
  const { file, restored } = roundTrip(snapshotOf({ extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note-7' }))
  expect(file.panels.board).toMatchObject({ extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note-7' })
  expect(restored.panels?.board).toMatchObject({ type: 'extension', title: 'Vendor renewal', extensionId: 'sticky-board', extensionPanelId: 'main', extensionItemId: 'itm_1a2b3c', extensionRecordId: 'note-7' })
})

test('T-U-046 an item with no record restores with the item and no record', () => {
  const { restored } = roundTrip(snapshotOf({ extensionItemId: 'itm_1a2b3c' }))
  expect(restored.panels?.board.extensionItemId).toBe('itm_1a2b3c')
  expect(restored.panels?.board.extensionRecordId).toBeUndefined()
})

test('T-U-046 a panel from before items restores without one', () => {
  const { file, restored } = roundTrip(snapshotOf({}))
  expect('extensionItemId' in file.panels.board).toBe(false)
  expect(restored.panels?.board.extensionItemId).toBeUndefined()
  expect(restored.panels?.board.extensionId).toBe('sticky-board')
})

test('T-U-046 the extension and its item also travel in the window’s panel report', () => {
  const report = readFileSync(new URL('./windowPanelSync.ts', import.meta.url), 'utf8')
  expect(report).toContain('extensionId: p.extensionId')
  expect(report).toContain('extensionItemId: p.extensionItemId')
})
