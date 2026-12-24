import { describe, expect, it } from 'vitest'
import { BRAND } from './brand'
import { DATA_COMMAND_NAMES } from './dataCommands'
import { formatDataActor, formatDataHuman, formatDataTime } from './dataFormat'

// The JSON results below are the command reference's own examples
// (app-building-flow,
// "Command reference"), so each human output is checked against the line the
// reference prints for it.

const AGENT = { kind: 'agent', id: 'agent:vendor-renewal-prep', name: 'Vendor renewal prep' }
const LABELS = { extension: 'Sticky Board', extensions: { 'sticky-board': 'Sticky Board', 'team-dashboard': 'Team Dashboard' }, itemKind: { label: 'board', plural: 'boards' },
  recordKinds: { note: { label: 'note', plural: 'notes' }, group: { label: 'group', plural: 'groups' } } }
const extension = (id: string, name: string) => ({ id, name, version: 4, installed: true })

describe('the human output of cooperate data (REQ-036.6)', () => {
  it('T-U-106 times print as YYYY-MM-DD HH:mm in UTC', () => {
    expect(formatDataTime('2026-11-12T15:42:10Z')).toBe('2026-11-12 15:42')
    expect(formatDataTime('2026-11-12T15:42:10.123Z')).toBe('2026-11-12 15:42')
    expect(formatDataTime('2026-11-12T23:30:00-05:00')).toBe('2026-11-13 04:30')
    expect(formatDataTime('not a time')).toBe('not a time')
    expect(formatDataTime(undefined)).toBe('')
  })

  it('T-U-106 the actor is you, <agent name> (agent), you through <Extension>, or <Name> (upgrade)', () => {
    expect(formatDataActor({ kind: 'user' }, LABELS)).toBe('you')
    expect(formatDataActor(AGENT, LABELS)).toBe('Vendor renewal prep (agent)')
    expect(formatDataActor({ kind: 'user', through: 'team-dashboard' }, LABELS)).toBe('you, through Team Dashboard')
    expect(formatDataActor({ kind: 'user', through: 'unknown-one' }, LABELS)).toBe('you, through unknown-one')
    expect(formatDataActor({ kind: 'cate', reason: 'upgrade' }, LABELS)).toBe('Sticky Board (upgrade)')
    expect(formatDataActor({ kind: 'file' }, LABELS)).toBe('a file edit')
  })

  it('T-U-100 list prints one aligned row per item: id, name, extension and kind, then its state', () => {
    const item = (id: string, name: string, ext: [string, string], kind: string, rest: Record<string, unknown>) =>
      ({ id, name, extension: extension(...ext), kind, records: 0, savedIn: 'workspace', path: `.cooperate/extensions/${ext[0]}/${id}`, open: false, archived: false, readOnly: null, inControl: false, updated: '2026-11-12T15:42:10Z', ...rest })
    const result = { items: [
      item('itm_7c2e19', 'Vendor renewal', ['sticky-board', 'Sticky Board'], 'board', { records: 14, open: true, inControl: true }),
      item('itm_51d0aa', 'Q1 planning', ['sticky-board', 'Sticky Board'], 'board', { records: 31 }),
      item('itm_c9e402', 'Enterprise renewals', ['client-tracker', 'Client Tracker'], 'pipeline', { records: 5, open: true }),
      item('itm_3be771', 'Northwind team', ['client-tracker', 'Client Tracker'], 'contact list', { records: 1 }),
      item('itm_0f6a13', 'Team Dashboard', ['team-dashboard', 'Team Dashboard'], 'dashboard', { inControl: true }),
      { id: 'brd_19ac03', name: 'Website relaunch', extension: { id: 'board' }, kind: 'board' },
      { id: 'art_77de10', name: 'Vendor comparison', extension: { id: 'artifact' }, kind: 'artifact' },
    ], nextCursor: null, labels: { singles: ['itm_0f6a13'] } }
    expect(formatDataHuman('list', result, {}).split('\n')).toStrictEqual([
      'itm_7c2e19  Vendor renewal       Sticky Board · board           14 records · open · in control',
      'itm_51d0aa  Q1 planning          Sticky Board · board           31 records',
      'itm_c9e402  Enterprise renewals  Client Tracker · pipeline      5 records · open',
      'itm_3be771  Northwind team       Client Tracker · contact list  1 record',
      'itm_0f6a13  Team Dashboard       Team Dashboard · dashboard     single',
      'brd_19ac03  Website relaunch     board',
      'art_77de10  Vendor comparison    artifact',
    ])
    expect(formatDataHuman('list', { items: [], nextCursor: null }, {})).toBe('No items.')
    const states = formatDataHuman('list', { items: [
      item('itm_000001', 'A', ['sticky-board', 'Sticky Board'], 'board', { archived: true, readOnly: 'archived' }),
      item('itm_000002', 'B', ['sticky-board', 'Sticky Board'], 'board', { readOnly: 'upgrade-failed' }),
      item('itm_000003', 'C', ['sticky-board', 'Sticky Board'], 'board', { missing: true }),
      item('itm_000004', 'D', ['sticky-board', 'Sticky Board'], 'board', { extension: { ...extension('sticky-board', 'Sticky Board'), installed: false } }),
    ], nextCursor: 'c_4' }, {}).split('\n')
    expect(states.map(line => line.split('  ').at(-1))).toStrictEqual(['0 records · archived', '0 records · read-only (upgrade-failed)', '0 records · missing', '0 records · extension removed', 'More: --cursor c_4'])
  })

  it('T-U-103 show prints the reference\'s five lines', () => {
    const result = {
      id: 'itm_7c2e19', name: 'Vendor renewal', description: 'Renewal terms and pricing for Northwind, due March 1.', extension: extension('sticky-board', 'Sticky Board'),
      kind: 'board', settings: {}, counts: { note: 12, group: 3 }, savedIn: 'workspace', path: '.cooperate/extensions/sticky-board/itm_7c2e19', formatVersion: 2, open: true, archived: false, readOnly: null,
      inControl: true, controlledBy: ['agent:vendor-renewal-prep'], updated: '2026-11-12T15:42:10Z', updatedBy: { kind: 'user' }, labels: LABELS,
    }
    expect(formatDataHuman('show', result, { item: 'Vendor renewal' }).split('\n')).toStrictEqual([
      'Vendor renewal (itm_7c2e19) · Sticky Board · board',
      'Description: Renewal terms and pricing for Northwind, due March 1.',
      'Records: 12 notes, 3 groups',
      'Saved in this workspace\'s own storage · open · you\'re in control',
      'Last change: 2026-11-12 15:42 by you (the user)',
    ])
    const other = formatDataHuman('show', { ...result, description: '', settings: { density: 'roomy', tags: ['a', 'b'] }, counts: { note: 1, group: 0 }, updatedBy: { kind: 'user', through: 'team-dashboard' } }, {}).split('\n')
    expect(other).toStrictEqual(['Vendor renewal (itm_7c2e19) · Sticky Board · board', 'Settings: density: roomy · tags: a, b', 'Records: 1 note', 'Saved in this workspace\'s own storage · open · you\'re in control', 'Last change: 2026-11-12 15:42 by you, through Team Dashboard'])
    expect(formatDataHuman('show', { ...result, counts: {}, labels: undefined, updatedBy: null }, {}).split('\n').slice(2)).toStrictEqual(['Records: none', 'Saved in this workspace\'s own storage · open · you\'re in control', 'Last change: 2026-11-12 15:42'])
  })

  it('T-U-104 records prints id, first line and the fields in a few words, then the count', () => {
    const record = (id: string, summary: string, fields: Record<string, unknown>, itemName = 'Vendor renewal') =>
      ({ id, kind: 'note', item: { id: 'itm_7c2e19', name: itemName }, fields: { ...fields, created: '2026-11-10T09:12:00Z', updated: '2026-11-12T15:40:02Z', updatedBy: AGENT }, summary })
    const inItem = { records: [
      record('note_3fa2c1', 'Northwind proposes a 12% uplift', { color: 'blue', x: 46, y: 58, tags: ['pricing'], group: 'group_a81b02' }),
      record('note_8b10e4', 'Ask about multi-year pricing', { color: 'blue', x: 214, y: 66, tags: ['pricing', 'follow-up'], group: 'group_a81b02' }),
      record('note_c2d977', 'Contoso is $6 a seat under them', { color: 'yellow', x: 380, y: 58, tags: ['pricing'], done: false }),
    ], total: 3, items: 1, nextCursor: null, labels: LABELS }
    expect(formatDataHuman('records', inItem, { item: 'itm_7c2e19', kind: 'note', where: ['tags~pricing'] }).split('\n')).toStrictEqual([
      'note_3fa2c1  Northwind proposes a 12% uplift  blue · pricing · group: group_a81b02',
      'note_8b10e4  Ask about multi-year pricing     blue · pricing, follow-up · group: group_a81b02',
      'note_c2d977  Contoso is $6 a seat under them  yellow · pricing',
      '3 notes',
    ])
    const across = { records: [record('note_3fa2c1', 'Northwind proposes a 12% uplift', { color: 'blue' }), record('note_e01b5a', 'Book the offsite venue', { color: 'yellow' }, 'Q1 planning')], total: 23, items: 4, nextCursor: 'c_2', labels: LABELS }
    expect(formatDataHuman('records', across, { extension: 'sticky-board', kind: 'note', where: ['created>=2026-11-05'], limit: 2 }).split('\n')).toStrictEqual([
      'note_3fa2c1  Northwind proposes a 12% uplift  Vendor renewal',
      'note_e01b5a  Book the offsite venue           Q1 planning',
      '23 notes in 4 boards',
      'More: --cursor c_2',
    ])
    expect(formatDataHuman('records', { records: [], total: 0, items: 0, nextCursor: null, labels: LABELS }, { item: 'itm_7c2e19' })).toBe('0 records')
    expect(formatDataHuman('records', { records: [], total: 1, items: 1, nextCursor: null }, { extension: 'x', kind: 'person' })).toBe('1 person in 1 item')
  })

  it('T-U-105 read prints the record as the reference does', () => {
    const result = {
      id: 'note_8b10e4', kind: 'note', item: { id: 'itm_7c2e19', name: 'Vendor renewal' },
      fields: { color: 'blue', x: 214, y: 66, w: 150, h: 96, tags: ['pricing', 'follow-up'], group: 'group_a81b02', created: '2026-11-10T09:14:00Z', updated: '2026-11-12T15:40:02Z', updatedBy: AGENT },
      links: { group: { id: 'group_a81b02', kind: 'group', label: 'Pricing', missing: false } }, body: 'Ask about multi-year pricing', attachments: [],
    }
    expect(formatDataHuman('read', result, { item: 'itm_7c2e19', record: 'note_8b10e4' }).split('\n')).toStrictEqual([
      'note_8b10e4 · note in Vendor renewal',
      'color: blue',
      'x: 214   y: 66   w: 150   h: 96',
      'tags: pricing, follow-up',
      'group: group_a81b02 (Pricing)',
      'created: 2026-11-10 09:14 · updated: 2026-11-12 15:40 by Vendor renewal prep (agent)',
      'attachments: (none)',
      '',
      'Ask about multi-year pricing',
    ])
    const other = formatDataHuman('read', { ...result, links: { group: { id: 'group_a81b02', kind: 'group', missing: true } }, attachments: [{ name: 'pricing-sheet.png', type: 'image/png', bytes: 182044 }, { name: 'b.pdf', type: 'application/pdf', bytes: 1 }], invalid: ['color'] }, {}).split('\n')
    expect(other.slice(4, 8)).toStrictEqual(['group: group_a81b02 (missing)', 'created: 2026-11-10 09:14 · updated: 2026-11-12 15:40 by Vendor renewal prep (agent)', 'attachments: pricing-sheet.png, b.pdf', 'invalid: color'])
  })

  it('T-U-106 history prints when, who and what, newest first, and how to get more', () => {
    const result = { entries: [
      { at: '2026-11-12T15:42:10Z', by: { kind: 'user' }, changes: [{ action: 'edit', record: 'note_8b10e4', kind: 'note', fields: ['body'] }] },
      { at: '2026-11-12T15:40:02Z', by: AGENT, changes: [{ action: 'add', record: 'note_8b10e4', kind: 'note' }, { action: 'edit', record: 'note_3fa2c1', kind: 'note', fields: ['group', 'x', 'y'] }] },
      { at: '2026-11-12T11:03:44Z', by: { kind: 'user', through: 'team-dashboard' }, changes: [{ action: 'edit', record: 'note_c2d977', kind: 'note', fields: ['tags'] }] },
      { at: '2026-11-11T17:20:00Z', by: { kind: 'user' }, changes: [{ action: 'new' }] },
    ], nextCursor: 'h_0412', labels: LABELS }
    expect(formatDataHuman('history', result, { item: 'itm_7c2e19', limit: 4 }).split('\n')).toStrictEqual([
      '2026-11-12 15:42  you                          edited note_8b10e4: body',
      '2026-11-12 15:40  Vendor renewal prep (agent)  added note_8b10e4 (note), edited note_3fa2c1: group, x, y',
      '2026-11-12 11:03  you, through Team Dashboard  edited note_c2d977: tags',
      '2026-11-11 17:20  you                          made the board',
      'More: --cursor h_0412',
    ])
    const every = { entries: [
      { at: '2026-11-12T10:00:00Z', by: { kind: 'cate', reason: 'upgrade' }, changes: [{ action: 'upgrade' }] },
      { at: '2026-11-12T09:00:00Z', by: AGENT, changes: [{ action: 'revert' }, { action: 'archive' }, { action: 'restore' }, { action: 'remove', record: 'group_77f3d1', kind: 'group' }] },
      { at: '2026-11-12T08:00:00Z', by: { kind: 'user' }, changes: [{ action: 'set', fields: ['name', 'description'] }, { action: 'set', fields: ['location'] }, { action: 'attach', record: 'note_3fa2c1', kind: 'note' }, { action: 'detach', record: 'note_3fa2c1', kind: 'note' }] },
      { at: '2026-11-12T07:00:00Z', by: { kind: 'file' }, changes: [{ action: 'edit', record: 'note_3fa2c1', kind: 'note' }] },
    ], nextCursor: null, labels: LABELS }
    expect(formatDataHuman('history', every, {}).split('\n')).toStrictEqual([
      '2026-11-12 10:00  Sticky Board (upgrade)       updated it to a new format',
      '2026-11-12 09:00  Vendor renewal prep (agent)  put back an earlier copy, archived it, restored it, removed group_77f3d1 (group)',
      '2026-11-12 08:00  you                          changed name, description, moved it to a folder in the workspace, attached a file to note_3fa2c1, took a file off note_3fa2c1',
      '2026-11-12 07:00  a file edit                  edited note_3fa2c1',
    ])
    expect(formatDataHuman('history', { entries: [], nextCursor: null }, {})).toBe('No changes.')
  })

  it('T-U-097 each change command prints the reference\'s line', () => {
    expect(formatDataHuman('join', { pending: true, item: { id: 'itm_7c2e19', name: 'Vendor renewal' }, requestId: 'int_5e02c1' }, { item: 'Vendor renewal' }))
      .toBe('Asked for control of Vendor renewal (itm_7c2e19). The user will answer under Needs input.')
    expect(formatDataHuman('new', { item: { id: 'itm_d4e8f0', name: 'Partner pilots', extension: { id: 'client-tracker', name: 'Client Tracker', version: 2 }, kind: 'pipeline', savedIn: 'workspace', open: true, inControl: true } }, {}))
      .toBe('Made Partner pilots (itm_d4e8f0), a pipeline in Client Tracker. Open beside this chat; you\'re in control.')
    expect(formatDataHuman('new', { item: { id: 'itm_d4e8f0', name: 'Ideas', extension: { id: 'x', name: 'X', version: 1 }, kind: 'outline' } }, {})).toContain(', an outline in X.')
    expect(formatDataHuman('set', { item: { id: 'itm_7c2e19', name: 'Northwind renewal', description: '', settings: {} }, labels: { changed: ['name'], renamedFrom: 'Vendor renewal' } }, {}))
      .toBe('Renamed Vendor renewal to Northwind renewal (itm_7c2e19).')
    expect(formatDataHuman('set', { item: { id: 'itm_7c2e19', name: 'Northwind renewal', description: 'x', settings: {} }, labels: { changed: ['name', 'description'], renamedFrom: 'Vendor renewal' } }, {}))
      .toBe('Renamed Vendor renewal to Northwind renewal (itm_7c2e19). Also changed: description.')
    expect(formatDataHuman('add', { record: { id: 'note_b7713c', kind: 'note', fields: {}, body: '' }, labels: { item: 'Vendor renewal' } }, { item: 'itm_7c2e19' })).toBe('Added note_b7713c to Vendor renewal.')
    expect(formatDataHuman('add', { record: { id: 'note_b7713c', kind: 'note', fields: {}, body: '' } }, { item: 'itm_7c2e19' })).toBe('Added note_b7713c to itm_7c2e19.')
    expect(formatDataHuman('edit', { record: { id: 'note_8b10e4', kind: 'note', fields: {}, body: '' }, changed: ['color', 'group'] }, {})).toBe('Edited note_8b10e4: color, group.')
    expect(formatDataHuman('remove', { removed: { id: 'group_77f3d1', kind: 'group' }, linkedFrom: 2, labels: { item: 'Vendor renewal', linkedFrom: '2 notes' } }, {}))
      .toBe('Removed group_77f3d1 (group) from Vendor renewal. 2 notes linked to it now show no group.')
    expect(formatDataHuman('remove', { removed: { id: 'group_77f3d1', kind: 'group' }, linkedFrom: 1, labels: { linkedFrom: '1 note' } }, { item: 'Vendor renewal' }))
      .toBe('Removed group_77f3d1 (group) from Vendor renewal. 1 note linked to it now shows no group.')
    expect(formatDataHuman('remove', { removed: { id: 'group_77f3d1', kind: 'group' }, linkedFrom: 3 }, { item: 'Vendor renewal' })).toBe('Removed group_77f3d1 (group) from Vendor renewal. 3 records linked to it now show no group.')
    expect(formatDataHuman('attach', { record: 'note_3fa2c1', attachment: { name: 'pricing-sheet.png', type: 'image/png', bytes: 182044 } }, {})).toBe('Attached pricing-sheet.png to note_3fa2c1.')
    expect(formatDataHuman('detach', { record: 'note_3fa2c1', detached: 'pricing-sheet.png' }, {})).toBe('Took pricing-sheet.png off note_3fa2c1 and deleted the copy.')
    expect(formatDataHuman('apply', { applied: 4, added: [{ ref: 'g1', id: 'group_c00e12', kind: 'group' }], edited: ['note_3fa2c1', 'note_8b10e4'], removed: ['note_e5a001'], labels: { item: 'Vendor renewal' } }, {}))
      .toBe('Applied 4 changes to Vendor renewal: 1 added, 2 edited, 1 removed.')
    expect(formatDataHuman('apply', { applied: 1, added: [], edited: ['note_3fa2c1'], removed: [] }, { item: 'itm_7c2e19' })).toBe('Applied 1 change to itm_7c2e19: 0 added, 1 edited, 0 removed.')
    // A result with no names beside it (a host that sent none) still prints a whole line from the result and the arguments.
    expect(formatDataHuman('set', { item: { id: 'itm_7c2e19', name: 'Northwind renewal', description: '', settings: {} } }, {})).toBe('Changed Northwind renewal (itm_7c2e19).')
    expect(formatDataHuman('list', { items: [{ id: 'itm_0f6a13', name: 'Team Dashboard', extension: { id: 'team-dashboard', name: 'Team Dashboard', version: 1, installed: true }, kind: 'dashboard', records: 0, inControl: true }], nextCursor: null }, {}))
      .toBe('itm_0f6a13  Team Dashboard  Team Dashboard · dashboard  0 records · in control')
    expect(formatDataHuman('archive', { item: { id: 'itm_88a1f3', name: 'Conference follow-ups', archived: true } }, {})).toBe('Archived Conference follow-ups (itm_88a1f3). It\'s listed under Archived in Open…, with Restore.')
    expect(formatDataHuman('restore', { item: { id: 'itm_88a1f3', name: 'Conference follow-ups', archived: false } }, {})).toBe('Restored Conference follow-ups (itm_88a1f3).')
  })

  it('T-U-117 T-U-118: backups and revert print the lines of §7.2', () => {
    expect(formatDataHuman('backups', { backups: [{ id: 'bk_0412a1', formatVersion: 1, at: '2026-11-12T10:20:00Z' }] }, { item: 'itm_51d0aa' })).toBe('bk_0412a1  format 1  2026-11-12 10:20\n1 backup')
    expect(formatDataHuman('backups', { backups: [] }, {})).toBe('No backups')
    expect(formatDataHuman('revert', { item: { id: 'itm_51d0aa', name: 'Q1 planning', formatVersion: 2 }, revertedTo: 'bk_0412a1', upgraded: true, labels: { revertedToAt: '2026-11-12T10:20:00Z' } }, { item: 'itm_51d0aa', backup: 'bk_0412a1' }))
      .toBe('Reverted Q1 planning (itm_51d0aa) to the copy from 2026-11-12 10:20, then updated it to format 2.')
    expect(formatDataHuman('revert', { item: { id: 'itm_51d0aa', name: 'Q1 planning', formatVersion: 2 }, revertedTo: 'bk_0412a1', upgraded: false }, {})).toBe('Reverted Q1 planning (itm_51d0aa) to the copy bk_0412a1.')
  })

  it('T-U-102 describe prints the header, kinds of item, each record kind\'s fields, reads and changes, and the guide', () => {
    const result = {
      extension: { id: 'sticky-board', name: 'Sticky Board', version: 4, whenToUse: 'Loose notes that belong together but aren\'t tasks yet: ideas, questions to follow up, things heard in a meeting. One board per topic.' },
      itemKinds: [{ kind: 'board', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, recordKinds: ['note', 'group'] }],
      recordKinds: {
        note: { fields: [
          { name: 'id', meaning: 'The note\'s id', type: 'text', required: false, setBy: 'cate', changeable: false },
          { name: 'color', meaning: 'Paper color', type: 'choice', allowed: ['yellow', 'pink', 'blue', 'green'], required: false, changeable: true },
          { name: 'x', meaning: 'Position on the board, across', type: 'number', required: true, changeable: true },
          { name: 'w', meaning: 'Width', type: 'number', min: 80, max: 600, required: false, changeable: true },
          { name: 'tags', meaning: 'Labels', type: 'list', of: 'text', required: false, changeable: true },
          { name: 'group', meaning: 'The group it belongs to', type: 'link', to: { kind: 'group', scope: 'same-item' }, required: false, changeable: true },
          { name: 'updatedBy', meaning: 'Who last changed it', type: 'text', required: false, setBy: 'cate', changeable: false },
        ], body: { meaning: 'The note\'s text', type: 'markdown', required: true } },
        group: { fields: [{ name: 'name', meaning: 'The group\'s name', type: 'text', required: true, changeable: true }] },
      },
      reads: [], changes: [], item: null,
    }
    expect(formatDataHuman('describe', result, { target: 'sticky-board' }).split('\n')).toStrictEqual([
      'Sticky Board · version 4',
      'When to use it: Loose notes that belong together but aren\'t tasks yet: ideas,',
      'questions to follow up, things heard in a meeting. One board per topic.',
      '',
      'Kinds of item',
      '  board   New, Open, Rename, Archive, Delete   records: note, group',
      '',
      'note',
      `  id         The note's id                  text          set by ${BRAND.name}`,
      '  color      Paper color                    choice        yellow, pink, blue, green',
      '  x          Position on the board, across  number        required',
      '  w          Width                          number        80 to 600',
      '  tags       Labels                         list of text',
      '  group      The group it belongs to        link → group  same item',
      `  updatedBy  Who last changed it            text          set by ${BRAND.name}`,
      '  (body)     The note\'s text                markdown      required',
      '',
      'group',
      '  name  The group\'s name  text  required',
      '',
      'Reads: nothing from other extensions. Changes: nothing in other extensions.',
    ])
    const withItem = formatDataHuman('describe', { ...result, item: { id: 'itm_7c2e19', name: 'Vendor renewal', kind: 'board' }, extension: { ...result.extension, installed: false },
      reads: [{ extension: 'client-tracker', kinds: ['deal'] }, { extension: 'sticky-board', kinds: ['note'] }], changes: [{ extension: 'client-tracker', kinds: ['deal'] }] }, {}).split('\n')
    expect(withItem.slice(0, 2)).toStrictEqual(['Sticky Board · version 4 · removed', 'Item: Vendor renewal (itm_7c2e19) · board'])
    expect(withItem.at(-1)).toBe('Reads: deal in client-tracker; note in sticky-board. Changes: deal in client-tracker.')
  })

  it('T-U-095 every data command has a human output, and nothing in it says "app" or "Pi"', () => {
    for (const command of DATA_COMMAND_NAMES) {
      const text = formatDataHuman(command, {}, {})
      expect(text).toBeTypeOf('string')
      expect(text.trim().startsWith('{'), command).toBe(false)
      expect(text, command).not.toMatch(/\b(app|apps|Pi)\b/)
    }
    expect(formatDataHuman('unknown-command', { a: 1 }, {})).toBe('{\n  "a": 1\n}')
  })
})
