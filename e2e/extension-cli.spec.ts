// Extensions — what `cooperate extension add` says about a folder that fails the checks, every `cooperate data` command's human and --json output, the extension commands' --json and a replace that waits under Needs input, and an Allow on an item that became read-only — Phase 18, stage 3a (REQ-006, REQ-007, REQ-024, REQ-036, REQ-041)
// Test Plan: extensions §4.2.2, §4.2.3, §4.4.1, §4.6.1, §4.6.6
// The commands run from a terminal agent (no chat); their output is checked against
// the command reference (app-building-flow.md "### Command reference").
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { agentTerminal, cateJson, cateRun, installFixture, launchExtensionFixture, parseRefusal, writeFixtureExtension, type ExtensionFixture } from './fixtures/extensions'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture() })

test.afterEach(async () => { await f?.close() })

const ITEM = /^itm_[0-9a-f]{6}$/
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
const SHORT_TIME = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2}`
const run = (...args: string[]) => runCate(f.page, f.terminal, 'data', ...args)
const json = <T = Record<string, any>>(...args: string[]) => cateJson<T>(f, f.terminal, 'data', ...args)

test('T-E-003 extension add of a folder that fails the checks prints the first problem and exits 1; --json lists every problem', async () => {
  const folder = writeFixtureExtension(f.home, 'invalid-fixture')
  const human = await cateRun(f, f.terminal, 'extension', 'add', folder)
  expect(human.code, human.output).toBe(1)
  expect(human.output).toMatch(/^cooperate: cate\.extension\.add: invalid-extension: manifest\.json: \S.*$/m)

  const json = await cateRun(f, f.terminal, 'extension', 'add', folder, '--json')
  expect(json.code, json.output).toBe(1)
  const refusal = parseRefusal(json.output) as unknown as { ok: boolean; code: string; message: string; problems: Array<{ file: string; path?: string; message: string }> }
  expect(refusal).toMatchObject({ ok: false, code: 'invalid-extension' })
  // The message is the first problem, as the human line printed it.
  const first = refusal.problems[0]
  expect(refusal.message).toBe([first.file, first.path, first.message].filter(Boolean).join(': '))
  expect(human.output).toContain(refusal.message)
  // Every problem of the fixture, not only the first: the missing entry page,
  // and one for each thing wrong in its manifest.
  expect(refusal.problems).toContainEqual({ file: 'index.html', message: 'missing' })
  expect(refusal.problems.map(problem => problem.path ?? problem.file).sort()).toEqual([
    'cateApi.0', 'data.itemKinds.board.actions', 'data.itemKinds.board.records', 'data.recordKinds.note.fields.color',
    'data.recordKinds.note.fields.id', 'data.recordKinds.note.fields.w', 'data.upgrade', 'index.html', 'panels',
  ])
  const messageAt = (at: string) => refusal.problems.find(problem => problem.path === at)?.message ?? ''
  expect(messageAt('data.recordKinds.note.fields.color')).toBe('"allowed" must list at least one value')
  // A declaration can't widen a rule: an action of its own, a field the app sets.
  expect(messageAt('data.itemKinds.board.actions')).toContain('"delete-by-agent" is not an action')
  expect(messageAt('data.recordKinds.note.fields.id')).toContain('can\'t be declared')
  expect(messageAt('panels')).toBe('must declare exactly one panel')
  expect(refusal.problems.filter(problem => problem.message === '')).toEqual([])

  // Nothing was installed, and nothing is waiting for the user.
  expect((await cateJson<{ extensions: Array<{ id: string }> }>(f, f.terminal, 'extension', 'list')).extensions.map(row => row.id)).not.toContain('invalid-fixture')
  await expect(f.page.locator('[data-install-approval-request]')).toHaveCount(0)
})

test('T-E-017 each cooperate data command prints the reference\'s human rows and --json shape', async () => {
  test.setTimeout(300_000)
  await installFixture(f, 'notes-fixture')
  // What earlier commands made, for the later ones.
  let item = ''
  let groupId = ''
  let noteId = ''
  let legal = ''
  let doomed = ''

  await test.step('data new', async () => {
    const made = await json('new', 'notes-fixture', 'Vendor renewal', '--description', 'Renewal terms')
    expect(made.item).toMatchObject({ name: 'Vendor renewal', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1 }, kind: 'board', savedIn: 'workspace', open: true, inControl: true })
    expect(made.item.id).toMatch(ITEM)
    item = made.item.id as string
    const madeHuman = await run('new', 'Notes Fixture', 'Q1 planning')
    expect(madeHuman).toMatch(/^Made Q1 planning \(itm_[0-9a-f]{6}\), a board in Notes Fixture\. Open beside this chat; you're in control\.$/m)
  })

  await test.step('data add', async () => {
    const group = await json('add', item, 'group', '--set', 'name=Pricing', '--set', 'color=blue')
    expect(group.record).toMatchObject({ kind: 'group', fields: { name: 'Pricing', color: 'blue', updatedBy: { kind: 'agent' } } })
    // --json prints the host result as it is: exactly the reference's keys, with nothing for the human rows beside them.
    expect(Object.keys(group)).toEqual(['record'])
    expect(group.record.id).toMatch(/^group_[0-9a-f]{6}$/)
    groupId = group.record.id as string
    const note = await json('add', item, 'note', '--set', 'color=blue', '--set', 'x=46', '--set', 'y=58', '--set', 'tags=pricing,legal', '--set', `group=${groupId}`, '--body', 'Northwind proposes a 12% uplift')
    expect(note.record).toMatchObject({ kind: 'note', fields: { color: 'blue', x: 46, y: 58, tags: ['pricing', 'legal'], group: groupId }, body: 'Northwind proposes a 12% uplift' })
    expect(note.record.fields.created).toMatch(TIME)
    expect(note.record.fields.updated).toMatch(TIME)
    expect(Object.keys(note.record.fields.updatedBy).sort()).toEqual(['id', 'kind', 'name'])
    noteId = note.record.id as string
    expect(await run('add', item, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Ask about multi-year pricing'))
      .toMatch(/^Added note_[0-9a-f]{6} to Vendor renewal\.$/m)
    // A refused value names the field and the reason.
    const refusedHuman = await cateRun(f, f.terminal, 'data', 'add', item, 'note', '--set', 'color=purple', '--set', 'x=10', '--set', 'y=10', '--body', 'x')
    expect(refusedHuman.code).toBe(1)
    expect(refusedHuman.output).toContain('cooperate: cate.data.add: field-invalid: color must be one of yellow, pink, blue, green')
    const refusedJson = await cateRun(f, f.terminal, 'data', 'add', item, 'note', '--set', 'color=purple', '--set', 'x=10', '--set', 'y=10', '--body', 'x', '--json')
    expect(refusedJson.code).toBe(1)
    expect(parseRefusal(refusedJson.output)).toMatchObject({
      ok: false, code: 'field-invalid', field: 'color', allowed: ['yellow', 'pink', 'blue', 'green'], message: 'color must be one of yellow, pink, blue, green',
    })
  })

  await test.step('data list', async () => {
    const listed = await json('list')
    const row = listed.items.find((candidate: { id: string }) => candidate.id === item)
    expect(Object.keys(listed)).toEqual(['items', 'nextCursor'])
    expect(Object.keys(row)).toEqual(['id', 'name', 'extension', 'kind', 'records', 'savedIn', 'path', 'open', 'archived', 'readOnly', 'inControl', 'updated'])
    expect(row).toMatchObject({ name: 'Vendor renewal', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1, installed: true }, kind: 'board', records: 3,
      savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${item}`, open: true, archived: false, readOnly: null, inControl: true })
    expect(row.updated).toMatch(TIME)
    expect(listed).toHaveProperty('nextCursor', null)
    expect(await run('list')).toMatch(new RegExp(`^${item}\\s+Vendor renewal\\s+Notes Fixture · board\\s+3 records · open · in control$`, 'm'))
  })

  await test.step('data describe', async () => {
    const described = await json('describe', 'notes-fixture')
    expect(described.extension).toMatchObject({ id: 'notes-fixture', name: 'Notes Fixture', version: 1 })
    expect(described.extension.whenToUse).toContain('Loose notes')
    expect(described.itemKinds).toEqual([expect.objectContaining({ kind: 'board', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, recordKinds: ['note', 'group'] })])
    const fields = described.recordKinds.note.fields as Array<Record<string, unknown>>
    expect(fields.find(field => field.name === 'id')).toMatchObject({ type: 'text', setBy: 'cate', changeable: false })
    expect(fields.find(field => field.name === 'color')).toMatchObject({ meaning: 'Paper color', type: 'choice', allowed: ['yellow', 'pink', 'blue', 'green'], required: false, changeable: true })
    expect(fields.find(field => field.name === 'x')).toMatchObject({ type: 'number', required: true, changeable: true })
    expect(fields.find(field => field.name === 'w')).toMatchObject({ type: 'number', min: 80, max: 600 })
    expect(fields.find(field => field.name === 'tags')).toMatchObject({ type: 'list', of: 'text' })
    expect(fields.find(field => field.name === 'group')).toMatchObject({ type: 'link', to: { kind: 'group', scope: 'same-item' } })
    expect(fields.find(field => field.name === 'updatedBy')).toMatchObject({ setBy: 'cate', changeable: false })
    expect(described.recordKinds.note.body).toMatchObject({ meaning: 'The note\'s text', type: 'markdown', required: true })
    expect(described).toMatchObject({ reads: [], changes: [], item: null })
    expect(described).not.toHaveProperty('guide')
    expect((await json('describe', item)).item).toEqual({ id: item, name: 'Vendor renewal', kind: 'board' })
    const describedHuman = await run('describe', 'notes-fixture')
    expect(describedHuman).toMatch(/^Notes Fixture · version 1$/m)
    expect(describedHuman).toMatch(/^When to use it: Loose notes/m)
    expect(describedHuman).toMatch(/^Kinds of item$/m)
    expect(describedHuman).toMatch(/^ {2}board\s+New, Open, Rename, Archive, Delete\s+records: note, group$/m)
    expect(describedHuman).toMatch(/^ {2}color\s+Paper color\s+choice\s+yellow, pink, blue, green$/m)
    expect(describedHuman).toMatch(/^ {2}id\s+.*text\s+set by \S+$/m)
    expect(describedHuman).toMatch(/^ {2}group\s+The group it belongs to\s+link → group\s+same item$/m)
    expect(describedHuman).toMatch(/^ {2}\(body\)\s+The note's text\s+markdown\s+required$/m)
    expect(describedHuman).toMatch(/^Reads: nothing from other extensions\. Changes: nothing in other extensions\.$/m)
    expect(describedHuman).not.toContain('Keep related notes on one board')
  })

  await test.step('data show', async () => {
    const shown = await json('show', 'Vendor renewal')
    expect(Object.keys(shown)).toEqual(['id', 'name', 'description', 'extension', 'kind', 'settings', 'counts', 'savedIn', 'path', 'formatVersion', 'open', 'archived', 'readOnly', 'inControl', 'controlledBy', 'updated', 'updatedBy'])
    expect(shown).toMatchObject({ id: item, name: 'Vendor renewal', description: 'Renewal terms', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1, installed: true },
      kind: 'board', settings: {}, counts: { note: 2, group: 1 }, savedIn: 'workspace', path: `.cooperate/extensions/notes-fixture/${item}`, formatVersion: 1,
      open: true, archived: false, readOnly: null, inControl: true, updatedBy: { kind: 'agent' } })
    expect(shown.controlledBy).toHaveLength(1)
    expect(shown.updated).toMatch(TIME)
    const shownHuman = await run('show', item)
    expect(shownHuman).toMatch(new RegExp(`^Vendor renewal \\(${item}\\) · Notes Fixture · board$`, 'm'))
    expect(shownHuman).toMatch(/^Description: Renewal terms$/m)
    expect(shownHuman).toMatch(/^Records: 2 notes, 1 group$/m)
    expect(shownHuman).toMatch(/^Saved in this workspace's own storage · open · you're in control$/m)
    expect(shownHuman).toMatch(new RegExp(`^Last change: ${SHORT_TIME} by .+ \\(agent\\)$`, 'm'))
  })

  await test.step('data records', async () => {
    const records = await json('records', item, '--kind', 'note', '--where', 'tags~pricing')
    expect(records).toMatchObject({ total: 1, items: 1, nextCursor: null })
    expect(Object.keys(records)).toEqual(['records', 'total', 'items', 'nextCursor'])
    expect(records.records).toEqual([expect.objectContaining({ id: noteId, kind: 'note', item: { id: item, name: 'Vendor renewal' }, summary: 'Northwind proposes a 12% uplift' })])
    expect(records.records[0].fields).toMatchObject({ color: 'blue', x: 46, y: 58, tags: ['pricing', 'legal'], group: groupId })
    expect(records.records[0]).not.toHaveProperty('body')
    const recordsHuman = await run('records', item, '--kind', 'note', '--where', 'tags~pricing')
    expect(recordsHuman).toMatch(new RegExp(`^${noteId}\\s+Northwind proposes a 12% uplift\\s+blue · pricing, legal · group: ${groupId}$`, 'm'))
    expect(recordsHuman).toMatch(/^1 note$/m)
    const across = await json('records', '--extension', 'notes-fixture', '--kind', 'note')
    expect(across).toMatchObject({ total: 2, items: 1 })
    expect(Object.keys(across)).toEqual(['records', 'total', 'items', 'nextCursor'])
    const acrossHuman = await run('records', '--extension', 'notes-fixture', '--kind', 'note')
    expect(acrossHuman).toMatch(new RegExp(`^${noteId}\\s+Northwind proposes a 12% uplift\\s+Vendor renewal$`, 'm'))
    expect(acrossHuman).toMatch(/^2 notes in 1 board$/m)
  })

  await test.step('data read', async () => {
    const read = await json('read', item, noteId)
    expect(read).toMatchObject({ id: noteId, kind: 'note', item: { id: item, name: 'Vendor renewal' }, body: 'Northwind proposes a 12% uplift', attachments: [],
      links: { group: { id: groupId, kind: 'group', label: 'Pricing', missing: false } } })
    expect(read).not.toHaveProperty('path')
    const readHuman = await run('read', item, noteId)
    expect(readHuman).toMatch(new RegExp(`^${noteId} · note in Vendor renewal$`, 'm'))
    expect(readHuman).toMatch(/^color: blue$/m)
    expect(readHuman).toMatch(/^x: 46 {3}y: 58$/m)
    expect(readHuman).toMatch(/^tags: pricing, legal$/m)
    expect(readHuman).toMatch(new RegExp(`^group: ${groupId} \\(Pricing\\)$`, 'm'))
    expect(readHuman).toMatch(new RegExp(`^created: ${SHORT_TIME} · updated: ${SHORT_TIME} by .+ \\(agent\\)$`, 'm'))
    expect(readHuman).toMatch(/^attachments: \(none\)$/m)
    expect(readHuman).toMatch(/\n\nNorthwind proposes a 12% uplift$/)
  })

  await test.step('data edit', async () => {
    const edited = await json('edit', item, noteId, '--set', 'color=pink', '--unset', 'group')
    expect(edited.changed).toEqual(['color', 'group'])
    expect(Object.keys(edited)).toEqual(['record', 'changed'])
    expect(edited.record).toMatchObject({ id: noteId, kind: 'note', fields: { color: 'pink', x: 46 }, body: 'Northwind proposes a 12% uplift' })
    expect(edited.record.fields).not.toHaveProperty('group')
    expect(await run('edit', item, noteId, '--set', 'color=blue', '--set', `group=${groupId}`)).toMatch(new RegExp(`^Edited ${noteId}: color, group\\.$`, 'm'))
  })

  await test.step('data attach and detach', async () => {
    const picture = path.join(f.workspace, 'pricing-sheet.png')
    writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
    const attached = await json('attach', item, noteId, picture)
    expect(attached).toMatchObject({ record: noteId, attachment: { name: 'pricing-sheet.png', type: 'image/png' } })
    expect(Object.keys(attached)).toEqual(['record', 'attachment'])
    expect(attached.attachment.bytes).toBeGreaterThan(0)
    expect((await json('read', item, noteId)).attachments).toEqual([expect.objectContaining({ name: 'pricing-sheet.png' })])
    expect(await run('detach', item, noteId, 'pricing-sheet.png')).toMatch(new RegExp(`^Took pricing-sheet\\.png off ${noteId} and deleted the copy\\.$`, 'm'))
    expect(await run('attach', item, noteId, picture)).toMatch(new RegExp(`^Attached pricing-sheet\\.png to ${noteId}\\.$`, 'm'))
    expect(await json('detach', item, noteId, 'pricing-sheet.png')).toMatchObject({ record: noteId })
    expect((await json('read', item, noteId)).attachments).toEqual([])
  })

  await test.step('data apply (a JSON array on stdin)', async () => {
    const apply = (ops: unknown[], ...flags: string[]) => runInCateTerminal(f.page, f.terminal, `printf '%s' '${JSON.stringify(ops)}' | ${cate('data', 'apply', item, '-', ...flags)}`)
    const applied = await apply([
      { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal', color: 'pink' } },
      { op: 'edit', record: noteId, set: { group: '$g1', x: 436 } },
      { op: 'add', kind: 'note', set: { x: 1, y: 1 }, body: 'To be removed' },
    ], '--json')
    expect(applied.code, applied.output).toBe(0)
    const appliedJson = JSON.parse(applied.output.slice(applied.output.indexOf('{')).replace(/\n/g, ''))
    expect(appliedJson).toMatchObject({ applied: 3, edited: [noteId], removed: [] })
    expect(appliedJson.added).toEqual([{ ref: 'g1', id: expect.stringMatching(/^group_[0-9a-f]{6}$/), kind: 'group' }, expect.objectContaining({ kind: 'note' })])
    legal = appliedJson.added[0].id as string
    doomed = appliedJson.added[1].id as string
    const appliedHuman = await apply([{ op: 'edit', record: noteId, set: { y: 60 } }, { op: 'remove', record: doomed }])
    expect(appliedHuman.code, appliedHuman.output).toBe(0)
    expect(appliedHuman.output).toMatch(/^Applied 2 changes to Vendor renewal: 0 added, 1 edited, 1 removed\.$/m)
  })

  await test.step('data remove', async () => {
    const removedHuman = await run('remove', item, legal)
    expect(removedHuman).toMatch(new RegExp(`^Removed ${legal} \\(group\\) from Vendor renewal\\. 1 note linked to it now shows no group\\.$`, 'm'))
    const removed = await json('remove', item, groupId)
    expect(removed).toMatchObject({ removed: { id: groupId, kind: 'group' }, linkedFrom: 0 })
    expect(Object.keys(removed)).toEqual(['removed', 'linkedFrom'])
    expect((await json('read', item, noteId)).links.group).toMatchObject({ missing: true })
  })

  await test.step('data set', async () => {
    const renamed = await json('set', item, '--name', 'Northwind renewal')
    expect(renamed.item).toMatchObject({ id: item, name: 'Northwind renewal', description: 'Renewal terms', settings: {} })
    expect(Object.keys(renamed)).toEqual(['item'])
    expect(await run('set', item, '--name', 'Vendor renewal')).toMatch(new RegExp(`^Renamed Northwind renewal to Vendor renewal \\(${item}\\)\\.$`, 'm'))
  })

  await test.step('data history', async () => {
    const history = await json('history', item, '--limit', '4')
    expect(history.entries).toHaveLength(4)
    expect(Object.keys(history)).toEqual(['entries', 'nextCursor'])
    expect(typeof history.nextCursor).toBe('string')
    for (const entry of history.entries) {
      expect(entry.at).toMatch(TIME)
      expect(entry.by).toMatchObject({ kind: 'agent' })
      expect(entry.changes.length).toBeGreaterThan(0)
    }
    expect(history.entries[0].changes).toEqual([expect.objectContaining({ action: 'set' })])
    const all = await json('history', item, '--limit', '200')
    const actions = all.entries.flatMap((entry: { changes: Array<{ action: string }> }) => entry.changes.map(change => change.action))
    for (const action of ['new', 'set', 'add', 'edit', 'remove', 'attach', 'detach']) expect(actions).toContain(action)
    expect(all.entries.at(-1).changes).toEqual([expect.objectContaining({ action: 'new' })])
    const editEntry = all.entries.flatMap((entry: { changes: Array<Record<string, unknown>> }) => entry.changes).find((change: Record<string, unknown>) => change.action === 'edit')
    expect(editEntry).toMatchObject({ record: noteId, kind: 'note' })
    expect(Array.isArray(editEntry.fields)).toBe(true)
    const historyHuman = await run('history', item, '--limit', '4')
    expect(historyHuman).toMatch(new RegExp(`^${SHORT_TIME}\\s+.+ \\(agent\\)\\s+changed name$`, 'm'))
    expect(historyHuman).toMatch(new RegExp(`^${SHORT_TIME}\\s+.+ \\(agent\\)\\s+removed ${groupId} \\(group\\)$`, 'm'))
    expect(historyHuman).toMatch(/^More: --cursor \S+$/m)
    expect((await json('history', item, '--record', noteId, '--limit', '200')).entries.every((entry: { changes: Array<{ record?: string }> }) => entry.changes.some(change => change.record === noteId))).toBe(true)
  })

  await test.step("data join, from an agent that doesn't control the item", async () => {
    const guest = await agentTerminal(f, 'Contract review')
    const refusedEdit = await cateRun(f, guest, 'data', 'edit', item, noteId, '--set', 'color=green')
    expect(refusedEdit.code).toBe(1)
    expect(refusedEdit.output).toContain('cooperate: cate.data.edit: not-in-control:')
    const joined = await cateJson<Record<string, any>>(f, guest, 'data', 'join', 'Vendor renewal', '--narrative', 'I would like to add two clauses.')
    expect(joined).toMatchObject({ pending: true, item: { id: item, name: 'Vendor renewal' } })
    // The request's id is the id of its row under Needs input.
    expect(typeof joined.requestId).toBe('string')
    await expect(f.page.locator(`[data-interrupt-id="${joined.requestId}"]`).first()).toBeVisible({ timeout: 15_000 })
    const owner = await cateRun(f, f.terminal, 'data', 'join', item, '--narrative', 'Again')
    expect(owner.code).toBe(1)
    expect(owner.output).toContain('cooperate: cate.data.join: already-in-control:')
    const other = (await json('list')).items.find((candidate: { name: string }) => candidate.name === 'Q1 planning').id as string
    expect(await runCate(f.page, guest, 'data', 'join', other, '--narrative', 'One more note.'))
      .toMatch(new RegExp(`^Asked for control of Q1 planning \\(${other}\\)\\. The user will answer under Needs input\\.$`, 'm'))
  })

  await test.step('data archive and restore', async () => {
    const archived = await json('archive', item)
    expect(archived.item).toMatchObject({ id: item, name: 'Vendor renewal', archived: true })
    expect((await json('list')).items.map((candidate: { id: string }) => candidate.id)).not.toContain(item)
    expect((await json('list', '--archived')).items.find((candidate: { id: string }) => candidate.id === item)).toMatchObject({ archived: true, readOnly: 'archived' })
    const readOnly = await cateRun(f, f.terminal, 'data', 'add', item, 'note', '--set', 'x=1', '--set', 'y=1', '--body', 'x')
    expect(readOnly.code).toBe(1)
    expect(readOnly.output).toContain('cooperate: cate.data.add: read-only:')
    expect((await json('restore', item)).item).toMatchObject({ id: item, archived: false })
    expect(await run('archive', item)).toMatch(new RegExp(`^Archived Vendor renewal \\(${item}\\)\\. It's listed under Archived in Open…, with Restore\\.$`, 'm'))
    expect(await run('restore', item)).toMatch(new RegExp(`^Restored Vendor renewal \\(${item}\\)\\.$`, 'm'))
  })

  // There is no delete: only the user deletes an item.
  await test.step('data delete is refused', async () => {
    const deleting = await cateRun(f, f.terminal, 'data', 'delete', item)
    expect(deleting.code).toBe(1)
    expect(deleting.output).toContain('cooperate: cate.data.delete: human-only: Only the user deletes an item, from its ⋯ menu. To put one away, use data archive <item>.')
  })
})

