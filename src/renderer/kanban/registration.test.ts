// Test Plans: narrow-panels §4.5, phase-5-multi-agent-research §4.1, map-panel §4.1.17
import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { APP_COLOR_KEYS } from '../../shared/theme'
import { BASE_DARK, BASE_LIGHT } from '../../shared/themes/base'
import { buildWorkspaceFile, projectFilesToSnapshot } from '../lib/workspace/sessionSerialize'
import type { SessionSnapshot } from '../../shared/types'
import { panelLabel } from '../../shared/i18n/labels'
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
test('T-U-5.1.37 registers Board geometry, flags, ghost, Phosphor lazy component and theme token', () => {
  expect(PANEL_DEFINITIONS.kanban).toMatchObject({ type: 'kanban', brandColor: '#5AC8B8', mutedColor: '#489e92', defaultSize: { width: 1010, height: 580 }, minimumSize: { width: 360, height: 360 }, canLiveOnCanvas: true, worktreeBinding: false, navigable: true, keepMountedOffscreen: false, keepMountedWhenTabHidden: false })
  expect(panelLabel('kanban')).toBe('Board')
  expect(PANEL_DEFINITIONS.kanban.ghostSvg).toContain('<svg')
  expect(source('../panels/registry.ts')).toContain("React.lazy(() => import('./KanbanPanel'))")
  // REQ-008: the manifest now owns the board icon (the per-type icon map the
  // registry reads, split out in Phase 7.2 so leaf UI can show panel icons).
  expect(source('../panels/panelIcons.ts')).toContain('kanban: ToolIcons[TOOL_MANIFEST.board.icon]')
  expect(source('../panels/registry.ts')).toContain('icon: PANEL_ICONS.kanban')
  expect(APP_COLOR_KEYS).toContain('panel-kanban'); expect(BASE_DARK['panel-kanban']).toBeTruthy(); expect(BASE_LIGHT['panel-kanban']).toBeTruthy()
  expect(source('../styles/globals.css')).toContain('--panel-kanban:')
  // REQ-008 adds panel-map as the 46th app token.
  expect(APP_COLOR_KEYS).toContain('panel-map')
})
test('T-U-5.1.38 two panels retain one board id through persisted workspace JSON and restore', () => {
  const snapshot: SessionSnapshot = { workspaceId: 'ws', workspaceName: 'Test', rootPath: '/repo', panels: Object.fromEntries(['one', 'two'].map(id => [id, { id, type: 'kanban', title: 'Board', isDirty: false, owner: null, creatorActorId: 'human:x', boardId: 'board:same' }])) }
  const restored = projectFilesToSnapshot(JSON.parse(JSON.stringify(buildWorkspaceFile(snapshot, '/repo'))), null, '/repo')
  expect(restored.panels?.one.boardId).toBe('board:same'); expect(restored.panels?.two.boardId).toBe('board:same')
  expect(source('../lib/workspace/windowPanelSync.ts')).toContain('boardId: p.boardId')
})
test('T-U-5.1.44/47 components contain token colors, no hex literals, and comment renderer has no kind field', () => {
  const components = readdirSync(new URL('.', import.meta.url)).filter(file => file.endsWith('.tsx') && !file.includes('.test.'))
  // REQ-018/028: both consumers and every shared component remain in the guard.
  for (const folder of ['../shared/', '../map/']) components.push(...readdirSync(new URL(folder, import.meta.url)).filter(file => file.endsWith('.tsx') && !file.includes('.test.')).map(file => `${folder}${file}`))
  for (const file of components) expect(source(`./${file}`)).not.toMatch(/#[\da-fA-F]{3,8}\b/)
  expect(source('./boardStore.ts')).not.toMatch(/main\/boards/)
  const face = source('./CardFace.tsx'); expect(face).toContain('bg-surface-2'); expect(face).toContain('bg-surface-3')
  expect(source('./BoardView.tsx')).toContain('bg-[var(--canvas-bg)]'); expect(source('./BoardView.tsx')).toContain('bg-surface-1')
  expect(source('../shared/CardComments.tsx')).not.toMatch(/kind/)
  expect(source('./CardDetailPane.tsx')).not.toMatch(/createPortal|overlay/)
})

test('T-U-5B.1.73 creation controls live on the canvas, never inside Board chrome', () => {
  expect(source('../panels/KanbanPanel.tsx')).not.toMatch(/Open board…|New board…|NewBoardForm/)
})
