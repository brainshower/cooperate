// @vitest-environment jsdom
// Where an artifact or an item dragged onto a folder in Files goes, and what its folder is called.
import { describe, expect, it } from 'vitest'
import { destinationIn, folderNameFor } from './thingActions'

const unfiled = { kind: 'item' as const, name: 'Q4 planning', folder: '.cooperate/extensions/sticky-notes/itm_8f2a1c', filed: false }
const filed = { kind: 'item' as const, name: 'Q4 planning', folder: 'planning/q4-planning', filed: true }

describe(folderNameFor, () => {
  it('names an unfiled thing’s folder for the thing, made readable, never for its id', () => {
    expect(folderNameFor(unfiled)).toBe('q4-planning')
    expect(folderNameFor({ ...unfiled, name: 'Café menu: Spring/Summer 2026!' })).toBe('cafe-menu-spring-summer-2026')
    expect(folderNameFor({ kind: 'artifact', name: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', filed: false })).toBe('vendor-comparison')
  })

  it('a name with nothing readable falls back to what it is', () => {
    expect(folderNameFor({ ...unfiled, name: '★★★' })).toBe('item')
    expect(folderNameFor({ kind: 'artifact', name: '', folder: '.cooperate/artifacts/x', filed: false })).toBe('artifact')
  })

  it('a filed thing keeps the folder name it has, even after a rename', () => {
    expect(folderNameFor({ ...filed, name: 'Q4 plan, final' })).toBe('q4-planning')
  })

  it('a thing filed under its id before gets a readable name when it moves', () => {
    expect(folderNameFor({ ...filed, folder: 'planning/itm_59b21d' })).toBe('q4-planning')
    expect(folderNameFor({ kind: 'artifact', name: 'Q3 revenue', folder: 'docs/art_1a2b3c', filed: true })).toBe('q3-revenue')
  })
})

describe(destinationIn, () => {
  it('files an unfiled thing under its readable name', () => {
    expect(destinationIn(unfiled, 'planning', [])).toBe('planning/q4-planning')
    expect(destinationIn({ kind: 'artifact', name: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison', filed: false }, 'docs', ['notes.md'])).toBe('docs/vendor-comparison')
  })

  it('files into the workspace root', () => {
    expect(destinationIn(unfiled, '', [])).toBe('q4-planning')
    expect(destinationIn(filed, '/', [])).toBe('q4-planning')
  })

  it('numbers past a name already in the folder, without regard to case', () => {
    expect(destinationIn(filed, 'docs', ['q4-planning'])).toBe('docs/q4-planning-2')
    expect(destinationIn(unfiled, 'docs', ['Q4-Planning', 'q4-planning-2'])).toBe('docs/q4-planning-3')
  })

  it('moves a filed thing to another folder, nested or not', () => {
    expect(destinationIn(filed, 'docs/2026', [])).toBe('docs/2026/q4-planning')
  })

  it('is nothing when a filed thing is dropped on the folder it is already in', () => {
    expect(destinationIn(filed, 'planning', ['q4-planning'])).toBeNull()
    expect(destinationIn({ ...filed, folder: 'top-board' }, '', ['top-board'])).toBeNull()
  })
})
