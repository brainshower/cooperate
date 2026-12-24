// Pi Agent Panel — agent opens reuse a panel that is already open — Phase 9.2 (REQ-035)
// Test Plan: pi-agent-panel §4.2.9
// The context fixture's terminal runs `cooperate editor/map/board open` on a resource that
// is already open, first on the canvas and then once it is detached, and checks the
// same panel is reused (one panel of the type, the same id) and its tab pulses, on the
// canvas and in the detached window. The
// lookup rules are unit-tested (resourceOpen.test.tsx, filePanelLookup.test.ts).

import { dockPanelTestId } from './fixtures/window-tabs'
import { expect, test } from '@playwright/test'
import { launchContextFixture, openFile, detachToWindow, type ContextFixture } from './fixtures/context-app'
import { runCate } from './fixtures/workspace-cli-terminal'
import type { Page } from 'playwright'

// Marks a tab with data-reuse-pulse when the reuse highlight animates it.
async function watchTabPulse(page: Page) {
  await page.evaluate(() => {
    const original = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const element = this as HTMLElement
      if (element.dataset.dockPanelId && JSON.stringify(args[0]).includes('boxShadow')) element.dataset.reusePulse = 'yes'
      return original.apply(this, args)
    }
  })
}

let f: ContextFixture

test.beforeEach(async () => {
  f = await launchContextFixture()
})

test.afterEach(async () => { await f?.close() })

test('T-E-038 agent opens reuse a document in the canvas and its detached window', {
  annotation: [
    { type: 'requirement', description: 'REQ-035: When an agent opens a document already hosted on the canvas or in a detached window, the system shall reuse the existing panel and pulse its tab.' },
    { type: 'requirement', description: 'REQ-035: When an agent opens an already hosted Markdown document with preview and outline requested, the system shall apply those options to the existing panel.' },
  ],
}, async () => {
  const file = f.file('reuse.md', '# One\n\nSecond line\n')
  const { panelId } = await openFile(f.page, file, { x: 350, y: 180 })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(p => p.panelId === id), panelId)).toBe(true)
  const open = async (...options: string[]) => JSON.parse(await runCate(f.page, f.terminal, 'editor', 'open', 'reuse.md', ...options, '--json')) as { panelId: string }

  await test.step('an open on the canvas reuses the document, pulses its tab and applies preview and outline', async () => {
    await watchTabPulse(f.page)
    const tab = f.page.getByTestId(dockPanelTestId(panelId))
    await expect(tab).not.toHaveAttribute('data-reuse-pulse', 'yes')
    expect((await open('--preview', '--outline')).panelId).toBe(panelId)
    await expect(tab).toHaveAttribute('data-reuse-pulse', 'yes')
    const host = f.page.getByTestId(`panel-host-${panelId}`)
    const preview = host.getByTestId('markdown-preview')
    await expect(preview).toBeVisible()
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)).not.toBeNull()
    const outlineId = await f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)
    await tab.evaluate(element => element.removeAttribute('data-reuse-pulse'))
    expect((await open('--outline')).panelId).toBe(panelId)
    await expect(tab).toHaveAttribute('data-reuse-pulse', 'yes')
    expect(await f.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), panelId)).toBe(outlineId)
    expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))).toStrictEqual([panelId])
  })

  await test.step('an open after detaching reuses the document in its own window', async () => {
    const detached = await detachToWindow(f.app, f.page, panelId)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(p => p.panelId === id && p.ownerWindowType === 'dock'), panelId)).toBe(true)
    await watchTabPulse(detached)
    const tab = detached.getByTestId(dockPanelTestId(panelId))
    await expect(tab).not.toHaveAttribute('data-reuse-pulse', 'yes')
    expect((await open()).panelId).toBe(panelId)
    await expect(tab).toHaveAttribute('data-reuse-pulse', 'yes')
    await expect(detached.getByTestId('panel-host-' + String(panelId))).toBeVisible()
    expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))).toStrictEqual([])
  })
})

const resourceCases = [
  {
    resource: 'map',
    panelType: 'map',
    async arrange(fixture: ContextFixture) {
      const map = await fixture.showMap([], 'Reuse map')
      return { panelId: map.panelId, args: ['map', 'open', '--path', map.folder] }
    },
  },
  {
    resource: 'board',
    panelType: 'kanban',
    async arrange(fixture: ContextFixture) {
      const board = await fixture.create('Reuse board')
      const panel = await fixture.showPanel()
      return { panelId: panel.panelId, args: ['board', 'open', board.path] }
    },
  },
] as const

for (const { resource, panelType, arrange } of resourceCases) {
  test(`T-E-039 agent opens reuse the existing ${resource} on the canvas and in its detached window`, {
    annotation: { type: 'requirement', description: 'REQ-035: When an agent opens a resource already hosted on the canvas or in a detached window, the system shall reuse the existing panel and pulse its tab.' },
  }, async () => {
    const { panelId, args } = await arrange(f)

    await test.step(`opening the ${resource} reuses the canvas panel and pulses its tab`, async () => {
      await watchTabPulse(f.page)
      const tab = f.page.getByTestId(dockPanelTestId(panelId))
      await expect(tab).toHaveCount(1)
      await expect(tab).not.toHaveAttribute('data-reuse-pulse', 'yes')
      await runCate(f.page, f.terminal, ...args)
      await expect(tab).toHaveAttribute('data-reuse-pulse', 'yes')
      expect(await f.page.evaluate(type => window.__cateE2E!.panelIdsOfType(type), panelType)).toStrictEqual([panelId])
    })

    await test.step(`opening the ${resource} after detaching reuses its own window and pulses its tab`, async () => {
      const detached = await detachToWindow(f.app, f.page, panelId)
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(p => p.panelId === id && p.ownerWindowType === 'dock'), panelId)).toBe(true)
      await watchTabPulse(detached)
      const tab = detached.getByTestId(dockPanelTestId(panelId))
      await expect(tab).toHaveCount(1)
      await expect(tab).not.toHaveAttribute('data-reuse-pulse', 'yes')
      await runCate(f.page, f.terminal, ...args)
      await expect(tab).toHaveAttribute('data-reuse-pulse', 'yes')
      expect(await f.page.evaluate(type => window.__cateE2E!.panelIdsOfType(type), panelType)).toStrictEqual([])
    })
  })
}
