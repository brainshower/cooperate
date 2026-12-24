// What the user made in a workspace, placed for Files: unfiled (under .cooperate/) or
// filed in a folder, one entry each; archived items left out.
import { describe, expect, it } from 'vitest'
import type { ArtifactSummary } from '../../shared/artifacts'
import type { ExtensionItemView } from '../../shared/extensionData'
import { thingPath, thingsByPlace, thingsOf } from './workspaceThings'

const item = (id: string, name: string, patch: Partial<ExtensionItemView> = {}): ExtensionItemView => ({
  id, name, kind: 'board', extension: 'sticky-notes', savedIn: 'workspace', path: `.cooperate/extensions/sticky-notes/${id}`,
  archived: false, missing: false, readOnly: null, ...patch,
})
const artifact = (id: string, label: string, patch: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id, label, folder: `.cooperate/artifacts/${label.toLowerCase().replace(/\W+/g, '-')}`, file: 'artifact.jsx', kind: 'jsx', creatorChat: null,
  createdAt: 'a', updatedAt: 'a', ready: true, open: false, kept: false, ...patch,
})

describe(thingsOf, () => {
  it('makes one entry per item and per artifact, with where it lives and whether it is filed', () => {
    const things = thingsOf(
      [item('itm_000001', 'Q4 planning'), item('itm_000002', 'Launch wall', { savedIn: 'folder', path: 'planning/launch-wall' })],
      [artifact('art_000001', 'Vendor comparison'), artifact('art_000002', 'Q3 revenue', { kept: true, folder: 'docs/q3-revenue' })],
    )
    expect(things.map(thing => [thing.kind, thing.name, thing.folder, thing.filed])).toStrictEqual([
      ['item', 'Q4 planning', '.cooperate/extensions/sticky-notes/itm_000001', false],
      ['item', 'Launch wall', 'planning/launch-wall', true],
      ['artifact', 'Vendor comparison', '.cooperate/artifacts/vendor-comparison', false],
      ['artifact', 'Q3 revenue', 'docs/q3-revenue', true],
    ])
    expect(things[0]).toMatchObject({ extensionId: 'sticky-notes', itemKind: 'board', missing: false })
    expect(things[2].artifact?.id).toBe('art_000001')
  })

  it('leaves archived items out (Open… still finds them) and keeps missing ones, marked', () => {
    const things = thingsOf([item('itm_000001', 'Old', { archived: true }), item('itm_000002', 'Gone', { missing: true })], [artifact('art_000001', 'Lost', { missing: true })])
    expect(things.map(thing => [thing.name, thing.missing])).toStrictEqual([['Gone', true], ['Lost', true]])
  })

  it('is empty for an empty workspace', () => {
    expect(thingsOf([], [])).toStrictEqual([])
  })
})

describe(thingsByPlace, () => {
  const things = thingsOf(
    [item('itm_000003', 'vendor renewal'), item('itm_000001', 'Q4 planning'), item('itm_000002', 'Launch wall', { savedIn: 'folder', path: 'planning/launch-wall' })],
    [artifact('art_000001', 'Budget'), artifact('art_000002', 'Q3 revenue', { kept: true, folder: 'docs/q3-revenue/' })],
  )

  it('lists the unfiled ones by name, without regard to case', () => {
    expect(thingsByPlace('/repo', things).unfiled.map(thing => thing.name)).toStrictEqual(['Budget', 'Q4 planning', 'vendor renewal'])
  })

  it('finds every thing, filed or not, by the tree path of its folder', () => {
    const { byPath } = thingsByPlace('/repo/', things)
    expect(byPath.get('/repo/planning/launch-wall')?.name).toBe('Launch wall')
    expect(byPath.get('/repo/docs/q3-revenue')?.name).toBe('Q3 revenue')
    expect(byPath.get('/repo/.cooperate/extensions/sticky-notes/itm_000001')?.name).toBe('Q4 planning')
    expect(byPath.has('/repo/planning')).toBe(false)
    expect(byPath.size).toBe(5)
  })

  it('works with a remote workspace locator as the root', () => {
    expect(thingPath('cate-remote://host/home/me/site', 'planning/launch-wall')).toBe('cate-remote://host/home/me/site/planning/launch-wall')
  })

  it('never puts a thing with no folder at the workspace root itself', () => {
    const odd = thingsOf([item('itm_000009', 'Odd', { savedIn: 'folder', path: '' })], [])
    expect(thingsByPlace('/repo', odd).byPath.size).toBe(0)
  })
})
