// Shared panels — sizing, placement, identity and lifecycle policies.
// NO-TRACE: Shared panel contracts including the requested default canvas chat dimensions.
import { describe, it, expect, test } from 'vitest'
import { t } from './i18n'
import { panelLabel } from './i18n/labels'
import {
  PANEL_DEFINITIONS,
  CANVAS_PANEL_DEFINITIONS,
  SPLIT_MENU_PANEL_TYPES,
  isNavigablePanelType,
  isWorktreePanelType,
  keepsMountedOffscreen,
  keepsMountedWhenTabHidden,
  matchingPanelIds,
  resolvePanelSize,
  type SharedPanelDefinition,
} from './panels'
import { recommendPlacements } from '../renderer/canvas/placement'
import { clampPanelSize } from '../renderer/canvas/layoutEngine'

test('resolves exact IDs, public names, worker names, displayed titles, and unique ID prefixes without choosing an ambiguous label', () => {
  const panels = [
    { panelId: '2e0b61bb-larry', title: 'larry' },
    { panelId: '671610b3-tom', name: 'Tom', workerIdentity: { displayName: 'researcher' } },
    { panelId: '9abc0000-one', title: 'Notes' },
    { panelId: '9abc0000-two', title: 'Notes' },
  ]
  expect(matchingPanelIds(panels, '2e0b61bb-larry')).toStrictEqual(['2e0b61bb-larry'])
  expect(matchingPanelIds(panels, '2e0b61bb')).toStrictEqual(['2e0b61bb-larry'])
  expect(matchingPanelIds(panels, 'LARRY')).toStrictEqual(['2e0b61bb-larry'])
  expect(matchingPanelIds(panels, 'tom')).toStrictEqual(['671610b3-tom'])
  expect(matchingPanelIds(panels, 'RESEARCHER')).toStrictEqual(['671610b3-tom'])
  expect(matchingPanelIds(panels, 'Notes')).toStrictEqual(['9abc0000-one', '9abc0000-two'])
  expect(matchingPanelIds(panels, '9abc0000')).toStrictEqual(['9abc0000-one', '9abc0000-two'])
})

describe(resolvePanelSize, () => {
  it('returns the fixed per-type default', () => {
    expect(resolvePanelSize('terminal')).toStrictEqual({ width: 640, height: 400 })
    expect(resolvePanelSize('cateAgent')).toStrictEqual({ width: 760, height: 720 })
    expect(resolvePanelSize('editor')).toStrictEqual({ width: 600, height: 500 })
  })

  it('offers the full chat size first on an empty canvas', () => {
    const viewport = { offset: { x: 0, y: 0 }, zoom: 1, containerSize: { width: 1000, height: 800 } }
    const [first] = recommendPlacements({}, null, 'cateAgent', viewport, null)
    expect(first.size).toStrictEqual({ width: 760, height: 720 })
  })

  it('ignores any leftover settings values', () => {
    expect(resolvePanelSize('terminal', { defaultPanelWidth: 999, defaultPanelHeight: 999 } as never))
      .toStrictEqual({ width: 640, height: 400 })
  })
})

describe(keepsMountedWhenTabHidden, () => {
  it('is true for webview-backed panels whose live state cannot survive a remount (#459)', () => {
    expect(keepsMountedWhenTabHidden('browser')).toBe(true)
    expect(keepsMountedWhenTabHidden('extension')).toBe(true)
  })

  it('is false for panels whose state is cheap to rehydrate or lives in main', () => {
    expect(keepsMountedWhenTabHidden('terminal')).toBe(false)
    expect(keepsMountedWhenTabHidden('editor')).toBe(false)
    expect(keepsMountedWhenTabHidden('cateAgent')).toBe(false)
    expect(keepsMountedWhenTabHidden('canvas')).toBe(false)
  })

  it('is false for an unknown/undefined type', () => {
    expect(keepsMountedWhenTabHidden(undefined)).toBe(false)
    expect(keepsMountedWhenTabHidden('nope')).toBe(false)
  })
})

describe(keepsMountedOffscreen, () => {
  it('keeps browsers mounted so background API automation remains reachable', () => {
    expect(keepsMountedOffscreen('browser')).toBe(true)
    expect(keepsMountedOffscreen('extension')).toBe(true)
    expect(keepsMountedOffscreen('editor')).toBe(false)
  })
})

