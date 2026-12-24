// Artifacts REQ-022: the viewer's ⋯ menu — what it lists, in what order, per state.
// Test Plan: remote-works-like-local §4.5.16, remote-works-like-local §4.7.1
import { describe, expect, it, vi } from 'vitest'
import { ARTIFACT_MENU_ACTIONS, artifactMenuItems, menuGroups, type ArtifactMenuContext } from './artifactMenu'

vi.mock(import('./artifactActions'), () => ({ runArtifactAction: vi.fn() }))
vi.mock(import('./openArtifact'), () => ({ openArtifact: vi.fn() }))
import { artifactRowMenuItems } from '../nav/artifactMenu'

const labels = (context: ArtifactMenuContext) => artifactMenuItems(context).map(item => item.type === 'separator' ? '—' : item.label)
const ready: ArtifactMenuContext = { state: 'ready', kept: false, hasCreatorChat: true }

describe('the ⋯ menu', () => {
  it('T-U-050 lists Open its chat, Reload, Rename…, Open source, Keep in workspace…, Export HTML…, Delete…, in that order, with no icons', () => {
    expect(labels(ready)).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    for (const item of artifactMenuItems(ready)) {
      expect(Object.keys(item).sort()).toStrictEqual(item.type === 'separator' ? ['type'] : ['id', 'label'])
    }
    expect(artifactMenuItems(ready).filter(item => item.id).map(item => item.id)).toStrictEqual(['open-chat', 'reload', 'rename', 'open-source', 'relocate', 'export-html', 'delete'])
  })

  it('T-I-23.4.30 a watching screen\'s viewer menu has no Keep or Move; the rest stays (REQ-036 AC5)', () => {
    expect(labels({ ...ready, relocate: false })).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Export HTML…', '—', 'Delete…'])
    expect(artifactRowMenuItems({ kept: true }, undefined, false).map(item => item.type === 'separator' ? '—' : item.id)).toStrictEqual(['open', '—', 'rename', '—', 'delete'])
  })

  it('T-I-23.4.31 an artifact on another computer has Download… directly after Export HTML…, which stays (REQ-041 AC1)', () => {
    expect(labels({ ...ready, download: true })).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', 'Download…', '—', 'Delete…'])
    expect(labels({ ...ready, download: true, relocate: false })).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Export HTML…', 'Download…', '—', 'Delete…'])
    expect(labels({ ...ready, download: true, state: 'not-found' })).toStrictEqual(['Open its chat'])
  })

  it('T-U-050 the same items show while the artifact is being written or is broken', () => {
    expect(labels({ ...ready, state: 'writing' })).toStrictEqual(labels(ready))
    expect(labels({ ...ready, state: 'broken' })).toStrictEqual(labels(ready))
  })

  it('T-U-050 without a creator chat Open its chat is absent, and no separator leads, trails or doubles', () => {
    const list = labels({ ...ready, hasCreatorChat: false })
    expect(list).toStrictEqual(['Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    expect(list[0]).not.toBe('—')
    expect(list.at(-1)).not.toBe('—')
    expect(list.join('')).not.toContain('——')
  })

  it('T-U-050 a kept artifact reads Move… in place of Keep in workspace…', () => {
    expect(labels({ ...ready, kept: true })).toContain('Move…')
    expect(labels({ ...ready, kept: true })).not.toContain('Keep in workspace…')
    expect(artifactMenuItems({ ...ready, kept: true }).find(item => item.label === 'Move…')!.id).toBe('relocate')
  })

  it('T-U-050 a deleted artifact keeps only Open its chat, and nothing at all without a creator chat', () => {
    expect(labels({ state: 'not-found', kept: false, hasCreatorChat: true })).toStrictEqual(['Open its chat'])
    expect(artifactMenuItems({ state: 'not-found', kept: true, hasCreatorChat: false })).toStrictEqual([])
  })

  it('T-U-050 empty groups leave no separator behind', () => {
    const item = (id: string) => ({ id, label: id })
    expect(menuGroups([[], [item('a')], [], [item('b')], []])).toStrictEqual([item('a'), { type: 'separator' }, item('b')])
    expect(menuGroups([[], []])).toStrictEqual([])
  })
})

// Extensions REQ-003.2: "Make this an extension" is asked in the chat; nothing is added to either menu.
describe('no extension item on an artifact', () => {
  const states: ArtifactMenuContext[] = (['ready', 'writing', 'broken', 'not-found'] as const).flatMap(state =>
    [true, false].flatMap(kept => [true, false].map(hasCreatorChat => ({ state, kept, hasCreatorChat }))))
  const rows = [true, false].flatMap(kept => ([true, undefined] as const).flatMap(missing => [undefined, 'Vendor chat'].map(chat => ({ kept, missing, chat }))))

  it('T-U-006 the ⋯ menu is the same actions in every state (Download… only for an artifact on another computer), none of them about an extension', () => {
    expect([...ARTIFACT_MENU_ACTIONS]).toStrictEqual(['open-chat', 'reload', 'rename', 'open-source', 'relocate', 'export-html', 'download', 'delete'])
    expect(labels(ready)).toStrictEqual(['Open its chat', 'Reload', 'Rename…', '—', 'Open source', 'Keep in workspace…', 'Export HTML…', '—', 'Delete…'])
    for (const context of states) {
      for (const item of artifactMenuItems(context)) {
        if (item.type === 'separator') continue
        expect(ARTIFACT_MENU_ACTIONS as readonly string[], JSON.stringify(context)).toContain(item.id)
        expect(`${item.id} ${item.label}`, JSON.stringify(context)).not.toMatch(/extension/i)
      }
    }
  })

  it('T-U-006 the Navigator row menu is unchanged: Open, Open its chat, Rename…, Keep in workspace… or Move…, Delete…', () => {
    const rowLabels = (kept: boolean, missing: boolean, chat?: string) => artifactRowMenuItems({ kept, ...(missing ? { missing } : {}) }, chat).map(item => item.type === 'separator' ? '—' : item.label)
    expect(rowLabels(false, false, 'Vendor chat')).toStrictEqual(['Open', 'Open its chat — Vendor chat', '—', 'Rename…', 'Keep in workspace…', '—', 'Delete…'])
    expect(rowLabels(true, false)).toStrictEqual(['Open', '—', 'Rename…', 'Move…', '—', 'Delete…'])
    expect(rowLabels(false, true)).toStrictEqual(['Open', '—', 'Delete…'])
    for (const row of rows) {
      for (const item of artifactRowMenuItems(row, row.chat)) {
        if (item.type === 'separator') continue
        expect(['open', 'open-chat', 'rename', 'relocate', 'delete'], JSON.stringify(row)).toContain(item.id)
        expect(`${item.id} ${item.label}`, JSON.stringify(row)).not.toMatch(/extension/i)
      }
    }
  })
})
