// Map creation and pane themes — every first creation path, and on a map the body Save and comment delete in the node pane and the dead-owner release picker, in four themes — Phase 5B (REQ-025, REQ-028, REQ-029, REQ-052)
// Test Plan: map-panel §4.2.16, §4.1.9, §4.1.10, §4.3.7
// The map's side of board-pane-themes.spec.ts (T-E-5B.1.18, .19, T-E-5B.3.13): T-E-5B.1.20
// and T-E-5B.3.14 are one test per theme; T-E-5B.2.26 is REQ-025 AC 6, every first creation path.
// The map fixture (fixtures/map-test.ts), one app per test with the actor terminal "Map Owner";
// each test makes its own map. Parents and bodies are checked on disk (readMapFiles); "reopen"
// closes the map window and opens the map again from its folder. Screenshots per theme go to the
// test's output folder (local evidence only). The release's dead-owner branch is reached by
// replacing the main process's map:op handler (fault injection); the owner's respawn itself is
// unit-tested (release tests).

import path from 'node:path'
import { test, expect } from './fixtures/map-test'
import { face, level, reopen, type MapFixture } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'
import { runCate } from './fixtures/workspace-cli-terminal'
const themes = ['dark-cold', 'dark-warm', 'clay-light', 'one-light']

/** A map with one node carrying two agent comments, shown in its panel. */
async function commentedNode(f: MapFixture) {
  const map = await f.create('Theme map'), folder = path.join(f.workspace, map.path)
  const node = await f.add(map.id, 'Commented node')
  await runCate(f.page, f.terminal, 'map', 'comment', node.id, 'Agent comment one')
  await runCate(f.page, f.terminal, 'map', 'comment', node.id, 'Agent comment two')
  await f.showPanel()
  return { map, node, folder }
}

/** Types a title into the open composer and commits it, closing the composer. */
async function commitTitle(f: MapFixture, title: string) {
  await test.step(`the person names the new node ${title}`, async () => {
    const composer = f.mapPanel().getByRole('textbox', { name: 'New node title' })
    await composer.fill(title)
    await composer.press('ControlOrMeta+Enter')
  }, { box: true })
}

test('T-E-5B.2.26 every first creation path on an empty map makes its node under the parent the path implies', async ({ mapFixture: f }) => {
  const map = await f.create('Creation map'), folder = path.join(f.workspace, map.path)
  await f.showPanel()
  const panel = f.mapPanel()

  await test.step('the empty map says so and offers no add control in its header', async () => {
    await expect(panel.locator('[data-empty-map]')).toContainText('No nodes yet')
    await expect(panel.locator('header button[aria-label="Add child to map"]')).toHaveCount(0)
  })

  await test.step('Add the first node makes a level-1 node and keeps the composer open for the next', async () => {
    await panel.getByRole('button', { name: 'Add the first node' }).click()
    const composer = panel.getByRole('textbox', { name: 'New node title' })
    await composer.fill('L1')
    await composer.press('Enter')
    await expect(face(f, 'L1')).toBeVisible()
    await expect(composer).toBeVisible()
    await composer.press('Escape')
  })

  await test.step('a level-1 sibling and a first child at level 2', async () => {
    await panel.getByRole('button', { name: 'Add a sibling of L1', exact: true }).click()
    await commitTitle(f, 'L1 sibling')
    await expect(face(f, 'L1 sibling')).toBeVisible()
    await panel.getByRole('button', { name: 'Add a child to L1', exact: true }).click()
    await commitTitle(f, 'L2')
    await expect(face(f, 'L2')).toBeVisible()
  })

  await test.step('a first child at level 3', async () => {
    await level(f, 3)
    await panel.getByRole('button', { name: 'Add a child to L2', exact: true }).click()
    await commitTitle(f, 'L3')
    await expect(face(f, 'L3')).toBeVisible()
  })

  await test.step('siblings at levels 2 and 3', async () => {
    await face(f, 'L2').hover()
    await panel.getByRole('button', { name: 'Add a sibling of L2', exact: true }).click()
    await commitTitle(f, 'L2 sibling')
    await expect(face(f, 'L2 sibling')).toBeVisible()
    await face(f, 'L3').hover()
    await panel.getByRole('button', { name: 'Add a sibling of L3', exact: true }).click()
    await commitTitle(f, 'L3 sibling')
    await expect(face(f, 'L3 sibling')).toBeVisible()
  })

  await test.step('each node\'s parent on disk is the one its path implies', async () => {
    const disk = await readMapFiles(folder)
    const parentOf = (title: string) => disk.nodes.find(n => n.frontmatter.title === title)?.frontmatter.parent
    const idOf = (title: string) => disk.nodes.find(n => n.frontmatter.title === title)?.frontmatter.id
    expect(disk.nodes).toHaveLength(6)
    expect(parentOf('L1')).toBeNull()
    expect(parentOf('L1 sibling')).toBeNull()
    expect(parentOf('L2')).toBe(idOf('L1'))
    expect(parentOf('L2 sibling')).toBe(idOf('L1'))
    expect(parentOf('L3')).toBe(idOf('L2'))
    expect(parentOf('L3 sibling')).toBe(idOf('L2'))
  })
})

