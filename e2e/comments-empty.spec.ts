// Board and map detail pane — deleting the last comment leaves an empty Comments section with no accent box — Phase 5B (REQ-028)
// Test Plan: map-panel §4.1.9
// Regression for commit d642d6e6 (an empty comment list still drew its changed-section accent box): REQ-028 AC 8
// (a section with nothing in it draws no accent box) and AC 10 (deleting a comment). One test per panel, each on
// its own fixture app, in the default theme: the person posts two comments from the composer and deletes both
// from their ×, then the page reloads. Screenshots go to the test's output folder (local evidence only).
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { launchBoardFixture, readBoardFolder } from './fixtures/board'
import { launchMapFixture } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'

/** What differs between the board and the map: the case ID, launch, the panel's name and type, the item's face, and its file on disk. */
const panels = {
  map: {
    caseId: 'T-E-5B.1.23', launch: launchMapFixture, region: 'Map', panelType: 'map',
    face: (id: string) => `[data-node-face][data-node-id="${id}"]`,
    async disk(folder: string, id: string) {
      const data = await readMapFiles(folder)
      // A missing node reads as '' so the poll keeps polling instead of throwing.
      return { text: data.nodes.find(node => node.frontmatter.id === id)?.raw ?? '', history: data.history }
    },
  },
  board: {
    caseId: 'T-E-5B.1.22', launch: launchBoardFixture, region: 'Board', panelType: 'kanban',
    face: (id: string) => `[data-card-id="${id}"]`,
    async disk(folder: string, id: string) {
      const data = readBoardFolder(folder)
      return { text: data.cards.find(card => card.fields.id === id)?.text ?? '', history: data.history }
    },
  },
} as const

let close: (() => Promise<void>) | undefined

test.afterEach(async () => {
  await close?.()
  close = undefined
})

for (const kind of ['map', 'board'] as const) {
  // Playwright requires an object pattern for its fixture argument.
  // eslint-disable-next-line no-empty-pattern, e2e/case-id -- the case ID comes from the per-panel config (T-E-5B.1.22 board, T-E-5B.1.23 map)
  test(`${panels[kind].caseId} the person deletes the last comment and the empty Comments section shows no accent box, also after a reload`, async ({}, info) => {
    const kindOf = panels[kind]
    const f = await kindOf.launch()
    close = f.close
    const record = await f.create('Empty comments regression')
    const item = await f.add(record.id, 'Comment deletion')
    const folder = path.join(f.workspace, record.path)
    await f.showPanel()
    const panel = f.page.getByRole('region', { name: kindOf.region, exact: true })
    const face = panel.locator(kindOf.face(item.id))
    await face.click()
    const section = panel.locator('section[aria-label="Comments"]')
    const pane = panel.locator('aside')
    /** The empty state: the heading alone in its section, the composer still there, the pane still marked changed. */
    async function expectEmpty() {
      await expect(section.locator('h3')).toHaveText('COMMENTS (0)')
      await expect(section.locator('[data-comment-index], [data-changed-section]')).toHaveCount(0)
      await expect(section.locator(':scope > *')).toHaveCount(1)
      await expect(panel.getByRole('textbox', { name: 'Comment', exact: true })).toBeVisible()
      await expect(pane).toHaveAttribute('data-handoff-accent', 'true')
    }

    await test.step('the person posts two comments and deletes the first', async () => {
      for (const text of ['First comment', 'Remaining comment']) {
        await panel.getByRole('textbox', { name: 'Comment', exact: true }).fill(text)
        await panel.getByRole('button', { name: 'Post', exact: true }).click()
        await expect(section).toContainText(text)
      }
      await section.getByRole('button', { name: /Delete comment by/ }).first().click()
      await expect(section.locator('[data-comment-index]')).toHaveCount(1)
      await expect(section.locator('[data-changed-section="comments"]')).toContainText('Remaining comment')
      await expect.poll(async () => (await kindOf.disk(folder, item.id)).text).not.toContain('First comment')
      await section.scrollIntoViewIfNeeded()
      await pane.screenshot({ path: info.outputPath('remaining.png') })
    })

    await test.step('deleting the last leaves an empty section', async () => {
      await section.getByRole('button', { name: /Delete comment by/ }).click()
      await expectEmpty()
      await expect.poll(async () => (await kindOf.disk(folder, item.id)).text).not.toContain('Remaining comment')
      await expect.poll(async () => (await kindOf.disk(folder, item.id)).history.filter(event => event.action === 'comment-removed').length).toBe(2)
      await pane.screenshot({ path: info.outputPath('empty.png') })
    })

    await test.step('after a reload the section is still empty', async () => {
      // Reload only once the window is in the saved workspace, so the reload restores it.
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelTypes())).toContain(kindOf.panelType)
      await expect.poll(() => f.page.evaluate(async root => {
        const state = await window.electronAPI.projectStateLoad(root)
        return Object.values(state?.workspace.panels ?? {}).map(panel => panel.type)
      }, f.workspace), { timeout: 6_000 }).toContain(kindOf.panelType)
      await f.page.reload()
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E?.panelTypes() ?? []), { timeout: 15_000 }).toContain(kindOf.panelType)
      await f.showPanel(); await face.click()
      await expectEmpty()
      await pane.screenshot({ path: info.outputPath('reload-empty.png') })
    })
  })
}
