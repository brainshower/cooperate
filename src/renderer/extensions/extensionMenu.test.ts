// Extensions REQ-015.2 – .4 (Build Spec C-4): the ⋯ menu is built from what the
// item's kind declares.
// Test Plan: extensions §4.3.2
import { describe, expect, it } from 'vitest'
import type { ItemAction } from '../../shared/extensionDeclaration'
import { t } from '../../shared/i18n'
import { extensionMenuItems } from './extensionMenu'

const labels = (items: ReturnType<typeof extensionMenuItems>) => items.map(item => item.type === 'separator' ? '—' : item.label)
const item = { archived: false, savedIn: 'workspace' as const }
const full = { actions: ['new', 'open', 'rename', 'archive', 'delete'] as ItemAction[], single: false }
const RELOAD = t('extensions:menu.reload'), RENAME = t('extensions:menu.rename'), KEEP = t('extensions:menu.keep'), MOVE = t('extensions:menu.move')
const SOURCES = 'Data sources…'
const ARCHIVE = t('extensions:menu.archive'), RESTORE = t('extensions:menu.restore'), DELETE = t('extensions:menu.delete')

describe('the ⋯ menu of an extension panel', () => {
  it('T-U-023 an extension with data lists Data sources… between Rename… and Keep in workspace…', () => {
    expect([RELOAD, RENAME, KEEP, ARCHIVE, DELETE]).toStrictEqual(['Reload', 'Rename…', 'Keep in workspace…', 'Archive', 'Delete…'])
    expect(labels(extensionMenuItems({ item, kind: full }))).toStrictEqual([RELOAD, '—', RENAME, SOURCES, KEEP, '—', ARCHIVE, DELETE])
  })

  it('T-U-045 no entry has an icon or a shortcut', () => {
    for (const entry of extensionMenuItems({ item, kind: full })) expect(Object.keys(entry).sort()).toStrictEqual(entry.type ? ['type'] : ['id', 'label'])
  })

  it('T-U-045 an action the kind does not declare is left out, and no separator is left behind', () => {
    expect(labels(extensionMenuItems({ item, kind: { actions: ['new', 'open', 'rename'], single: false } }))).toStrictEqual([RELOAD, '—', RENAME, SOURCES, KEEP])
    expect(labels(extensionMenuItems({ item, kind: { actions: ['new', 'open', 'delete'], single: false } }))).toStrictEqual([RELOAD, '—', SOURCES, KEEP, '—', DELETE])
    expect(labels(extensionMenuItems({ item, kind: { actions: ['new', 'open', 'archive'], single: false } }))).toStrictEqual([RELOAD, '—', SOURCES, KEEP, '—', ARCHIVE])
  })

  it('T-U-023 a single kind has Reload and Data sources…', () => {
    expect(labels(extensionMenuItems({ item, kind: { actions: ['open'], single: true } }))).toStrictEqual([RELOAD, '—', SOURCES])
  })

  it('T-U-045 an item already kept in a folder reads Move… in place of Keep in workspace…', () => {
    expect(labels(extensionMenuItems({ item: { archived: false, savedIn: 'folder' }, kind: full }))).toStrictEqual([RELOAD, '—', RENAME, SOURCES, MOVE, '—', ARCHIVE, DELETE])
    expect(MOVE).toBe('Move…')
  })

  it('T-U-045 T-U-049: in a remote workspace Keep in workspace… and Move… are left out, with no separator left behind', () => {
    expect(extensionMenuItems({ item, kind: full, remote: true }).map(entry => entry.type === 'separator' ? '|' : entry.id)).toStrictEqual(['reload', '|', 'rename', 'data-sources', '|', 'archive', 'delete'])
    expect(extensionMenuItems({ item: { ...item, savedIn: 'folder' }, kind: full, remote: true }).some(entry => entry.id === 'relocate')).toBe(false)
    expect(extensionMenuItems({ item, kind: { actions: ['open'], single: false }, remote: true }).map(entry => entry.id)).toStrictEqual(['reload', undefined, 'data-sources'])
    expect(extensionMenuItems({ item, kind: full, remote: false }).some(entry => entry.id === 'relocate')).toBe(true)
  })

  it('T-U-045 an archived item lists Reload, Data sources… and Restore', () => {
    expect(labels(extensionMenuItems({ item: { archived: true, savedIn: 'folder' }, kind: full }))).toStrictEqual([RELOAD, '—', SOURCES, '—', RESTORE])
    expect(RESTORE).toBe('Restore')
  })

  it('T-U-045 a panel with no item, or a kind the extension no longer declares, has only Reload', () => {
    expect(labels(extensionMenuItems({ item: null, kind: null }))).toStrictEqual([RELOAD])
    expect(labels(extensionMenuItems({ item, kind: null }))).toStrictEqual([RELOAD])
  })
})
