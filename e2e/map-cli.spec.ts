// Map CLI — `cooperate map` in a real terminal creates a map and round-trips edits through its files — Phase 5B.2 (REQ-038)
// Test Plan: map-panel §4.2.21
// The map fixture (fixtures/map-test.ts), one app per test, with the actor terminal "Map Owner".
// Every verb runs in the app's terminal (runCate fails on a non-zero exit); file checks read
// the map folder on disk (readMapFiles). The first test saves a screenshot to its output folder
// (local evidence only).

import { panelTitle } from './fixtures/window-tabs'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { test, expect } from './fixtures/map-test'
import { readMapFiles } from './fixtures/map'
import { runCate } from './fixtures/workspace-cli-terminal'

test('T-E-5B.2.16 real terminal create produces map folder and Levels 2 panel', async ({
  mapFixture: f,
}, info) => {
  const map = await f.create('Readable claims')
  const folder = path.join(f.workspace, map.path)
  expect(existsSync(path.join(folder, 'map.yaml'))).toBe(true)
  expect((await readMapFiles(folder)).map).toMatchObject({
    id: map.id,
    owner: f.actor.id,
  })
  await f.showPanel()
  await expect(
    panelTitle(f.mapPanel()).locator('[aria-label="Levels"]')
      .getByRole('button', { name: '2', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await f.add(map.id, 'Stable identifiers preserve relationships')
  await expect(f.mapPanel().locator('[data-node-title]')).toHaveText(
    'Stable identifiers preserve relationships',
  )
  const screenshot = info.outputPath('first-cli-map.png')
  await f.page.screenshot({ path: screenshot })
  expect(existsSync(screenshot)).toBe(true)
  await info.attach('First real CLI map', {
    path: screenshot,
    contentType: 'image/png',
  })
})

test('T-E-5B.2.17 add move comment archive round-trip through actual files', async ({
  mapFixture: f,
}) => {
  const map = await f.create()
  const a = await f.add(map.id, 'Parent')
  const b = await f.add(map.id, 'Child')
  const folder = path.join(f.workspace, map.path)
  expect(
    (await readMapFiles(folder)).nodes.map((n) => n.frontmatter.title).sort(),
  ).toEqual(['Child', 'Parent'])
  await runCate(f.page, f.terminal, 'map', 'move', b.id, '--parent', a.id)
  expect(
    (await readMapFiles(folder)).nodes.find((n) => n.frontmatter.id === b.id)!
      .frontmatter.parent,
  ).toBe(a.id)
  await runCate(f.page, f.terminal, 'map', 'comment', b.id, 'Durable evidence')
  expect(
    (await readMapFiles(folder)).nodes.find((n) => n.frontmatter.id === b.id)!
      .body,
  ).toContain('Durable evidence')
  await runCate(f.page, f.terminal, 'map', 'archive', a.id)
  const disk = await readMapFiles(folder)
  expect(
    disk.nodes.find((n) => n.frontmatter.id === a.id)!.frontmatter.archived_at,
  ).toEqual(expect.any(String))
  expect(
    disk.nodes.find((n) => n.frontmatter.id === b.id)!.frontmatter.archived_at,
  ).toBeNull()
  expect(disk.nodes).toHaveLength(2)
  expect(disk.history.map((e) => e.action)).toEqual(
    expect.arrayContaining([
      'node-created',
      'node-moved',
      'comment-added',
      'node-archived',
    ]),
  )
})
