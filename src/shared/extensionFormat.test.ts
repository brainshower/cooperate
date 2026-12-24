import { describe, expect, it, vi } from 'vitest'

vi.mock(import('./dataFormat'), () => ({ formatDataHuman: vi.fn((command: string) => `<data ${command}>`) }))
import { formatDataHuman } from './dataFormat'
import { formatExtensionHuman } from './extensionFormat'
import { cliText } from './i18n/cliText'

describe('cooperate extension, printed for people (REQ-024.4)', () => {
  it('list: id, name, version and source in aligned columns, as in the reference', () => {
    expect(formatExtensionHuman('list', { extensions: [
      { id: 'sticky-board', name: 'Sticky Board', version: 4, source: '~/.cooperate/apps/sticky-board', access: ['Show notifications'] },
      { id: 'client-tracker', name: 'Client Tracker', version: 2, source: '~/.cooperate/apps/client-tracker' },
      { id: 'team-dashboard', name: 'Team Dashboard', version: 3, source: '~/.cooperate/apps/team-dashboard' },
    ] }, {})).toBe([
      'sticky-board    Sticky Board    version 4  ~/.cooperate/apps/sticky-board',
      'client-tracker  Client Tracker  version 2  ~/.cooperate/apps/client-tracker',
      'team-dashboard  Team Dashboard  version 3  ~/.cooperate/apps/team-dashboard',
    ].join('\n'))
  })

  it('list: versions of different lengths keep the source column aligned; nothing installed says so', () => {
    expect(formatExtensionHuman('list', { extensions: [{ id: 'a', name: 'A', version: 12, source: '~/a' }, { id: 'bb', name: 'B', version: 3, source: '~/bb' }] }, {}))
      .toBe('a   A  version 12  ~/a\nbb  B  version 3   ~/bb')
    expect(formatExtensionHuman('list', { extensions: [] }, {})).toBe('(no extensions)')
    expect(formatExtensionHuman('list', null, {})).toBe('(no extensions)')
  })

  it('describe: the data describe layout, then source, version and access', () => {
    const result = { extension: { id: 'sticky-board', name: 'Sticky Board', version: 4 }, itemKinds: [], recordKinds: {},
      source: '~/.cooperate/apps/sticky-board', version: 4, access: ['Read files in your workspaces', 'Show notifications'] }
    const args = { extension: 'sticky-board' }
    expect(formatExtensionHuman('describe', result, args)).toBe([
      '<data describe>',
      '',
      'Source: ~/.cooperate/apps/sticky-board',
      'Version: 4',
      'Access',
      '  Read files in your workspaces',
      '  Show notifications',
    ].join('\n'))
    expect(formatDataHuman).toHaveBeenLastCalledWith('describe', result, args)
  })

  it('describe: no access says none', () => {
    expect(formatExtensionHuman('describe', { extension: { id: 'x', name: 'X', version: 1 }, source: '~/x', access: [] }, {}))
      .toBe('<data describe>\n\nSource: ~/x\nVersion: 1\nAccess: none')
  })

  it('add: a replace that waits for the user names the versions and what is new', () => {
    expect(formatExtensionHuman('add', { status: 'pending', extension: { id: 'client-tracker', name: 'Client Tracker' }, installedVersion: 2, newVersion: 3, moreAccess: ['Change deals in Client Tracker'], requestId: 'int_a91c44' }, {}))
      .toBe('Waiting for the user: the Replace card for Client Tracker (version 2 → 3) is in the chat. It can now: change deals in Client Tracker (new).')
    expect(formatExtensionHuman('add', { status: 'pending', extension: { id: 'x', name: 'X' }, installedVersion: 2, newVersion: 3, moreAccess: ['Read notes in Sticky Board', 'Show notifications'] }, {}))
      .toBe('Waiting for the user: the Replace card for X (version 2 → 3) is in the chat. It can now: read notes in Sticky Board (new), show notifications (new).')
    expect(formatExtensionHuman('add', { status: 'pending', extension: { id: 'x', name: 'X' }, installedVersion: 2, newVersion: 3, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the Replace card for X (version 2 → 3) is in the chat.')
  })

  it('add: a first install, an install that needed no approval, and unchanged code', () => {
    expect(formatExtensionHuman('add', { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: null, newVersion: 1, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the Install card for Sticky Board (version 1) is in the chat.')
    expect(formatExtensionHuman('add', { status: 'installed', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: 4, newVersion: 5 }, {})).toBe('Installed Sticky Board (version 5).')
    expect(formatExtensionHuman('add', { status: 'unchanged', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: 4, newVersion: 4 }, {})).toBe('Sticky Board is unchanged (version 4).')
  })

  it('T-U-021 add from a caller with no chat says the request is under Needs input, and keeps what the new version can now do', () => {
    const base = { status: 'pending', labels: { needsInput: true }, requestId: 'int_a91c44' }
    expect(formatExtensionHuman('add', { ...base, extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: null, newVersion: 1, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the request to install Sticky Board (version 1) is under Needs input.')
    expect(formatExtensionHuman('add', { ...base, extension: { id: 'x', name: 'X' }, installedVersion: 2, newVersion: 3, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the request to replace X (version 2 → 3) is under Needs input.')
    expect(formatExtensionHuman('add', { ...base, extension: { id: 'client-tracker', name: 'Client Tracker' }, installedVersion: 2, newVersion: 3, moreAccess: ['Change deals in Client Tracker'] }, {}))
      .toBe('Waiting for the user: the request to replace Client Tracker (version 2 → 3) is under Needs input. It can now: change deals in Client Tracker (new).')
  })

  it('T-U-021 only a pending request with no chat is worded that way; anything else in that field keeps the chat wording', () => {
    const extension = { id: 'sticky-board', name: 'Sticky Board' }
    expect(formatExtensionHuman('add', { status: 'pending', labels: { needsInput: false }, extension, installedVersion: null, newVersion: 1, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the Install card for Sticky Board (version 1) is in the chat.')
    expect(formatExtensionHuman('add', { status: 'pending', labels: { needsInput: 'yes' }, extension, installedVersion: 1, newVersion: 2, moreAccess: [] }, {}))
      .toBe('Waiting for the user: the Replace card for Sticky Board (version 1 → 2) is in the chat.')
    expect(formatExtensionHuman('add', { status: 'installed', needsInput: true, extension, installedVersion: null, newVersion: 1 }, {})).toBe('Installed Sticky Board (version 1).')
  })

  it('open: the item, the record it landed on, and whether it was already open', () => {
    const opened = { panelId: 'pnl_6f10ab', item: { id: 'itm_3be771', name: 'Northwind team' }, record: 'person_d1a2b3', focused: false, alreadyOpen: false }
    expect(formatExtensionHuman('open', opened, { target: 'itm_3be771', record: 'person_d1a2b3' })).toBe('Opened Northwind team (itm_3be771) at person_d1a2b3, beside this chat.')
    expect(formatExtensionHuman('open', { ...opened, record: null }, { target: 'itm_3be771' })).toBe('Opened Northwind team (itm_3be771), beside this chat.')
    expect(formatExtensionHuman('open', { ...opened, alreadyOpen: true, focused: true }, {})).toBe('Northwind team (itm_3be771) is already open. Revealed it at person_d1a2b3.')
    expect(formatExtensionHuman('open', { ...opened, record: undefined, alreadyOpen: true }, {})).toBe('Northwind team (itm_3be771) is already open. Revealed it.')
  })

  it('reload: how many open panels, of which extension and version', () => {
    expect(formatExtensionHuman('reload', { extension: 'sticky-board', name: 'Sticky Board', version: 5, reloaded: ['pnl_6f10ab', 'pnl_91cc02'] }, { extension: 'sticky-board' })).toBe('Reloaded 2 open panels of Sticky Board (version 5).')
    expect(formatExtensionHuman('reload', { extension: { id: 'sticky-board', name: 'Sticky Board' }, version: 5, reloaded: ['pnl_6f10ab'] }, {})).toBe('Reloaded 1 open panel of Sticky Board (version 5).')
    // The reference result carries the id only; the id is then what is printed.
    expect(formatExtensionHuman('reload', { extension: 'sticky-board', version: 5, reloaded: ['a', 'b'] }, {})).toBe('Reloaded 2 open panels of sticky-board (version 5).')
    expect(formatExtensionHuman('reload', { extension: 'sticky-board', name: 'Sticky Board', version: 5, reloaded: [] }, {})).toBe('Sticky Board has no open panels to reload (version 5).')
  })

  it('screenshot: the file and size, each error, then the outline block', () => {
    expect(formatExtensionHuman('screenshot', { path: '/Users/me/.cooperate/tmp/sticky-board-420.png', width: 420, height: 640,
      errors: [{ message: "TypeError: Cannot read properties of undefined (reading 'x')", line: 212 }], loadFailures: [],
      outline: 'toolbar: + Note, + Group, All, pricing, legal, follow-up\ngroup "Pricing": 3 notes\ngroup "Contract": 2 notes\n2 notes not in a group', timedOut: false }, {})).toBe([
      '/Users/me/.cooperate/tmp/sticky-board-420.png (420×640)',
      "error: TypeError: Cannot read properties of undefined (reading 'x') (line 212)",
      'outline:',
      '  toolbar: + Note, + Group, All, pricing, legal, follow-up',
      '  group "Pricing": 3 notes',
      '  group "Contract": 2 notes',
      '  2 notes not in a group',
    ].join('\n'))
  })

  it('screenshot: failed loads, a timeout and a blank render are all said', () => {
    expect(formatExtensionHuman('screenshot', { path: '/tmp/s.png', width: 600, height: 0, errors: [{ message: 'Boom' }], loadFailures: ['./fonts/caveat.woff2'], outline: '', timedOut: true }, {})).toBe([
      '/tmp/s.png (600×0) · timed out',
      'error: Boom',
      'failed to load: ./fonts/caveat.woff2',
      'outline: (empty: the panel rendered blank)',
    ].join('\n'))
  })

  it('logs: one aligned line per entry, as in the reference, then the server state', () => {
    expect(formatExtensionHuman('logs', { entries: [
      { at: '2026-11-12T16:10:03Z', source: { kind: 'panel', panelId: 'pnl_6f10ab' }, level: 'error', message: "TypeError: Cannot read properties of undefined (reading 'x')", file: 'index.js', line: 212 },
      { at: '2026-11-12T16:10:03.412Z', source: { kind: 'panel', panelId: 'pnl_6f10ab' }, level: 'load', message: 'failed: ./fonts/caveat.woff2 (404)' },
      { at: '2026-11-12T16:10:04Z', source: { kind: 'server' }, level: 'exit', message: 'code 1' },
    ], server: { state: 'stopped', exitCode: 1 } }, {})).toBe([
      "2026-11-12 16:10:03  panel pnl_6f10ab  error   TypeError: Cannot read properties of undefined (reading 'x') (index.js:212)",
      '2026-11-12 16:10:03  panel pnl_6f10ab  load    failed: ./fonts/caveat.woff2 (404)',
      '2026-11-12 16:10:04  server            exit    code 1',
      'server: stopped (exit code 1)',
    ].join('\n'))
  })

  it('logs: nothing reported, a line with no file, and an extension with no server', () => {
    expect(formatExtensionHuman('logs', { entries: [] }, {})).toBe('(no log entries)')
    expect(formatExtensionHuman('logs', { entries: [], server: { state: 'running' } }, {})).toBe('(no log entries)\nserver: running')
    expect(formatExtensionHuman('logs', { entries: [{ at: '2026-11-12T16:10:03Z', source: { kind: 'panel', panelId: 'pnl_1' }, level: 'unresponsive', message: 'The panel stopped answering', line: 9 }] }, {}))
      .toBe('2026-11-12 16:10:03  panel pnl_1  unresponsive  The panel stopped answering (line 9)')
  })

  it('call: a dry run, the changes, a refresh and a result summary', () => {
    expect(formatExtensionHuman('call', { ok: true, action: 'log-call', plan: [{ op: 'add' }] }, { action: 'log-call' }))
      .toBe(`${cliText('extensionOutput.dryRun', { title: 'log-call' })}\n${JSON.stringify([{ op: 'add' }], null, 2)}`)
    expect(formatExtensionHuman('call', { ok: true, action: 'log-call', changed: ['a', 'b'], change: 'ch_1' }, {}))
      .toBe(`log-call: ${cliText('extensionOutput.changes_other', { count: 2 })}\n${cliText('extensionOutput.change', { change: 'ch_1' })}`)
    expect(formatExtensionHuman('call', { ok: true, action: 'refresh', changed: [] }, {})).toBe(cliText('extensionOutput.refreshed'))
    expect(formatExtensionHuman('call', { ok: true, action: 'list', changed: [], result: [1] }, {})).toBe(`list: ${cliText('extensionOutput.results_one', { count: 1 })}`)
    expect(formatExtensionHuman('call', { ok: true, action: 'list', changed: [], result: [1, 2] }, {})).toBe(`list: ${cliText('extensionOutput.results_other', { count: 2 })}`)
    expect(formatExtensionHuman('call', { ok: true, action: 'clear', changed: [] }, {})).toBe(cliText('extensionOutput.done', { title: 'clear' }))
  })

  it('a command it does not know prints the result as JSON', () => {
    expect(formatExtensionHuman('remove', { ok: true }, {})).toBe('{"ok":true}')
  })
})
