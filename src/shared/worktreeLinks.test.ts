// The entry rules of the Worktrees list: what a person may type as a path to link from
// the main copy into new worktrees, and the message shown for each refused entry.
import { describe, expect, it } from 'vitest'
import { t } from './i18n'
import { checkWorktreeLinkEntry, WORKTREE_LINK_MESSAGES } from './workspaceConfig'

const OUTSIDE = 'Use a path inside this repo, like node_modules.'
const ESCAPE = 'Links must stay inside this repo. Remove the “..”.'
const RESERVED = "This can't be linked into a worktree."

const message = (draft: string, existing: string[] = []) => {
  const entry = checkWorktreeLinkEntry(draft, existing)
  return entry?.problem ? t(WORKTREE_LINK_MESSAGES[entry.problem], { name: entry.name }) : null
}

describe('worktree link entries', () => {
  it.each([
    ['/x', OUTSIDE],
    ['~/x', OUTSIDE],
    ['C:\\x', OUTSIDE],
    ['..', ESCAPE],
    ['a/../b', ESCAPE],
    ['.git', RESERVED],
    ['.git/x', RESERVED],
    ['.cooperate', RESERVED],
  ])('phase17 T-U-026 refuses %s with its message', (draft, expected) => {
    expect(message(draft)).toBe(expected)
  })

  it('phase17 T-U-026 refuses a duplicate, ignores an empty entry, trims a trailing slash', () => {
    expect(message('node_modules', ['node_modules'])).toBe('"node_modules" is already in the list.')
    expect(message('node_modules/', ['node_modules'])).toBe('"node_modules" is already in the list.')
    expect(checkWorktreeLinkEntry('', [])).toBeNull()
    expect(checkWorktreeLinkEntry('   ', [])).toBeNull()
    expect(checkWorktreeLinkEntry('/', [])).toBeNull()
    expect(checkWorktreeLinkEntry('node_modules/', [])).toStrictEqual({ name: 'node_modules', problem: null })
    expect(checkWorktreeLinkEntry('node_modules', ['.env'])).toStrictEqual({
      name: 'node_modules',
      problem: null,
    })
  })
})