test('T-E-035 extension add, open and reload print --json with exactly the reference\'s keys, the human reload line names the extension, and extension remove is refused as human-only', async () => {
  // Arrange: an installed extension with one item, and a change to its folder so extension add has a replace to wait on.
  const folder = await installFixture(f, 'notes-fixture')
  const item = (await json<{ item: { id: string } }>('new', 'notes-fixture', 'Vendor renewal')).item.id
  appendFileSync(path.join(folder, 'main.jsx'), '\n// changed\n')

  // The extension commands' --json is the reference's shape too: no icon, access list, name or made-ready mark.
  const pending = await cateJson<Record<string, any>>(f, f.terminal, 'extension', 'add', folder)
  expect(Object.keys(pending)).toEqual(['status', 'extension', 'installedVersion', 'newVersion', 'moreAccess', 'requestId'])
  expect(pending).toMatchObject({ status: 'pending', extension: { id: 'notes-fixture', name: 'Notes Fixture' }, installedVersion: 1, newVersion: 2, moreAccess: [] })
  expect(Object.keys(pending.extension)).toEqual(['id', 'name'])
  const opened = await cateJson<Record<string, any>>(f, f.terminal, 'extension', 'open', item)
  expect(Object.keys(opened)).toEqual(['panelId', 'item', 'record', 'focused', 'alreadyOpen'])
  expect(opened).toMatchObject({ item: { id: item, name: 'Vendor renewal' }, record: null, focused: false })
  const reloaded = await cateJson<Record<string, any>>(f, f.terminal, 'extension', 'reload', 'notes-fixture')
  expect(Object.keys(reloaded)).toEqual(['extension', 'version', 'reloaded'])
  expect(reloaded).toMatchObject({ extension: 'notes-fixture', version: 1 })
  // The item was just opened, so its panel is among those reloaded.
  expect(reloaded.reloaded).toContain(opened.panelId)
  // The line for a person still names the extension, not its id.
  expect(await runCate(f.page, f.terminal, 'extension', 'reload', 'notes-fixture')).toMatch(/^Reloaded \d+ open panels? of Notes Fixture \(version 1\)\.$/m)

  // Only the user removes an extension.
  const removing = await cateRun(f, f.terminal, 'extension', 'remove', 'notes-fixture')
  expect(removing.code).toBe(1)
  expect(removing.output).toContain('cooperate: cate.extension.remove: human-only: Only the user removes an extension, in Settings → Extensions')
})

