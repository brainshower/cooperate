// Map manipulation — the section sibling composer, click and right-click on a node, and drag (indent, body drop, refused self and descendant drops, edge auto-scroll) — Phase 5B.2 (REQ-025, REQ-026, REQ-027)
// Test Plan: map-panel §4.2.16, §4.2.17, §4.2.18
// One app per test (mapFixture, closed after the test so a failure keeps its evidence) with the
// seeded map of fixtures/map-app.ts `tree()`. Drags are real Playwright mouse input, which
// Chromium turns into HTML5 drag events; `start()` presses on a face and nudges it to begin one.
// What a drop wrote is read back from the map's files (fixtures/map.ts `readMapFiles`).

import { test, expect } from './fixtures/map-test'
import { tree, face, level } from './fixtures/map-app'
import { readMapFiles } from './fixtures/map'
import type { MapFixture } from './fixtures/map-app'
import type { Locator } from '@playwright/test'

test('T-E-5B.2.25 the section-header + opens its composer as its own column, and Escape on the panel cancels it', async ({ mapFixture: f }) => {
  const { folder } = await tree(f)
  // The top band is a row of [data-map-column]s; a section's sibling composer is one more,
  // marked [data-map-composer-column], while other composers sit in a [data-map-composer-row]
  // inside a column (MapView.tsx:640-732).
  const columns = f.mapPanel().locator('[data-map-columns] > [data-map-column]')
  const beforeCount = await columns.count()
  const beforeFiles = await readMapFiles(folder)
  await face(f, 'Alpha').getByRole('button', { name: 'Add a sibling of Alpha' }).click()
  await expect(columns).toHaveCount(beforeCount + 1)
  const composer = f.mapPanel().getByRole('textbox', { name: 'New node title' })
  expect(await composer.evaluate(input => {
    const column = input.closest('[data-map-column]')!
    return {
      ownColumn: column.hasAttribute('data-map-composer-column'),
      previous: column.previousElementSibling?.querySelector('[data-node-title]')?.textContent,
      inline: !!input.closest('[data-map-composer-row]'),
    }
  })).toEqual({ ownColumn: true, previous: 'Alpha', inline: false })
  await f.mapPanel().focus()
  await f.mapPanel().press('Escape')
  await expect(composer).toHaveCount(0)
  await expect(columns).toHaveCount(beforeCount)
  expect(await readMapFiles(folder)).toEqual(beforeFiles)
})

// A token's computed color, read from a probe beside the element so scoped tokens resolve too.
async function tokenColor(element: Locator, token: string) {
  return element.evaluate((el, name) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    el.parentElement!.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, token)
}

async function start(f: MapFixture, title: string) {
  const b = (await face(f, title).boundingBox())!
  await f.page.mouse.move(b.x + 60, b.y + b.height / 2)
  await f.page.mouse.down()
  await f.page.mouse.move(b.x + 70, b.y + b.height / 2 + 5, { steps: 5 })
}

test('T-E-5B.2.11 click opens details and right click opens context menu', async ({
  mapFixture: f,
}) => {
  await tree(f)
  await face(f, 'Beta').click()
  await expect(
    f.page.getByRole('complementary', { name: 'Node details' }),
  ).toBeVisible()
  await f.mapPanel().getByRole('button', { name: 'Close node details' }).click()
  await face(f, 'Beta').click({ button: 'right' })
  await expect(f.page.getByRole('menu')).toBeVisible()
  await expect(
    f.page.getByRole('complementary', { name: 'Node details' }),
  ).toHaveCount(0)
  await expect(f.page.getByRole('menuitem')).toHaveText([
    'Open↵',
    'Drill into node',
    'Add a sibling below',
    'Add a child',
    'Move to…',
    'Archive',
  ])
})

