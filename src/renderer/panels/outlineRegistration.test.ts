// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import { isNavigablePanelType, PANEL_DEFINITIONS, SPLIT_MENU_PANEL_TYPES } from '../../shared/panels'
import { PANEL_ICONS } from './panelIcons'
import { PANEL_REGISTRY } from './registry'
import { panelLabel } from '../../shared/i18n/labels'

describe('outline panel registration', () => {
  it('T-U-029 registers the complete shared definition', () => {
    expect(PANEL_DEFINITIONS.outline).toMatchObject({
      type: 'outline', brandColor: '#4A9EFF', mutedColor: '#4a7ab0',
      defaultSize: { width: 260, height: 500 }, minimumSize: { width: 180, height: 200 },
      canLiveOnCanvas: true, worktreeBinding: false, keepMountedOffscreen: false,
      keepMountedWhenTabHidden: false,
    })
    expect(panelLabel('outline')).toBe('Outline')
  })

  it('T-U-030 uses the outline theme token for tab tint', () => {
    expect(PANEL_DEFINITIONS.outline.tintClass).toBe('text-[var(--panel-outline)]')
  })

  it('T-U-031 omits the legacy switcherColor', () => {
    expect('switcherColor' in PANEL_DEFINITIONS.outline).toBe(false)
  })

  it('T-U-032 is not command-palette navigable', () => {
    expect(PANEL_DEFINITIONS.outline.navigable).toBe(false)
    expect(isNavigablePanelType('outline')).toBe(false)
  })

  it('T-U-033 is absent from generic split menus', () => {
    expect('splitMenuOrder' in PANEL_DEFINITIONS.outline).toBe(false)
    expect(SPLIT_MENU_PANEL_TYPES).not.toContain('outline')
  })

  it('T-U-034 is absent from generic canvas menus', () => {
    expect('canvasMenuOrder' in PANEL_DEFINITIONS.outline).toBe(false)
  })

  it('T-U-035 has a renderer icon', () => {
    expect(PANEL_ICONS.outline).toBeDefined()
  })

  it('T-U-036 has a real context contributor', () => {
    expect(PANEL_REGISTRY.outline.describeContext).toBeTypeOf('function')
  })

  it('T-U-037 passes the source binding to the component', () => {
    const props = PANEL_REGISTRY.outline.props({
      id: 'outline-1', type: 'outline', title: 'Outline', isDirty: false,
      owner: null, creatorActorId: 'human:test', sourceEditorPanelId: 'editor-1',
    }, { workspaceId: 'ws-1', nodeId: 'node-1' })
    expect(props.sourceEditorPanelId).toBe('editor-1')
  })
})