for (const theme of themes) {
  test(`T-E-5B.1.20 a map node's body saved with Save is on disk and shows after the map is reopened in ${theme}`, async ({ mapFixture: f }, info) => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const { map, node, folder } = await commentedNode(f)
    const linked = await f.add(map.id, 'Linked node')
    await runCate(f.page, f.terminal, 'map', 'link', node.id, linked.id, '--note', 'Related note')
    const panel = f.mapPanel()
    await face(f, 'Commented node').click()

    await test.step('the pane shows the Created line and no timing, and the comments and related headings sit outside the change marks', async () => {
      await expect(panel.locator('[data-created-line]')).toContainText(/Created (Today|Yesterday)/)
      await expect(panel.getByRole('button', { name: 'Show timing' })).toHaveCount(0)
      await expect(panel.getByRole('region', { name: 'Comments', exact: true }).locator('h3')).toHaveText('COMMENTS (2)')
      await expect(panel.getByRole('region', { name: 'Related', exact: true }).locator('h3')).toHaveText('RELATED (1)')
      await expect(panel.locator('[data-changed-section="comments"] h3')).toHaveCount(0)
      await expect(panel.locator('[data-changed-section="related"] h3')).toHaveCount(0)
    })

    await test.step('Save writes the body to the node file', async () => {
      await panel.locator('[data-body-preview]').click()
      await panel.getByRole('textbox', { name: 'Description', exact: true }).fill(`Saved ${theme}`)
      await panel.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded()
      await panel.screenshot({ path: info.outputPath(`pane-${theme}.png`) })
      await panel.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(async () => (await readMapFiles(folder)).nodes.find(n => n.frontmatter.id === node.id)?.body).toContain(`Saved ${theme}`)
    })

    await test.step('the saved body shows after the map is reopened', async () => {
      await reopen(f, folder)
      await face(f, 'Commented node').click()
      await expect(f.mapPanel().locator('[data-body-preview]')).toContainText(`Saved ${theme}`)
    })
  })
}

test('T-E-5B.1.21 the person deletes an agent\'s comment on a map node from its × and it stays deleted after the map is reopened', async ({ mapFixture: f }) => {
  const { folder } = await commentedNode(f)
  const panel = f.mapPanel()
  await face(f, 'Commented node').click()
  await expect(panel.locator('[data-comment-index]')).toHaveCount(2)
  await panel.getByRole('button', { name: /Delete comment by/ }).first().click()
  await expect(panel.locator('[data-comment-index]')).toHaveCount(1)
  await expect(panel.locator('[data-comment-index]')).toContainText('Agent comment two')
  await expect.poll(async () => (await readMapFiles(folder)).history.some(row => row.action === 'comment-removed')).toBe(true)
  await reopen(f, folder)
  await face(f, 'Commented node').click()
  const comments = f.mapPanel().locator('[data-comment-index]')
  await expect(comments).toHaveCount(1)
  await expect(comments).toContainText('Agent comment two')
  await expect(comments).not.toContainText('Agent comment one')
})

for (const theme of themes) {
  test(`T-E-5B.3.14 a map release whose owner is gone asks for a replacement owner with its copy and defaults in ${theme}`, async ({ mapFixture: f }, info) => {
    await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    await commentedNode(f)
    const panel = f.mapPanel()
    // Release is offered by the map's changes strip once the person has changed something: they save a body edit.
    await face(f, 'Commented node').click()
    await panel.locator('[data-body-preview]').click()
    await panel.getByRole('textbox', { name: 'Description', exact: true }).fill(`Changed for release in ${theme}`)
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Release', exact: true })).toBeVisible()
    const owner = f.page.getByRole('form', { name: 'Choose release owner' })

    await test.step('a normal release shows no owner picker', async () => {
      // Isolated IPC fault injection drives the rare dead-owner branch; backend owner
      // resumability and respawn invariants are covered by nodes/release tests.
      // The stub counts the release it answers, so the check below runs after the answer arrived.
      await f.app.evaluate(({ ipcMain }, surface) => {
        const counter = globalThis as { releasesAnswered?: number }
        counter.releasesAnswered = 0
        ipcMain.removeHandler(`${surface}:op`)
        ipcMain.handle(`${surface}:op`, (_event, request: { operation?: string }) => {
          counter.releasesAnswered = (counter.releasesAnswered ?? 0) + Number(request?.operation === 'release')
          return { ok: true }
        })
      }, 'map')
      await panel.getByRole('button', { name: 'Release', exact: true }).click()
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await expect.poll(() => f.app.evaluate(() => (globalThis as { releasesAnswered?: number }).releasesAnswered)).toBe(1)
      await expect(owner).toHaveCount(0)
    })

    await test.step('with owner-required, Choose release owner explains, is filled in and can be sent', async () => {
      await f.app.evaluate(({ ipcMain }, surface) => {
        ipcMain.removeHandler(`${surface}:op`)
        ipcMain.handle(`${surface}:op`, () => ({ ok: false, code: 'owner-required', message: 'Previous owner unavailable' }))
        ipcMain.removeHandler('team:spawnOptions')
        ipcMain.handle('team:spawnOptions', () => ({ roles: [{ name: 'Researcher', host: 'pi', model: 'test/default' }], models: [{ provider: 'test', id: 'default', label: 'Default model' }], defaultModel: 'test/default' }))
      }, 'map')
      await panel.getByRole('button', { name: 'Release', exact: true }).click()
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(owner).toContainText("This map's previous owner is no longer running")
      await expect(owner.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
      await expect(owner.getByRole('combobox', { name: 'Owner role' })).toHaveValue('Researcher')
      await expect(owner.getByRole('combobox', { name: 'Owner model' })).toHaveValue('test/default')
      await owner.screenshot({ path: info.outputPath(`owner-${theme}.png`) })
    })
  })
}