test('T-E-5B.2.12 in one gap the pointer\'s horizontal position sets the insertion line\'s indent and the parent the node lands under', async ({
  mapFixture: f,
}) => {
  const { folder } = await tree(f)
  await level(f, 3)
  const before = await readMapFiles(folder)
  // A row is [data-drop-gap] then [data-map-drag-face] holding the face (MapView.tsx:653-682):
  // the gap above Gamma is its drag wrapper's preceding sibling.
  const gap = face(f, 'Gamma').locator(
    'xpath=../preceding-sibling::*[@data-drop-gap]',
  )
  const pointInGap = (offset: number) => gap.evaluate((element: HTMLElement, offset) => {
    const box = element.getBoundingClientRect()
    return { x: box.left + offset * box.width / element.offsetWidth, y: box.top + box.height / 2 }
  }, offset)
  await start(f, 'Loose')
  const leftTarget = await pointInGap(5)
  await f.page.mouse.move(leftTarget.x, leftTarget.y, { steps: 12 })
  await f.page.mouse.move(leftTarget.x + 1, leftTarget.y)
  const line = f.mapPanel().locator('[data-drop-indicator]')
  await expect(line).toHaveAttribute('data-landing-parent', 'nod_000001')
  const left = await line.evaluate((el) => getComputedStyle(el).marginLeft)
  // The indicator changes the gap's geometry as the pointer enters it.
  const rightTarget = await pointInGap(65)
  await f.page.mouse.move(rightTarget.x, rightTarget.y)
  await f.page.mouse.move(rightTarget.x + 1, rightTarget.y)
  await expect(line).toHaveAttribute('data-landing-parent', 'nod_000002')
  expect(
    parseFloat(await line.evaluate((el) => getComputedStyle(el).marginLeft)),
  ).toBeGreaterThan(parseFloat(left))
  await f.page.mouse.up()
  await expect
    .poll(
      async () =>
        (await readMapFiles(folder)).nodes.find(
          (n) => n.frontmatter.id === 'nod_000009',
        )!.frontmatter.parent,
    )
    .toBe('nod_000002')
  const after = await readMapFiles(folder)
  const movedOrder = String(
    after.nodes.find((n) => n.frontmatter.id === 'nod_000009')!.frontmatter
      .order,
  )
  const nextOrder = String(
    after.nodes.find((n) => n.frontmatter.id === 'nod_000003')!.frontmatter
      .order,
  )
  expect(
    movedOrder < nextOrder,
    'Dropping before the first child prepends it',
  ).toBe(true)
  expect(
    after.nodes
      .filter(
        (n) =>
          before.nodes.find((b) => b.frontmatter.id === n.frontmatter.id)!
            .raw !== n.raw,
      )
      .map((n) => n.frontmatter.id),
  ).toEqual(['nod_000009'])
  // A drop on a face's body (not a gap) reparents into it: no insertion line, the face is lit.
  await start(f, 'Loose')
  const target = (await face(f, 'Other').boundingBox())!
  await f.page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {
    steps: 12,
  })
  await f.page.mouse.move(target.x + target.width / 2 + 1, target.y + target.height / 2)
  await expect(line).toHaveCount(0)
  // The face's "drop into" state has no attribute; it is drawn as a --panel-map border
  // (NodeFace.tsx:20), rgb(167, 139, 202) in the default theme.
  await expect(face(f, 'Other')).toHaveCSS('border-left-color', 'rgb(167, 139, 202)')
  await f.page.mouse.up()
  await expect
    .poll(
      async () =>
        (await readMapFiles(folder)).nodes.find(
          (n) => n.frontmatter.id === 'nod_000009',
        )!.frontmatter.parent,
    )
    .toBe('nod_000006')
  const bodyDrop = await readMapFiles(folder)
  expect(
    bodyDrop.nodes
      .filter(
        (n) =>
          after.nodes.find((b) => b.frontmatter.id === n.frontmatter.id)!
            .raw !== n.raw,
      )
      .map((n) => n.frontmatter.id),
  ).toEqual(['nod_000009'])
})

for (const [kind, target] of [['itself', 'Alpha'], ['its own child', 'Beta']] as const) {
  test(`T-E-5B.2.13 dragging Alpha over ${kind} draws no indicator and refuses the drop`, async ({
    mapFixture: f,
  }) => {
    const { folder } = await tree(f)
    const before = await readMapFiles(folder)
    // The drop effect the panel sets has no visible form, so the test records it. The map's
    // dragover handler is a React capture handler (MapView.tsx:636) that stops propagation
    // (:239), so the native event ends at React's capture listener on #root (main.tsx:89) and
    // never reaches the target or the window. A capture listener added to #root now runs right
    // after React's (same node, registration order) and reads the value the map just set.
    await f.page.evaluate(() =>
      document.getElementById('root')!.addEventListener(
        'dragover',
        (event) => {
          document.documentElement.dataset.observedDropEffect =
            event.dataTransfer?.dropEffect
        },
        true,
      ),
    )
    await start(f, 'Alpha')
    const b = (await face(f, target).boundingBox())!
    await f.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
    await f.page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2)
    // A refused target is drawn with an --activity-orange border (NodeFace.tsx:20); an
    // accepted one would be lit --panel-map, and a node target draws no insertion line.
    await expect(face(f, target)).toHaveCSS(
      'border-left-color',
      await tokenColor(face(f, target), '--activity-orange'),
    )
    await expect(f.page.locator('html')).toHaveAttribute(
      'data-observed-drop-effect',
      'none',
    )
    await expect(f.mapPanel().locator('[data-drop-indicator]')).toHaveCount(0)
    await f.page.mouse.up()
    expect(await readMapFiles(folder)).toEqual(before)
  })
}

test('T-E-5B.2.14 dragging near panel edge auto-scrolls', async ({
  mapFixture: f,
}) => {
  await tree(f, true)
  const scroll = f.mapPanel().locator('[data-map-scroll]')
  const b = (await scroll.boundingBox())!
  await start(f, 'Beta')
  // The panel scrolls within 36 px of an edge (useBoardAutoScroll.ts:24); Chromium's own drag
  // auto-scroll acts only within about 20 px. Holding 30 px in from the bottom-right corner
  // leaves the scrolling to the panel, on both axes.
  await f.page.mouse.move(b.x + b.width - 30, b.y + b.height - 30, { steps: 20 })
  await f.page.mouse.move(b.x + b.width - 31, b.y + b.height - 30)
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(40)
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(40)
  await f.page.keyboard.press('Escape')
  await f.page.mouse.up()
})
