// Changes shows an artifact or an item as one entry, however many of its files changed.
import { describe, expect, it } from 'vitest'
import type { Thing } from '../nav/workspaceThings'
import { changeEntryCount, groupChangedThings, thingFoldersInRepo, thingStatusChar, type ChangedFile } from './changedThings'

const thing = (id: string, name: string, folder: string, kind: Thing['kind'] = 'item'): Thing => ({ kind, id, name, folder, filed: true, missing: false })
const file = (path: string, index = '?', working_dir = '?'): ChangedFile => ({ path, index, working_dir })
const BOARD = thing('itm_000001', 'Launch wall', 'planning/launch-wall')
const CHART = thing('art_000001', 'Q3 revenue', 'docs/q3-revenue', 'artifact')

describe(thingFoldersInRepo, () => {
  it('gives each thing’s folder relative to the repo, deepest first', () => {
    expect(thingFoldersInRepo([CHART, BOARD], '/ws', '/ws').map(entry => entry.folder)).toStrictEqual(['planning/launch-wall', 'docs/q3-revenue'])
  })

  it('a nested repo sees only the things inside it, relative to itself', () => {
    expect(thingFoldersInRepo([CHART, BOARD], '/ws', '/ws/planning').map(entry => [entry.thing.id, entry.folder])).toStrictEqual([['itm_000001', 'launch-wall']])
  })

  it('leaves out a thing whose folder only starts like the repo’s name', () => {
    expect(thingFoldersInRepo([thing('itm_000002', 'Other', 'planning-old/board')], '/ws', '/ws/planning')).toStrictEqual([])
  })

  it('works with locators, spelled the same for the workspace and the repo', () => {
    expect(thingFoldersInRepo([BOARD], 'cooperate-runtime://host/site', 'cooperate-runtime://host/site')[0].folder).toBe('planning/launch-wall')
  })
})

describe(groupChangedThings, () => {
  const folders = thingFoldersInRepo([BOARD, CHART], '/ws', '/ws')

  it('makes one entry for a thing’s files, where its first file was; other files stay files', () => {
    const entries = groupChangedThings([
      file('README.md', ' ', 'M'),
      file('planning/launch-wall/item.yaml'),
      file('planning/launch-wall/records/note_8f2a1c.md'),
      file('docs/notes.md'),
      file('planning/launch-wall/.history/2026-11-14.jsonl'),
    ], folders)
    expect(entries.map(entry => entry.kind === 'file' ? entry.file.path : `${entry.thing.name} (${entry.files.length})`))
      .toStrictEqual(['README.md', 'Launch wall (3)', 'docs/notes.md'])
  })

  it('a folder git lists whole is the thing too', () => {
    const entries = groupChangedThings([file('planning/launch-wall/'), file('docs/q3-revenue')], folders)
    expect(entries.map(entry => entry.kind === 'thing' ? entry.thing.id : entry.file.path)).toStrictEqual(['itm_000001', 'art_000001'])
  })

  it('a file beside a thing’s folder, or in a folder named like it, stays a file', () => {
    const entries = groupChangedThings([file('planning/launch-plan.md'), file('planning/launch-wall-2/item.yaml')], folders)
    expect(entries.every(entry => entry.kind === 'file')).toBe(true)
  })

  it('with no things, every file is its own entry', () => {
    expect(groupChangedThings([file('a.md'), file('b.md')], []).map(entry => entry.kind)).toStrictEqual(['file', 'file'])
  })

  it('nothing changed: nothing listed', () => {
    expect(groupChangedThings([], folders)).toStrictEqual([])
  })
})

describe(thingStatusChar, () => {
  it('is the files’ own letter when they agree, else M', () => {
    expect(thingStatusChar(['?', '?'])).toBe('?')
    expect(thingStatusChar(['A', 'A'])).toBe('A')
    expect(thingStatusChar(['M', 'A'])).toBe('M')
    expect(thingStatusChar(['M', ' '])).toBe('M')
    expect(thingStatusChar([])).toBe('M')
  })
})

describe(changeEntryCount, () => {
  it('counts a thing once', () => {
    const folders = thingFoldersInRepo([BOARD], '/ws', '/ws')
    expect(changeEntryCount([file('a.md'), file('planning/launch-wall/item.yaml'), file('planning/launch-wall/records/n.md')], folders)).toBe(2)
  })

  it('counts files as before when there are no things', () => {
    expect(changeEntryCount([file('a.md'), file('b.md')], [])).toBe(2)
  })
})