test('T-E-036 a terminal agent\'s extension add of a changed folder waits under Needs input, and the CLI says so', async () => {
  // Arrange: an installed extension whose folder has changed since.
  const folder = await installFixture(f, 'notes-fixture')
  appendFileSync(path.join(folder, 'main.jsx'), '\n// changed\n')
  await expect(f.page.locator('[data-install-approval-request]')).toHaveCount(0)

  // A terminal agent has no chat: the replace waits under Needs input, and the CLI says so.
  const waiting = await cateRun(f, f.terminal, 'extension', 'add', folder)
  expect(waiting.code, waiting.output).toBe(0)
  expect(waiting.output).toContain('Waiting for the user: the request to replace Notes Fixture (version 1 → 2) is under Needs input.')
  await expect(f.page.locator('[data-install-approval-request]').first()).toBeVisible({ timeout: 15_000 })
})

test('T-E-031 Allow on an item that became read-only while the request waited gives no control and says why; once the item can be changed, the same request is allowed', async () => {
  test.setTimeout(180_000)
  await installFixture(f, 'notes-fixture')
  const made = await cateJson<Record<string, any>>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Supplier terms')
  const item = made.item.id as string
  const guest = await agentTerminal(f, 'Terms review', { x: 80, y: 1100 })
  const asked = await cateJson<Record<string, any>>(f, guest, 'data', 'join', item, '--narrative', 'I would like to add a clause.')
  const row = f.page.getByRole('region', { name: 'Needs Input', exact: true }).locator(`[data-item-control-request="${item}"]`)
  await expect(row).toHaveCount(1, { timeout: 15_000 })
  await expect(row).toHaveAttribute('data-interrupt-id', asked.requestId)

  // The item is saved by a newer version of the extension (a colleague's, pulled in) while the request waits.
  const shown = await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', item)
  const file = path.join(f.workspace, shown.path, 'item.yaml')
  const original = readFileSync(file, 'utf8')
  writeFileSync(file, original.replace(/^formatVersion: \d+$/m, 'formatVersion: 9'))
  await expect.poll(async () => (await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', item)).readOnly, { timeout: 15_000 }).toBe('newer-version')

  await row.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(row).toContainText('Supplier terms was saved with a newer version of its extension, so nothing in it can be changed here. Control of it wasn\'t given, and the request is still waiting.', { timeout: 15_000 })
  // Still waiting, and nobody new controls the item.
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
  expect((await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', item)).controlledBy).toHaveLength(1)
  expect(readFileSync(file, 'utf8')).not.toContain('Terms review')

  // The item can be changed again: the same request is allowed.
  writeFileSync(file, original)
  await expect.poll(async () => (await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', item)).readOnly, { timeout: 15_000 }).toBeNull()
  await row.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(f.page.locator(`[data-item-control-request="${item}"]`)).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => (await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', item)).controlledBy.length, { timeout: 15_000 }).toBe(2)
})
