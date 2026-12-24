// NO-TRACE: regression for old workspaces reopening a movable Outline beside or apart from its editor.
// A saved tabs-only workspace exercises the real loader before the first editor render.
import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ProjectWorkspaceFile } from '../src/shared/types'
import { launchSavedWindow } from './fixtures/window-tabs'

for (const placement of ['split', 'separate'] as const) {
  test(`AUX-outline-restore-${placement} a legacy ${placement} outline reopens inside its editor`, async () => {
    const saved = await launchSavedWindow('editor', { type: 'editor', title: 'Guide.md', filePath: 'Guide.md' }, async directory => {
      await writeFile(path.join(directory, '..', 'Guide.md'), '# Guide\n\n## Getting started\n')
      const file = path.join(directory, 'workspace.json')
      const layout: ProjectWorkspaceFile = JSON.parse(await readFile(file, 'utf8'))
      layout.panels!.legacy = { type: 'outline', title: 'Outline', sourceEditorPanelId: 'editor' }
      const zones = layout.dockState!.zones
      const outline = { type: 'tabs' as const, id: 'old', panelIds: ['legacy'], activeIndex: 0 }
      Object.assign(zones, placement === 'split' ? {
        center: { ...zones.center, layout: { type: 'split', id: 'pair', direction: 'horizontal', children: [zones.center.layout!, outline], ratios: [0.75, 0.25] } },
      } : { right: { position: 'right', visible: true, size: 300, layout: outline } })
      await writeFile(file, JSON.stringify(layout))
    })
    try {
      const editor = saved.page.locator('[data-panel-host="editor"]')
      const outline = editor.locator('[data-editor-outline]')
      await expect(outline.getByRole('button', { name: 'Getting started' })).toBeVisible()
      await expect(saved.page.locator('[data-dock-panel-id="legacy"]')).toHaveCount(0)
      expect(await saved.page.evaluate(() => window.__cateE2E!.panelExists('legacy'))).toBe(false)
      await outline.getByRole('button', { name: 'Getting started' }).click()
      await expect.poll(() => saved.page.evaluate(() => window.__cateE2E!.editorPosition('editor'))).toEqual({ line: 3, column: 1 })
    } finally {
      await saved.close()
    }
  })
}
