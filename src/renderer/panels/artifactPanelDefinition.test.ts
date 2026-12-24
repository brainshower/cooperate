// @vitest-environment jsdom
// Artifacts REQ-001 (T-U-001): the artifact panel type is registered like
// map, with the PresentationChart icon and its label, and is core (not an extension).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PresentationChart } from '@phosphor-icons/react'
import { PANEL_DEFINITIONS } from '../../shared/panels'
import { PANEL_CANVAS_DROP_SIZES } from '../../shared/types'
import { panelLabel } from '../../shared/i18n/labels'
import { PANEL_ICONS } from './panelIcons'
import { PANEL_ICON_COLORS } from '../lib/canvas/switcherRows'
import tailwindConfig from '../../../tailwind.config'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('artifact panel type', () => {
  it('T-U-001 has a definition with the viewer sizes and stays mounted like other webview panels', () => {
    expect(PANEL_DEFINITIONS.artifact).toMatchObject({
      type: 'artifact', labelKey: 'common:panels.artifact.label', tintClass: 'text-[var(--panel-artifact)]',
      defaultSize: { width: 720, height: 640 }, minimumSize: { width: 360, height: 280 },
      canLiveOnCanvas: true, navigable: true, keepMountedOffscreen: true, keepMountedWhenTabHidden: true,
    })
    // No upper size: the canvas size limits were removed (commit f7470adc).
    expect(PANEL_DEFINITIONS.artifact).not.toHaveProperty('maximumSize')
    expect(PANEL_DEFINITIONS.artifact.ghostSvg).toContain('<svg')
    expect(PANEL_CANVAS_DROP_SIZES.artifact).toStrictEqual({ width: 720, height: 640 })
  })

  it('T-U-001 uses the PresentationChart icon, the Artifact label and the artifact colour', () => {
    expect(PANEL_ICONS.artifact).toBe(PresentationChart)
    expect(panelLabel('artifact')).toBe('Artifact')
    expect(PANEL_ICON_COLORS.artifact).toBe('var(--panel-artifact)')
    expect(tailwindConfig.safelist).toContain('text-[var(--panel-artifact)]')
  })

  it('T-U-001 is a lazy core panel in the registry with an artifact context contributor', () => {
    const registry = source('./registry.ts')
    expect(registry).toContain("React.lazy(() => import('./ArtifactPanel'))")
    expect(registry).toMatch(/artifact: \{[^}]*describeContext: artifactContributor/)
    expect(source('../../shared/toolManifest.ts')).not.toContain('artifact')
    expect(source('../docking/DockTabStack.tsx')).toContain("artifact: 'canvas:docking.newTab.artifact'")
  })
})
