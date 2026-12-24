import { expect, test } from 'vitest'
import { changeRowMenuItems, changesMenuItems, thingChangeMenuItems } from './changesMenus'

const ids = (items: ReturnType<typeof changesMenuItems>) => items.filter(item => item.type !== 'separator').map(item => item.id)

test('the ⋯ menu lists the remote actions, staging, stash and the two lists', () => {
  expect(ids(changesMenuItems({ staged: 1, unstaged: 1 }))).toStrictEqual(['pull', 'push', 'fetch', 'refresh', 'stage-all', 'unstage-all', 'stash', 'stash-pop', 'commit-log', 'worktrees'])
})

test('Stage all needs unstaged files, Unstage all staged ones, Stash any change', () => {
  const nothing = changesMenuItems({ staged: 0, unstaged: 0 })
  const enabled = (items: ReturnType<typeof changesMenuItems>, id: string) => items.find(item => item.id === id)?.enabled !== false
  expect(enabled(nothing, 'stage-all')).toBe(false)
  expect(enabled(nothing, 'unstage-all')).toBe(false)
  expect(enabled(nothing, 'stash')).toBe(false)
  expect(enabled(nothing, 'stash-pop')).toBe(true)
  const staged = changesMenuItems({ staged: 2, unstaged: 0 })
  expect(enabled(staged, 'unstage-all')).toBe(true)
  expect(enabled(staged, 'stage-all')).toBe(false)
})

test('a row menu: Open, Open changes, then Stage or Unstage; Discard only for a changed file', () => {
  expect(ids(changeRowMenuItems('changed'))).toStrictEqual(['open', 'open-changes', 'stage', 'discard'])
  expect(ids(changeRowMenuItems('staged'))).toStrictEqual(['open', 'open-changes', 'unstage'])
  expect(ids(changeRowMenuItems('untracked'))).toStrictEqual(['open', 'open-changes', 'stage'])
})

test('an artifact’s or an item’s row: Open, Show or Hide contents, then Stage or Unstage; Discard only for changed files', () => {
  expect(ids(thingChangeMenuItems('changed', false))).toStrictEqual(['open', 'show-contents', 'stage', 'discard'])
  expect(ids(thingChangeMenuItems('staged', false))).toStrictEqual(['open', 'show-contents', 'unstage'])
  expect(ids(thingChangeMenuItems('untracked', true))).toStrictEqual(['open', 'hide-contents', 'stage'])
  expect(thingChangeMenuItems('untracked', false).map(item => item.label).filter(Boolean)).toStrictEqual(['Open', 'Show contents', 'Stage'])
})