describe('panel capabilities', () => {
  it('owns the worktree-bearing panel policy', () => {
    expect(isWorktreePanelType('terminal')).toBe(true)
    expect(isWorktreePanelType('cateAgent')).toBe(true)
    expect(isWorktreePanelType('editor')).toBe(false)
    expect(isWorktreePanelType('unknown')).toBe(false)
  })

  it('owns command-palette navigation policy', () => {
    expect(isNavigablePanelType('terminal')).toBe(true)
    expect(isNavigablePanelType('document')).toBe(true)
    expect(isNavigablePanelType('canvas')).toBe(false)
    expect(isNavigablePanelType('extension')).toBe(false)
    expect(isNavigablePanelType('unknown')).toBe(false)
  })

  it('owns the ordered generic split-menu catalog', () => {
    expect(SPLIT_MENU_PANEL_TYPES).toStrictEqual(['editor', 'terminal', 'browser', 'canvas'])
  })
})

test('T-U-004 five canvas panels go down to 360 wide and preserve their declared height limits', () => {
  const size = (width: number, height: number) => ({ width, height })
  const minimums = Object.fromEntries(Object.entries(PANEL_DEFINITIONS).map(([type, definition]) => [type, definition.minimumSize]))
  expect(minimums).toStrictEqual({
    kanban: size(360, 360), map: size(360, 360), browser: size(360, 300), search: size(360, 360), contextReadout: size(360, 240),
    terminal: size(320, 200), editor: size(300, 250), outline: size(180, 200), cateAgent: size(360, 320), document: size(300, 250),
    canvas: size(400, 300), extension: size(320, 200), artifact: size(360, 280),
  })
  const changed = ['kanban', 'map', 'browser', 'search', 'contextReadout'] as const
  expect(changed.map(type => PANEL_DEFINITIONS[type].defaultSize)).toStrictEqual([size(1010, 580), size(1120, 580), size(1100, 750), size(700, 500), size(520, 560)])
  expect(changed.map(type => (PANEL_DEFINITIONS[type] as SharedPanelDefinition).maximumSize)).toStrictEqual([undefined, undefined, undefined, size(1200, 900), size(1200, 900)])
  for (const type of changed) {
    const { height } = minimums[type]
    expect([359, 360, 361].map(width => clampPanelSize(type, { width, height }).width)).toStrictEqual([360, 360, 361])
  }
})

describe('contextReadout (Context Service REQ-028 AC1/AC7)', () => {
  it('T-U-043 is defined with the --panel-context tint, native-chrome sizes and no menu entries', () => {
    const definition = PANEL_DEFINITIONS.contextReadout
    expect(definition.type).toBe('contextReadout')
    expect(panelLabel('contextReadout')).toBe('Context Capture')
    expect(definition.tintClass).toBe('text-[var(--panel-context)]')
    expect(definition.brandColor).toBe('#a8903e')
    expect(definition.defaultSize).toStrictEqual({ width: 520, height: 560 })
    expect(definition.minimumSize).toStrictEqual({ width: 360, height: 240 })
    expect(definition.maximumSize).toStrictEqual({ width: 1200, height: 900 })
    expect(definition.canLiveOnCanvas).toBe(true)
    expect(definition.navigable).toBe(false)
    expect(definition.worktreeBinding).toBe(false)
    expect('splitMenuOrder' in definition).toBe(false)
    expect(SPLIT_MENU_PANEL_TYPES).not.toContain('contextReadout')
    expect(isNavigablePanelType('contextReadout')).toBe(false)
  })
})

describe('panel labels are resource keys resolved on demand', () => {
  it('every panel type resolves to its English label', () => {
    expect(Object.fromEntries(Object.keys(PANEL_DEFINITIONS).map((type) => [type, panelLabel(type)]))).toStrictEqual({
      kanban: 'Board', map: 'Map', terminal: 'Terminal', browser: 'Browser', editor: 'Editor', outline: 'Outline',
      cateAgent: 'Agent', document: 'Document', search: 'Search', canvas: 'Canvas',
      contextReadout: 'Context Capture', extension: 'Extension', artifact: 'Artifact',
    })
  })

  it('every canvas-menu type has a whole "New …" entry', () => {
    expect(CANVAS_PANEL_DEFINITIONS.map((definition) => t(definition.newLabelKey!))).toStrictEqual(
      ['New Terminal', 'New Document', 'New Browser', 'New Agent Chat', 'New Canvas'],
    )
  })
})
