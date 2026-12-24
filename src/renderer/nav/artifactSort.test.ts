// Artifacts REQ-026: how the Navigator's Artifacts section orders its rows.
import { describe, expect, it } from 'vitest'
import { DEFAULT_ARTIFACT_SORT, artifactSortForRoot, normalizeArtifactSort, normalizeNavSidebar } from '../../shared/navSidebar'
import { sortArtifacts, withSortField } from './artifactSort'

const row = (id: string, label: string, createdAt: string, updatedAt: string) => ({ id, label, createdAt, updatedAt })
const rows = [
  row('art_000001', 'beta report', '2026-11-01T10:00:00Z', '2026-11-09T10:00:00Z'),
  row('art_000002', 'Alpha chart', '2026-11-03T10:00:00Z', '2026-11-05T10:00:00Z'),
  row('art_000003', 'Zeta table', '2026-11-02T10:00:00Z', '2026-11-11T10:00:00Z'),
]
const ids = (list: Array<{ id: string }>) => list.map(item => item.id.slice(-1)).join('')

describe('sorting artifacts', () => {
  it('T-U-055 the default is Date updated, newest first', () => {
    expect(DEFAULT_ARTIFACT_SORT).toStrictEqual({ by: 'updated', dir: 'desc' })
    expect(ids(sortArtifacts(rows, DEFAULT_ARTIFACT_SORT))).toBe('312')
    expect(artifactSortForRoot(normalizeNavSidebar(undefined), '/work')).toStrictEqual(DEFAULT_ARTIFACT_SORT)
  })

  it('T-U-055 Date updated and Date created sort in both directions', () => {
    expect(ids(sortArtifacts(rows, { by: 'updated', dir: 'asc' }))).toBe('213')
    expect(ids(sortArtifacts(rows, { by: 'created', dir: 'desc' }))).toBe('231')
    expect(ids(sortArtifacts(rows, { by: 'created', dir: 'asc' }))).toBe('132')
  })

  it('T-U-055 Name sorts A to Z and Z to A without regard to case', () => {
    expect(ids(sortArtifacts(rows, { by: 'name', dir: 'asc' }))).toBe('213')
    expect(ids(sortArtifacts(rows, { by: 'name', dir: 'desc' }))).toBe('312')
  })

  it('T-U-055 Name sorting follows the language, and reads numbers as numbers', () => {
    const labels = (list: Array<{ label: string }>) => list.map(item => item.label)
    const mixed = ['Zebra', 'éclair', 'apple', 'Report 10', 'Report 9'].map((label, index) => row(`art_00000${index}`, label, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'))
    expect(labels(sortArtifacts(mixed, { by: 'name', dir: 'asc' }, 'en'))).toStrictEqual(['apple', 'éclair', 'Report 9', 'Report 10', 'Zebra'])
  })

  it('T-U-055 equal names fall back to Date updated, newest first, in either direction', () => {
    const same = [row('art_00000a', 'Notes', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'), row('art_00000b', 'notes', '2026-11-01T00:00:00Z', '2026-11-08T00:00:00Z'),
      row('art_00000c', 'NOTES', '2026-11-01T00:00:00Z', '2026-11-05T00:00:00Z')]
    expect(ids(sortArtifacts(same, { by: 'name', dir: 'asc' }))).toBe('bca')
    expect(ids(sortArtifacts(same, { by: 'name', dir: 'desc' }))).toBe('bca')
  })

  it('T-U-055 equal dates fall back to Date updated, and the list given is left as it was', () => {
    const tied = [row('art_00000a', 'A', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'), row('art_00000b', 'B', '2026-11-01T00:00:00Z', '2026-11-08T00:00:00Z')]
    expect(ids(sortArtifacts(tied, { by: 'created', dir: 'asc' }))).toBe('ba')
    expect(ids(tied)).toBe('ab')
    expect(sortArtifacts([], DEFAULT_ARTIFACT_SORT)).toStrictEqual([])
  })

  it('T-U-055 an unknown saved value falls back to the default', () => {
    for (const raw of [undefined, null, 'name', 7, {}, { by: 'size', dir: 'asc' }, { by: 'name', dir: 'sideways' }, { by: 'name' }]) {
      expect(normalizeArtifactSort(raw)).toStrictEqual(DEFAULT_ARTIFACT_SORT)
    }
    expect(normalizeArtifactSort({ by: 'name', dir: 'asc' })).toStrictEqual({ by: 'name', dir: 'asc' })
    const saved = normalizeNavSidebar({ byRoot: { '/a': { artifactSort: { by: 'colour', dir: 'asc' } }, '/b': { artifactSort: { by: 'created', dir: 'asc' } } } })
    expect(artifactSortForRoot(saved, '/a')).toStrictEqual(DEFAULT_ARTIFACT_SORT)
    expect(artifactSortForRoot(saved, '/b')).toStrictEqual({ by: 'created', dir: 'asc' })
  })

  it('T-U-055 choosing another field starts in its natural direction; the same field keeps its direction', () => {
    expect(withSortField({ by: 'updated', dir: 'asc' }, 'name')).toStrictEqual({ by: 'name', dir: 'asc' })
    expect(withSortField({ by: 'name', dir: 'desc' }, 'created')).toStrictEqual({ by: 'created', dir: 'desc' })
    expect(withSortField({ by: 'name', dir: 'desc' }, 'name')).toStrictEqual({ by: 'name', dir: 'desc' })
  })
})
