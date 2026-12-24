// Board and map descriptions stay editable from the window title's More controls — Phase 15 (REQ-001, REQ-021, REQ-024).
// Test Plans: panel-consistency §4.5.1 and §4.5.4, window-top-declutter §4.6.
// The Window Top Declutter Frontend Build Spec §4, C-7 moves the description out of the inline title.
// Each case opens a real board or map created by the fixture's CLI and answers the
// real native title menu at its popup boundary. The pane and description editor use pointer and keyboard input.

import { expect } from '@playwright/test'
import { test, chooseNativeMenu } from './fixtures/board-test'
import { test as mapTest } from './fixtures/map-test'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { chooseMapControl } from './fixtures/map-app'
import { panelTitle, windowTab } from './fixtures/window-tabs'

const LONG = 'Mapping out the work to be done on the blog, section by section, before the v5.10 rewrite goes to review.'

test('T-E-054 the board description can be edited and cleared from More controls', async ({ boardFixture: f }) => {
  const original = 'Mapping out the work to be done on the blog.'
  await f.create('Blog Outline Map Update', ['--description', original])
  await f.showPanel()
  const title = panelTitle(f.boardPanel())
  const more = title.getByRole('button', { name: 'More controls', exact: true })
  const editor = f.page.getByRole('dialog', { name: 'Description', exact: true })
  const input = editor.getByRole('textbox', { name: 'Description' })
  const open = async (label: string) => {
    await expect(title.locator('[data-title-overflow-only] button').filter({ hasText: label })).toHaveCount(1)
    await chooseNativeMenu(f, label)
    await more.click()
    await expect(input).toBeFocused()
  }

  await open('Edit description')
  await expect(input).toHaveValue(original)
  await input.fill('Rewritten purpose')
  await input.press('Enter')
  await expect(editor).toHaveCount(0)
  await open('Edit description')
  await expect(input).toHaveValue('Rewritten purpose')
  await input.fill('')
  await input.press('Enter')
  await expect(editor).toHaveCount(0)
  await open('Add description')
  await expect(input).toHaveValue('')
})

test('T-E-055 the narrow title keeps the board name and its menu opens the full description', async ({ boardFixture: f }) => {
  const name = 'A very long board name for the title overflow test with more content'
  await f.create(name, ['--description', LONG])
  const { nodeId, panelId } = await f.showPanel()
  const title = panelTitle(f.boardPanel())
  const identity = windowTab(f.page, panelId)
  const originalSize = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.size, nodeId)
  const resize = (width: number) => f.page.evaluate(({ id, size }) => window.__cateE2E!.resizeNode(id, size),
    { id: nodeId, size: { width, height: originalSize.height } })
  const visibleNameWidth = () => identity.getByText(name, { exact: true }).evaluate(element => element.getBoundingClientRect().width)
  const more = title.getByRole('button', { name: 'More controls', exact: true })
  const editor = f.page.getByRole('dialog', { name: 'Description', exact: true })

  await resize(850)
  await expect(title.getByRole('button', { name: 'Board settings', exact: true })).toBeVisible()
  await expect(title.getByRole('button', { name: 'Search cards', exact: true })).toBeVisible()
  const wide = await visibleNameWidth()
  await resize(430)
  await expect.poll(visibleNameWidth).toBeGreaterThan(0)
  await expect.poll(visibleNameWidth).toBeLessThan(wide)
  await expect(identity).toContainText(name)
  await expect(title.locator('[data-owner-dot]')).toBeVisible()
  await chooseNativeMenu(f, 'Edit description')
  await more.click()
  await expect(editor.getByRole('textbox')).toHaveValue(LONG)
  await editor.getByRole('textbox').press('Escape')
  await expect(editor).toHaveCount(0)
})

mapTest('T-E-056 the map description is available from More controls at the root and returns after going Back', async ({ mapFixture: f }) => {
  const map = await f.create('Outline', ['--description', 'Outline of blog post.'])
  await f.add(map.id, 'Section')
  await f.showPanel()
  const input = f.page.getByRole('dialog', { name: 'Description', exact: true }).getByRole('textbox')
  await chooseMapControl(f, 'Edit description')
  await expect(input).toHaveValue('Outline of blog post.')
  await input.fill('Final outline')
  await input.press('Enter')
  await expect(input).toHaveCount(0)

  await f.mapPanel().locator('[data-node-face]').filter({ hasText: 'Section' }).dblclick()
  const title = panelTitle(f.mapPanel())
  const more = title.getByRole('button', { name: 'More controls', exact: true })
  await answerNativeMenus(f.app)
  const openMenu = async () => {
    await more.click()
    return (await menusShown(f.app)).at(-1) ?? []
  }
  const select = async (items: Awaited<ReturnType<typeof openMenu>>, label: string) => {
    const item = items.find(candidate => candidate.label === label)
    expect(item?.id).toBeDefined()
    await pickNextMenuItem(f.app, item!.id!)
    await more.click()
  }
  const drilled = await openMenu()
  const labels = drilled.map(item => item.label)
  expect(labels).toContain('Back')
  expect(labels).not.toContain('Edit description')
  expect(labels).not.toContain('Add description')
  await select(drilled, 'Back')
  await select(await openMenu(), 'Edit description')
  await expect(input).toHaveValue('Final outline')
})
