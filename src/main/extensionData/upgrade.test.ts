import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { englishT } from '../../shared/i18n'
import { NOTES_MANIFEST, NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { runUpgradeStep, upgradeModuleBody, upgradeModuleExports, type UpgradeItem } from './upgrade'
import { AGENT, NOTES_UPGRADE, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace } from './testWorkspace'

afterEach(closeWorkspaces)

const ITEM: UpgradeItem = { settings: {}, name: 'Vendor renewal', description: '', records: [{ id: 'note_3fa2c1', kind: 'note', fields: { x: 1, y: 2 }, body: 'Text', attachments: [] }] }
const V2 = (source: string | null = NOTES_UPGRADE, version = 2) => knownExtension(NOTES_V2_MANIFEST, { version, upgradeSource: source })
const V3_MANIFEST = { ...NOTES_V2_MANIFEST, data: { ...NOTES_V2_MANIFEST.data, formatVersion: 3 } }

/** Every file under a folder with its content, so "unchanged" can be checked exactly. */
async function snapshot(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else files[path.relative(folder, full)] = await fsp.readFile(full, 'utf8')
    }
  }
  await walk(folder)
  return files
}

async function boardAtFormat1(): Promise<{ workspace: TestWorkspace; board: string; folder: string; note: string; group: string }> {
  const workspace = await openWorkspace(undefined, { upgradeStepTimeoutMs: 400 })
  const board = await newBoard(workspace)
  const group = await addGroup(workspace, board, 'Pricing')
  const note = await addNote(workspace, board, 'Ask about multi-year pricing', { color: 'blue', group })
  return { workspace, board, folder: workspace.path(`.cooperate/extensions/notes-fixture/${board}`), note, group }
}

