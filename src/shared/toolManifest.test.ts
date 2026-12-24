// Test Plan: map-panel §4.1.7
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import * as ToolIcons from '@phosphor-icons/react'
import { PANEL_REGISTRY } from '../renderer/panels/registry'
vi.mock('../renderer/stores/appStore', () => ({ useAppStore: { getState: () => ({}) } }))
import { ACTIVE_TOOLS, toolForHostMethod } from './toolManifest'
import { PANEL_DEFINITIONS, CANVAS_PANEL_DEFINITIONS } from './panels'
import { cliPermissionForMethod } from './cliPermissions'

describe('compile-time tool declaration', () => {
  it.each(ACTIVE_TOOLS)('T-U-5B.1.35 active tool %s has matching shared and renderer registrations', (_id, tool) => {
    const panel = PANEL_DEFINITIONS[tool.panelType]
    const renderer = PANEL_REGISTRY[tool.panelType]
    expect(panel).toBeDefined(); expect(renderer).toBeDefined()
    for (const entry of [panel, renderer]) {
      expect(entry).toMatchObject({ type: tool.panelType, labelKey: tool.labelKey, brandColor: tool.brandColor,
        mutedColor: tool.mutedColor, defaultSize: tool.defaultSize, minimumSize: tool.minimumSize })
      expect(entry.ghostSvg).toContain(tool.ghostBody)
      expect(entry.canLiveOnCanvas).toBe(true)
    }
    expect(renderer.icon).toBe(ToolIcons[tool.icon])
    expect(renderer.Component).toBeDefined(); expect(renderer.create).toBeTypeOf('function')
    expect(renderer.props).toBeTypeOf('function')
    expect(toolForHostMethod(`${tool.hostNamespace}.create`)).toBe(tool)
    expect(cliPermissionForMethod(`${tool.hostNamespace}.list`)?.key).toBe(tool.permissions.control)
  })
  it('T-U-5B.1.36 canvas surfaces enumerate declarations, with no creatable panel literal lists', () => {
    for (const path of ['canvas/Canvas.tsx', 'canvas/CanvasToolbar.tsx', 'canvas/ToolCreation.tsx', 'panels/CanvasPanel.tsx']) {
      const source = readFileSync(new URL(`../renderer/${path}`, import.meta.url), 'utf8')
      expect(source).not.toMatch(/\[\s*['"](?:terminal|editor|browser|kanban)['"]\s*,\s*['"](?:terminal|editor|browser|kanban)['"]/)
    }
    expect(ACTIVE_TOOLS.map(([, tool]) => tool.panelType)).toStrictEqual(['kanban', 'map']) // REQ-008: Map is now wired through registration and dispatch.
    expect(CANVAS_PANEL_DEFINITIONS.map(panel => panel.type)).toContain('cateAgent')
    expect(readFileSync(new URL('../renderer/canvas/ToolCreation.tsx', import.meta.url), 'utf8')).toContain('ACTIVE_TOOLS.map')
  })
})
