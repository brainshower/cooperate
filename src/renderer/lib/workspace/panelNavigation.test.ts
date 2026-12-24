// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { useAppStore } from '../../stores/appStore'
import { validPanelRevealTarget } from '../../../shared/panelRevealTarget'
import { applyPanelRevealTarget } from './panelNavigation'

test('validates and applies preview reveal targets in the receiving window', () => {
  expect(validPanelRevealTarget({ markdownPreview: true })).toBe(true)
  expect(validPanelRevealTarget({ markdownPreview: 'true' })).toBe(false)
  expect(validPanelRevealTarget({ unknown: true })).toBe(false)
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { editor: { id: 'editor', type: 'editor', filePath: '/skills/research/SKILL.md', markdownPreview: false } } }] as never })
  applyPanelRevealTarget('ws', 'editor', { markdownPreview: true })
  expect(useAppStore.getState().workspaces[0].panels.editor.markdownPreview).toBe(true)
})

test('validates and queues Map thread navigation in the receiving window before mount', async () => {
  const { takeResourceReveal } = await import('../../shared/resourceReveal')
  expect(validPanelRevealTarget({ nodeId: 'nod_111111' })).toBe(true)
  expect(validPanelRevealTarget({ nodeId: '' })).toBe(false)
  expect(validPanelRevealTarget({ nodeId: 1 })).toBe(false)
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { map: { id: 'map', type: 'map', mapId: 'map_111111' } } }] as never })
  applyPanelRevealTarget('ws', 'map', { nodeId: 'nod_111111' })
  expect(takeResourceReveal('map')).toBe('nod_111111')
  expect(takeResourceReveal('map')).toBeUndefined()
})

test('T-U-028 a comment index travels with the card or node to the panel', async () => {
  const { takeResourceRevealRequest } = await import('../../shared/resourceReveal')
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { board: { id: 'board', type: 'kanban', boardId: 'brd_111111' }, map: { id: 'map', type: 'map', mapId: 'map_111111' } } }] as never })
  applyPanelRevealTarget('ws', 'board', { cardId: 'crd_111111', comment: 4 })
  expect(takeResourceRevealRequest('board')).toStrictEqual({ itemId: 'crd_111111', options: { comment: 4 } })
  applyPanelRevealTarget('ws', 'map', { nodeId: 'nod_111111', comment: 0 })
  expect(takeResourceRevealRequest('map')).toStrictEqual({ itemId: 'nod_111111', options: { comment: 0 } })
  applyPanelRevealTarget('ws', 'map', { nodeId: 'nod_111111' })
  expect(takeResourceRevealRequest('map')).toStrictEqual({ itemId: 'nod_111111' })
})