describe('running an upgrade module in isolation (REQ-034.4)', () => {
  it('T-U-090 upgrade(fromVersion, item) is called with the item as plain data and its result comes back as plain data', async () => {
    const result = await runUpgradeStep(`export function upgrade(fromVersion, item) { return { ...item, name: item.name + ' v' + (fromVersion + 1), seen: Object.keys(item).sort() } }`, 1, ITEM)
    expect(result).toStrictEqual({ ok: true, item: { ...ITEM, name: 'Vendor renewal v2', seen: ['description', 'name', 'records', 'settings'] } })
  })

  it('T-U-090 a module can export upgrade in any of the usual ways', async () => {
    const body = '(fromVersion, item) => ({ ...item, description: "from " + fromVersion })'
    const sources = [
      `export function upgrade(fromVersion, item) { return { ...item, description: "from " + fromVersion } }`,
      `export const upgrade = ${body}`,
      `const helper = ${body}\nmodule.exports = { upgrade: helper }`,
      `exports.upgrade = ${body}`,
      `function upgrade(fromVersion, item) { return { ...item, description: "from " + fromVersion } }\nexport { upgrade }`,
      `const up = ${body}\nexport { up as upgrade }`,
    ]
    for (const source of sources) {
      await expect(upgradeModuleExports(source), source).resolves.toBe(true)
      await expect(runUpgradeStep(source, 4, ITEM), source).resolves.toStrictEqual({ ok: true, item: { ...ITEM, description: 'from 4' } })
    }
    await expect(upgradeModuleExports('export const somethingElse = 1')).resolves.toBe(false)
    await expect(upgradeModuleExports('export const upgrade = 12')).resolves.toBe(false)
    await expect(upgradeModuleExports('this is not javascript ((')).resolves.toBe(false)
    await expect(upgradeModuleExports('throw new Error("at load")')).resolves.toBe(false)
    expect(upgradeModuleBody('  export async function a() {}\nexport const b = 1')).toBe('  async function a() {}\nconst b = 1')
  })

  it('T-U-090 require, the filesystem, the network, timers and the host are out of reach inside the upgrade', async () => {
    const probe = (expression: string) => `export function upgrade(fromVersion, item) {
      let seen
      try { seen = String(${expression}) } catch (error) { seen = 'threw: ' + error.message }
      return { ...item, description: seen }
    }`
    const seen = async (expression: string): Promise<string> => {
      const result = await runUpgradeStep(probe(expression), 1, ITEM)
      expect(result.ok, expression).toBe(true)
      return (result as { item: UpgradeItem }).item.description
    }
    for (const name of ['require', 'process', 'module.require', 'fetch', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'Buffer', 'console', 'globalThis.parentPort', 'global', '__dirname', 'workerData']) {
      await expect(seen(`typeof ${name}`), name).resolves.toBe('undefined')
    }
    await expect(seen('require("fs").readFileSync("/etc/hosts", "utf8")')).resolves.toMatch(/^threw: /)
    await expect(seen('import("fs")')).resolves.not.toContain('readFileSync')
    // Climbing out through a constructor only reaches the context's own, empty world.
    await expect(seen('this && this.constructor && this.constructor.constructor("return typeof process")()')).resolves.toMatch(/^(undefined|threw: )/)
    await expect(seen('(function () { return this })().constructor.constructor("return typeof process")()')).resolves.toMatch(/^(undefined|threw: )/)
    await expect(seen('Object.getPrototypeOf(item).constructor.constructor("return typeof require")()')).resolves.toMatch(/^(undefined|threw: )/)
    await expect(seen('JSON.parse.constructor("return typeof process")()')).resolves.toMatch(/^(undefined|threw: )/)
    await expect(seen('(() => { try { null.x } catch (e) { return e.constructor.constructor("return typeof process")() } })()')).resolves.toMatch(/^(undefined|threw: )/)
    await expect(seen('eval("1 + 1")')).resolves.toMatch(/^threw: /)
    // What it does have is the language itself.
    await expect(seen('[typeof JSON, typeof Math, typeof Date, typeof Map, typeof Promise].join()')).resolves.toBe('object,object,function,function,function')
  })

  it('T-U-090 a throw, a promise, nothing returned, a syntax error and a loop are failures, each said plainly; a loop is stopped at the bound', async () => {
    await expect(runUpgradeStep('export function upgrade() { throw new Error("no such field: h") }', 1, ITEM)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.threw', { reason: 'no such field: h' }) })
    await expect(runUpgradeStep('export function upgrade() { throw { toString() { throw 1 } } }', 1, ITEM)).resolves.toMatchObject({ ok: false })
    await expect(runUpgradeStep('export async function upgrade(v, item) { return item }', 1, ITEM)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.returnedPromise') })
    await expect(runUpgradeStep('export function upgrade() {}', 1, ITEM)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.moduleReturnedNothing') })
    await expect(runUpgradeStep('export const other = 1', 1, ITEM)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.noFunction') })
    await expect(runUpgradeStep('export function upgrade( {', 1, ITEM)).resolves.toMatchObject({ ok: false, error: expect.stringContaining('could not be read') })
    await expect(runUpgradeStep('import fs from "fs"\nexport function upgrade(v, item) { return item }', 1, ITEM)).resolves.toMatchObject({ ok: false })
    await expect(runUpgradeStep('throw new Error("boom at load")', 1, ITEM)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.failedToLoad', { reason: 'boom at load' }) })
    const started = Date.now()
    await expect(runUpgradeStep('export function upgrade() { for (;;) {} }', 1, ITEM, 300)).resolves.toStrictEqual({ ok: false, error: englishT('extensions:upgrades.tooLong', { seconds: 1 }) })
    expect(Date.now() - started).toBeLessThan(5000)
    await expect(runUpgradeStep('export function upgrade(v, item) { Promise.resolve().then(() => { for (;;) {} }); return item }', 1, ITEM, 300)).resolves.toMatchObject({ ok: false })
  })
})

describe('upgrading an item (REQ-034, REQ-035, INV-06)', () => {
  it('T-U-090 an item two formats behind is upgraded one step at a time, and the result is checked against the new declaration', async () => {
    const { workspace, board, note, group } = await boardAtFormat1()
    const steps = `export function upgrade(fromVersion, item) {
      const settings = { ...item.settings }
      return { ...item, description: (item.description + ' ' + fromVersion + '>' + (fromVersion + 1)).trim(), settings,
        records: item.records.map(record => record.kind === 'note' ? { ...record, fields: { ...record.fields, due: fromVersion === 1 ? '2026-12-01' : record.fields.due } } : record) }
    }`
    workspace.extensions.put(knownExtension(V3_MANIFEST, { version: 3, upgradeSource: steps }))
    await workspace.items.upgradeExtension('notes-fixture')
    const shown = done(await workspace.items.run(AGENT, 'show', { item: board }))
    expect(shown).toMatchObject({ formatVersion: 3, description: '1>2 2>3', readOnly: null, counts: { note: 1, group: 1 } })
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.fields).toMatchObject({ color: 'blue', group, due: '2026-12-01', updatedBy: { kind: 'cate', reason: 'upgrade' } })
    expect(read.links.group).toMatchObject({ label: 'Pricing', missing: false })
    // The group didn't change, so who last changed it stays.
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: group })).fields.updatedBy).toStrictEqual({ kind: 'agent', id: AGENT.id, name: AGENT.name })
  })

  it('T-U-090 new records get their ids from here, and links to them follow', async () => {
    const { workspace, board, note } = await boardAtFormat1()
    const source = `export function upgrade(fromVersion, item) {
      return { ...item, records: [
        ...item.records.map(record => record.kind === 'note' ? { ...record, fields: { ...record.fields, group: 'mine', due: '2026-12-01' } } : record),
        { id: 'mine', kind: 'group', fields: { name: 'Made by the upgrade' }, body: '' },
      ] }
    }`
    workspace.extensions.put(V2(source))
    await workspace.items.upgradeExtension('notes-fixture')
    const groups = done(await workspace.items.run(AGENT, 'records', { item: board, kind: 'group' })).records
    expect(groups.map((group: { fields: { name: string } }) => group.fields.name).sort()).toStrictEqual(['Made by the upgrade', 'Pricing'])
    const made = groups.find((group: { fields: { name: string } }) => group.fields.name === 'Made by the upgrade')
    expect(made.id).toMatch(/^group_[0-9a-f]{6}$/)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).links.group).toStrictEqual({ id: made.id, kind: 'group', label: 'Made by the upgrade', missing: false })
  })

  it('T-U-091 the new format is swapped in whole, a backup is kept, and the only trace is an upgrade entry in the log', async () => {
    const { workspace, board, folder, note } = await boardAtFormat1()
    const source = workspace.path('sheet.png')
    await fsp.writeFile(source, 'png')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    const before = await snapshot(folder)
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(event.kind))
    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')

    expect(parse(await fsp.readFile(path.join(folder, 'item.yaml'), 'utf8'))).toMatchObject({ id: board, formatVersion: 2, name: 'Vendor renewal', controllers: [AGENT.id] })
    await expect(fsp.readFile(path.join(folder, 'records', `${note}.md`), 'utf8')).resolves.toContain('due: 2026-12-01')
    await expect(fsp.readFile(path.join(folder, 'files', note, 'sheet.png'), 'utf8')).resolves.toBe('png')
    expect(events).toStrictEqual(['changed'])
    // Nothing is left beside the item, and the copy from before is whole.
    expect((await fsp.readdir(path.dirname(folder))).filter(name => name.startsWith('.upgrade-'))).toStrictEqual([])
    const backups = workspace.path(`.cooperate/extensions/notes-fixture/.backups/${board}`)
    const [kept] = (await fsp.readdir(backups)).filter(name => name !== 'backups.json')
    expect(kept).toMatch(/^1-\d{8}T\d{6}Z$/)
    await expect(snapshot(path.join(backups, kept!))).resolves.toStrictEqual(before)
    const history = done(await workspace.items.run(AGENT, 'history', { item: board })).entries
    expect(history[0]).toMatchObject({ by: { kind: 'cate', reason: 'upgrade' }, changes: [{ action: 'upgrade' }] })
    expect(history).toHaveLength(Object.values(before).filter((_, index) => Object.keys(before)[index]!.startsWith('.history')).join('').split('\n').filter(Boolean).length + 1)
    await expect(workspace.items.pendingUpgradeNotices()).resolves.toStrictEqual([])
    // Already at the new format: nothing happens a second time.
    await workspace.items.upgradeExtension('notes-fixture')
    expect((await fsp.readdir(backups)).filter(name => name !== 'backups.json')).toHaveLength(1)
  })

  it('T-U-091 files the upgrade never saw stay in the item\'s folder: an added file, a hand-named record file, a folder among a record\'s files, a stray folder', async () => {
    const { workspace, board, folder, note } = await boardAtFormat1()
    const source = workspace.path('sheet.png')
    await fsp.writeFile(source, 'png')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    const extras: Record<string, string> = {
      'notes.txt': 'kept by hand', '.gitkeep': '', 'exports/2026/summary.csv': 'a,b', 'records/draft notes.md': 'not a record', 'records/archive/old.md': 'older',
      [`files/${note}/originals/sheet.psd`]: 'layers', 'files/shared/logo.svg': '<svg/>', 'files/readme.txt': 'about these files',
    }
    for (const [name, content] of Object.entries(extras)) {
      await fsp.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
      await fsp.writeFile(path.join(folder, name), content)
    }
    await fsp.symlink('notes.txt', path.join(folder, 'link-to-notes'))
    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')

    const after = await snapshot(folder)
    expect(parse(after['item.yaml']!).formatVersion).toBe(2)
    for (const [name, content] of Object.entries(extras)) expect(after[name], name).toBe(content)
    expect(after[`files/${note}/sheet.png`]).toBe('png')
    expect(after[`records/${note}.md`]).toContain('due: 2026-12-01')
    expect((await fsp.lstat(path.join(folder, 'link-to-notes'))).isSymbolicLink()).toBe(true)
    // Nothing but the item's own parts was added.
    const records = done(await workspace.items.run(AGENT, 'records', { item: board })).records.map((record: { id: string }) => `records/${record.id}.md`)
    expect(records).toHaveLength(2)
    expect(Object.keys(after).filter(name => !name.startsWith('.history')).sort()).toStrictEqual([...Object.keys(extras), 'item.yaml', 'README.md', 'link-to-notes', ...records, `files/${note}/sheet.png`].sort())
  })

  it('T-U-091 what the upgrade removes is removed: a dropped record goes with its files, and a dropped attachment goes while the folder beside it stays', async () => {
    const { workspace, board, folder, note, group } = await boardAtFormat1()
    const source = workspace.path('sheet.png')
    await fsp.writeFile(source, 'png')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: source }))
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: group, file: source }))
    for (const record of [note, group]) {
      await fsp.mkdir(path.join(folder, 'files', record, 'originals'), { recursive: true })
      await fsp.writeFile(path.join(folder, 'files', record, 'originals', 'sheet.psd'), 'layers')
    }
    await fsp.writeFile(path.join(folder, 'notes.txt'), 'kept by hand')
    // Groups are dropped, and every note loses its attachments.
    workspace.extensions.put(V2(`export function upgrade(v, item) {
      return { ...item, records: item.records.filter(r => r.kind === 'note').map(r => ({ ...r, attachments: [], fields: { ...r.fields, group: undefined, due: '2026-12-01' } })) }
    }`))
    await workspace.items.upgradeExtension('notes-fixture')
    const after = await snapshot(folder)
    expect(Object.keys(after).filter(name => name.startsWith('records/'))).toStrictEqual([`records/${note}.md`])
    expect(Object.keys(after).filter(name => name.startsWith('files/')).sort()).toStrictEqual([`files/${note}/originals/sheet.psd`])
    expect(after['notes.txt']).toBe('kept by hand')
    // The copy from before still has all of it.
    const backups = workspace.path(`.cooperate/extensions/notes-fixture/.backups/${board}`)
    const [kept] = (await fsp.readdir(backups)).filter(name => name !== 'backups.json')
    expect(Object.keys(await snapshot(path.join(backups, kept!)))).toStrictEqual(expect.arrayContaining([`files/${group}/sheet.png`, `files/${group}/originals/sheet.psd`, `files/${note}/sheet.png`, `records/${group}.md`]))
  })

  it('T-U-091 a quit mid-upgrade leaves the old format; the leftover is discarded at the next start and the upgrade runs again', async () => {
    const { workspace, board, folder, note } = await boardAtFormat1()
    await workspace.items.close()
    const before = await snapshot(folder)
    // The half-written new format, as a quit would leave it.
    const leftover = path.join(path.dirname(folder), `.upgrade-${board}-new-0badc0de`)
    await fsp.mkdir(path.join(leftover, 'records'), { recursive: true })
    await fsp.writeFile(path.join(leftover, 'item.yaml'), 'id: half\n')
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    workspace.extensions.put(V2())
    await workspace.reopen()
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/.upgrade-${board}-new-0badc0de`)).resolves.toBe(false)
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).formatVersion).toBe(2)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBe('2026-12-01')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items).toHaveLength(1)
  })

  it('T-U-091 a quit in the middle of the swap puts the old folder back at the next start', async () => {
    const { workspace, board, folder, note } = await boardAtFormat1()
    await workspace.items.close()
    const before = await snapshot(folder)
    await fsp.rename(folder, path.join(path.dirname(folder), `.upgrade-${board}-old-0badc0de`))
    await workspace.reopen()
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Ask about multi-year pricing')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ missing: false })
  })

  it('T-U-092 an upgrade that throws, times out or returns invalid data leaves every file unchanged and the item read-only', async () => {
    const failures: Array<[string, string, RegExp]> = [
      ['throws', 'export function upgrade() { throw new Error("no such field: h") }', /no such field: h/],
      ['times out', 'export function upgrade() { for (;;) {} }', /took longer than/],
      ['a value outside allowed', 'export function upgrade(v, item) { return { ...item, records: item.records.map(r => ({ ...r, fields: { ...r.fields, color: "purple" } })) } }', /color must be one of/],
      ['an undeclared field', 'export function upgrade(v, item) { return { ...item, records: item.records.map(r => ({ ...r, fields: { ...r.fields, mood: "happy" } })) } }', /no field "mood"/],
      ['a required field dropped', 'export function upgrade(v, item) { return { ...item, records: item.records.map(r => r.kind === "note" ? { ...r, fields: { color: "blue" } } : r) } }', /x is required/],
      ['a link to nothing', 'export function upgrade(v, item) { return { ...item, records: item.records.filter(r => r.kind === "note") } }', /group must name a group/],
      ['an unknown kind', 'export function upgrade(v, item) { return { ...item, records: [...item.records, { id: "x", kind: "deal", fields: {}, body: "" }] } }', /holds no records of kind "deal"/],
      ['an invented attachment', 'export function upgrade(v, item) { return { ...item, records: item.records.map(r => ({ ...r, attachments: ["made-up.png"] })) } }', /can't add the attachment/],
      ['not an item', 'export function upgrade() { return [] }', /must return/],
      ['a blank name', 'export function upgrade(v, item) { return { ...item, name: "" } }', /name must be text/],
      ['no upgrade function', 'export const nothing = 1', /does not export/],
    ]
    for (const [what, source, error] of failures) {
      const { workspace, board, folder, note } = await boardAtFormat1()
      const before = await snapshot(folder)
      const events: string[] = []
      workspace.items.subscribeItems(event => events.push(`${event.kind}:${event.itemId}`))
      workspace.extensions.put(V2(source))
      await workspace.items.upgradeExtension('notes-fixture')
      await expect(snapshot(folder), what).resolves.toStrictEqual(before)
      expect((await fsp.readdir(path.dirname(folder))).filter(name => name.startsWith('.upgrade-')), what).toStrictEqual([])
      expect(events, what).toStrictEqual([`upgrade-failed:${board}`])
      const entry = JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board]
      expect(entry.upgradeFailed, what).toMatchObject({ version: 2, fromFormat: 1, toFormat: 2, noticeShownAt: null })
      expect(entry.upgradeFailed.error, what).toMatch(error)
      // It reads as before, and nothing can change it.
      expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Ask about multi-year pricing')
      expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ formatVersion: 1, readOnly: 'upgrade-failed' })
      expect(refusedWith(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink' } }), 'read-only'), what).toMatchObject({ reason: 'upgrade-failed' })
      await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'upgrade-failed' })
    }
  }, 60_000)

  it('T-U-092 an extension with a newer format and no upgrade module fails the same way, and a failed item is retried at the next replace', async () => {
    const { workspace, board, folder, note } = await boardAtFormat1()
    const before = await snapshot(folder)
    workspace.extensions.put(V2(null))
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board].upgradeFailed.error).toContain('no upgrade module')
    // Replaced again with a working upgrade: retried, and the failure is cleared.
    const events: string[] = []
    workspace.items.subscribeItems(event => events.push(event.kind))
    workspace.extensions.put(V2(NOTES_UPGRADE, 3))
    await workspace.items.upgradeExtension('notes-fixture')
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board].upgradeFailed).toBeUndefined()
    expect(events).toStrictEqual(['changed'])
    expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ formatVersion: 2, readOnly: null })
    expect(done(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields).toMatchObject({ color: 'pink', due: '2026-12-01' })
  })

  it('T-U-094 an item with a newer format is never rewritten, reads normally, and refuses every change', async () => {
    const workspace = await openWorkspace([V2()])
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Made by the newer version', { due: '2026-12-01' })
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    const before = await snapshot(folder)
    // The installed extension is the older one (format 1), as on a colleague's machine.
    workspace.extensions.put(knownExtension(NOTES_MANIFEST))
    await workspace.reopen()
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/.backups/${board}`)).resolves.toBe(false)
    expect(JSON.parse(await workspace.read('.cooperate/extensions/registry.json'))[board].upgradeFailed).toBeUndefined()
    expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ formatVersion: 2, readOnly: 'newer-version' })
    expect(done(await workspace.items.run(AGENT, 'list', {})).items[0].readOnly).toBe('newer-version')
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))).toMatchObject({ body: 'Made by the newer version', fields: { due: '2026-12-01' }, invalid: ['due'] })
    expect(done(await workspace.items.run(AGENT, 'records', { item: board })).total).toBe(1)
    const changes: Array<[string, Record<string, unknown>]> = [
      ['edit', { record: note, set: { color: 'pink' } }], ['add', { kind: 'group', set: { name: 'Pricing' } }], ['remove', { record: note }], ['set', { name: 'Renamed' }],
      ['apply', { ops: [{ op: 'remove', record: note }] }], ['archive', {}], ['attach', { record: note, file: workspace.path('x.png') }], ['detach', { record: note, attachment: 'x.png' }],
    ]
    for (const [command, args] of changes) {
      for (const caller of [AGENT, USER, { kind: 'panel', extension: 'notes-fixture' } as const]) {
        expect(refusedWith(await workspace.items.run(caller, command, { item: board, ...args }), 'read-only'), command).toMatchObject({ reason: 'newer-version' })
      }
    }
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'newer-version' })
  })

  it('T-U-094 asking for control of an item saved by a newer version is refused, and an Allow that was already waiting writes nothing to it', async () => {
    const workspace = await openWorkspace([V2()])
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'Made by the newer version', { due: '2026-12-01' })
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    // A key this version doesn't know, which a rewrite of item.yaml would drop.
    await fsp.appendFile(path.join(folder, 'item.yaml'), 'pinnedBy: someone-newer\n')
    workspace.extensions.put(knownExtension(NOTES_MANIFEST))
    await workspace.reopen()
    const before = await snapshot(folder)
    expect(before['item.yaml']).toContain('pinnedBy: someone-newer')

    expect(refusedWith(await workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'I would like to add a note.' }), 'read-only')).toMatchObject({ reason: 'newer-version' })
    expect(workspace.joins).toStrictEqual([])
    // A request made before the item became read-only, allowed now: the grant fails (so the request
    // stays waiting and nobody is told they have control), the agent isn't added and no file changes.
    await expect(workspace.items.grantControl(board, OTHER_AGENT.id)).rejects.toMatchObject({ reason: 'newer-version', code: 'read-only', message: expect.stringContaining('Vendor renewal was saved with a newer version') })
    await expect(workspace.items.hasControl(board, OTHER_AGENT.id)).resolves.toBe(false)
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    // The agent that already controls it is still told so, not that the item is read-only.
    refusedWith(await workspace.items.run(AGENT, 'join', { item: board, narrative: 'Again' }), 'already-in-control')
  })

  it('T-U-094 the same holds for an item whose upgrade failed; once it is fixed, control can be asked for and given', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    workspace.extensions.put(V2('export function upgrade() { throw new Error("no such field: h") }'))
    await workspace.items.upgradeExtension('notes-fixture')
    const before = await snapshot(folder)
    expect(refusedWith(await workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'I would like to add a note.' }), 'read-only')).toMatchObject({ reason: 'upgrade-failed' })
    await expect(workspace.items.grantControl(board, OTHER_AGENT.id)).rejects.toMatchObject({ reason: 'upgrade-failed', code: 'read-only', message: expect.stringContaining('couldn\'t be updated') })
    await expect(workspace.items.hasControl(board, OTHER_AGENT.id)).resolves.toBe(false)
    await expect(snapshot(folder)).resolves.toStrictEqual(before)
    expect(workspace.joins).toStrictEqual([])
    // An agent that already controls it is granted nothing new, and that is no failure.
    await expect(workspace.items.grantControl(board, AGENT.id)).resolves.toBeUndefined()

    workspace.extensions.put(V2(NOTES_UPGRADE, 3))
    await workspace.items.upgradeExtension('notes-fixture')
    expect(done(await workspace.items.run(OTHER_AGENT, 'join', { item: board, narrative: 'I would like to add a note.' }))).toMatchObject({ pending: true })
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    await expect(workspace.items.hasControl(board, OTHER_AGENT.id)).resolves.toBe(true)
    // An archived item can still be asked for: an agent in control restores it.
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    const third = { kind: 'agent', id: 'agent:third', name: 'Third' } as const
    expect(done(await workspace.items.run(third, 'join', { item: board, narrative: 'I would like to restore it.' }))).toMatchObject({ pending: true })
  })
})
