// Files context menu — management and clipboard actions for named resources
// Test Plans: remote-works-like-local §4.5.16, map-board-nav-open §2
// NO-TRACE: Existing cases cover menu composition.
import { describe, expect, it } from 'vitest'
import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { asThingMenuAction, thingMenuItems, type ThingMenuContext } from './thingMenu'

const ids = (items: NativeContextMenuItem[]) => items.map(item => item.type === 'separator' ? '—' : item.id)
const labels = (items: NativeContextMenuItem[]) => items.filter(item => item.type !== 'separator').map(item => item.label)
const localCopy = ['—', 'copy-name', 'copy-path', 'copy-rel-path', 'reveal']
const localCopyLabels = ['Copy Name', 'Copy Path', 'Copy Relative Path', fileManagerLabel(t)]
const ALL = { actions: ['rename', 'archive', 'delete'] as const }
const context = (patch: Partial<Omit<ThingMenuContext, 'thing'>> & { thing?: Partial<ThingMenuContext['thing']> } = {}): ThingMenuContext => ({
  contentsShown: false, canvas: true, remote: false, kind: { actions: [...ALL.actions] }, ...patch,
  thing: { kind: 'item', filed: false, missing: false, folder: '.cooperate/items/example', ...patch.thing },
})

describe(thingMenuItems, () => {
  // Requirement: REQ-005: While a native board or map is Unfiled, its menu shall offer management actions.
  // Requirement: REQ-006: While a native board or map has a local backing folder, its menu shall offer copy and reveal actions.
  it('T-U-0.129.06 offers management and clipboard actions for Unfiled boards and maps', () => {
    const nativeMenus = (patch: Parameters<typeof context>[0] = {}) =>
      (['board', 'map'] as const).map(kind => ids(thingMenuItems(context({ ...patch, thing: { ...patch.thing, kind } }))))
    const unfiled = [
      'open-on-canvas', 'open-as-tab', '—', 'rename', 'show-contents', 'relocate', '—',
      'copy-name', 'copy-path', 'copy-rel-path', 'reveal', '—', 'archive', 'delete',
    ]
    const filed = ['open-on-canvas', 'open-as-tab', '—', 'show-contents']
    const watching = ['open-on-canvas', 'open-as-tab', '—', 'show-contents', '—', 'copy-name', 'copy-path', 'copy-rel-path', 'reveal']
    expect(nativeMenus()).toStrictEqual([unfiled, unfiled])
    expect(nativeMenus({ thing: { filed: true } })).toStrictEqual([filed, filed])
    expect(nativeMenus({ watching: true })).toStrictEqual([watching, watching])
  })

  // Requirement: REQ-006: When the backing folder is remote or missing, the menu shall show only the applicable copy and reveal actions.
  it('T-U-0.129.07 offers copy and reveal actions according to folder availability', () => {
    const remote = thingMenuItems(context({ remote: true, thing: { kind: 'artifact' } }))
    const missing = thingMenuItems(context({ thing: { missing: true } }))
    const commands = (items: NativeContextMenuItem[]) => ids(items).filter(id => id?.startsWith('copy-') || id === 'reveal')
    expect(commands(remote)).toStrictEqual(['copy-name', 'copy-path', 'copy-rel-path'])
    expect(commands(missing)).toStrictEqual(['copy-name'])
  })

  it('an unfiled item: open on the canvas or as a tab, Rename…, Show Contents, Keep in workspace…, Archive, Delete…', () => {
    const items = thingMenuItems(context())
    expect(ids(items)).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'rename', 'show-contents', 'relocate', ...localCopy, '—', 'archive', 'delete'])
    expect(labels(items)).toStrictEqual(['Open on Canvas', 'Open as Tab', 'Rename…', 'Show Contents', 'Keep in workspace…', ...localCopyLabels, 'Archive', 'Delete…'])
  })

  it('a filed item offers Move…, never a way back to Unfiled', () => {
    const items = thingMenuItems(context({ thing: { filed: true } }))
    expect(labels(items)).toContain('Move…')
    expect(labels(items)).not.toContain('Keep in workspace…')
  })

  it('reads Hide Contents while its contents are shown', () => {
    expect(ids(thingMenuItems(context({ contentsShown: true })))).toContain('hide-contents')
    expect(ids(thingMenuItems(context({ contentsShown: true })))).not.toContain('show-contents')
  })

  it('an item offers only what its kind allows', () => {
    expect(ids(thingMenuItems(context({ kind: { actions: [] } })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'show-contents', 'relocate', ...localCopy])
    expect(ids(thingMenuItems(context({ kind: { actions: ['delete'] } })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'show-contents', 'relocate', ...localCopy, '—', 'delete'])
  })

  it('an item whose kind is not known yet can still be opened, shown and filed, but not renamed, archived or deleted', () => {
    expect(ids(thingMenuItems(context({ kind: undefined })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'show-contents', 'relocate', ...localCopy])
  })

  it('an artifact has no Archive, and uses its own Keep, Move and Delete wording', () => {
    const unfiled = thingMenuItems(context({ thing: { kind: 'artifact' }, kind: undefined }))
    expect(ids(unfiled)).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'rename', 'show-contents', 'relocate', ...localCopy, '—', 'delete'])
    expect(labels(unfiled)).toStrictEqual(['Open on Canvas', 'Open as Tab', 'Rename…', 'Show Contents', 'Keep in workspace…', ...localCopyLabels, 'Delete…'])
    expect(labels(thingMenuItems(context({ thing: { kind: 'artifact', filed: true } })))).toContain('Move…')
  })

  it('in a remote workspace not joined to a server there is no Keep or Move: no folder can be chosen', () => {
    expect(ids(thingMenuItems(context({ remote: true })))).not.toContain('relocate')
    expect(ids(thingMenuItems(context({ remote: true, thing: { filed: true } })))).not.toContain('relocate')
  })

  // T-I-23.4.30 (REQ-036 AC1, AC5): a joined screen in control offers Keep or Move, as locally;
  // a watching screen doesn't.
  it('T-I-23.4.30 a joined workspace in control: Keep for an unfiled item or artifact, Move for a filed one', () => {
    expect(labels(thingMenuItems(context({ remote: true, joined: true })))).toContain('Keep in workspace…')
    expect(labels(thingMenuItems(context({ remote: true, joined: true, thing: { filed: true } })))).toContain('Move…')
    expect(labels(thingMenuItems(context({ remote: true, joined: true, thing: { kind: 'artifact' } })))).toContain('Keep in workspace…')
    expect(labels(thingMenuItems(context({ remote: true, joined: true, thing: { kind: 'artifact', filed: true } })))).toContain('Move…')
  })

  it('T-I-23.4.30 a watching screen offers neither Keep nor Move, joined or local', () => {
    for (const where of [{ remote: true, joined: true }, { remote: false }]) {
      expect(ids(thingMenuItems(context({ ...where, watching: true })))).not.toContain('relocate')
      expect(ids(thingMenuItems(context({ ...where, watching: true, thing: { kind: 'artifact', filed: true } })))).not.toContain('relocate')
    }
    // The rest of the menu stays.
    expect(ids(thingMenuItems(context({ remote: true, joined: true, watching: true })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'rename', 'show-contents', '—', 'copy-name', 'copy-path', 'copy-rel-path', '—', 'archive', 'delete'])
  })

  it('Open on Canvas is there but off with no canvas', () => {
    const open = thingMenuItems(context({ canvas: false })).find(item => item.id === 'open-on-canvas')
    expect(open?.enabled).toBe(false)
  })

  it('a thing whose folder is gone offers Copy Name alongside opening and supported deletion', () => {
    expect(ids(thingMenuItems(context({ thing: { missing: true } })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'copy-name', '—', 'delete'])
    expect(ids(thingMenuItems(context({ thing: { missing: true }, kind: { actions: [] } })))).toStrictEqual(['open-on-canvas', 'open-as-tab', '—', 'copy-name'])
  })
})

describe(asThingMenuAction, () => {
  it('takes only the menu’s own ids; a dismissed menu is nothing', () => {
    expect(asThingMenuAction('relocate')).toBe('relocate')
    expect(asThingMenuAction('copy-path')).toBe('copy-path')
    expect(asThingMenuAction('paste')).toBeNull()
    expect(asThingMenuAction(null)).toBeNull()
    expect(asThingMenuAction(undefined)).toBeNull()
  })
})
