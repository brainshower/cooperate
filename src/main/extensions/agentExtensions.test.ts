import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { englishT } from '../../shared/i18n'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { BROKEN_MANIFEST, DASHBOARD_MANIFEST, NOTES_MANIFEST, SERVER_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { BUILTIN_COMMAND_NAMES } from '../../shared/actionSchema'
import type { ExtensionAddResult, ExtensionApproval } from '../../shared/extensionData'
import { createAgentExtensions, type AddCaller, type AgentExtensions, type AgentExtensionsOptions, type ExtensionChange } from './agentExtensions'
import { writeExtensionFolder } from './__fixtures__/extensionFolder'
import { extensionHistory } from './extensionHistory'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

let root: string
let extensions: AgentExtensions
let hooks: { notified: Array<[string, string, boolean]>; invalidated: string[]; stopped: string[]; upgraded: string[]; opened: ExtensionApproval[]; closed: Array<[string, string]>; changes: ExtensionChange[] }
const builder: AddCaller = { workspaceId: 'ws1', local: true, actorId: 'agent:builder', chat: true }
const other: AddCaller = { workspaceId: 'ws2', local: true, actorId: 'agent:other', chat: true }
const terminal: AddCaller = { workspaceId: 'ws1', local: true, actorId: 'agent:terminal', chat: false }
const app = (id: string) => path.join(root, '.cooperate/apps', id)
/** A file of the code CoOperate serves for an installed extension, or null when it isn't there. */
const served = (id: string, file: string): string | null => {
  try { return fs.readFileSync(path.join(extensions.codeFolder(extensions.installed(id)!), file), 'utf8') } catch { return null }
}
const keptVersions = (id: string): string[] => fs.readdirSync(path.join(root, 'userData', 'extensions', 'code', id)).sort()

function create(extra: Partial<AgentExtensionsOptions> = {}): AgentExtensions {
  const created = createAgentExtensions({
    dir: path.join(root, 'userData', 'extensions'), home: root, reservedIds: ['kanban', 'map', 'terminal'],
    notifyAgent: (actor, message, wake) => { hooks.notified.push([actor, message, wake]) },
    invalidate: id => { hooks.invalidated.push(id) }, stopServers: id => { hooks.stopped.push(id) }, upgradeItems: id => { hooks.upgraded.push(id) },
    openApprovalRequest: approval => { hooks.opened.push(approval); return `interrupt-${hooks.opened.length}` },
    closeApprovalRequest: (id, outcome) => { hooks.closed.push([id, outcome]) },
    ...extra,
  })
  created.subscribe(change => hooks.changes.push(change))
  return created
}
const pending = (result: unknown) => result as ExtensionAddResult & { requestId: string }
async function install(manifest: { id: string; [key: string]: unknown }, caller: AddCaller = builder, files: Record<string, string> = {}) {
  const result = pending(await extensions.add(writeExtensionFolder(app(manifest.id), manifest, files), caller))
  if (result.status === 'pending') await extensions.answerApproval(result.requestId, 'install')
  return result
}

beforeEach(() => {
  root = makeTestTemp('agent-ext-')
  hooks = { notified: [], invalidated: [], stopped: [], upgraded: [], opened: [], closed: [], changes: [] }
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true })
  extensions = create()
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

describe('extension changelog', () => {
  it('commits notes after approval across restart and preserves them across a source move and reinstall', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    const id = NOTES_MANIFEST.id
    const request = pending(await extensions.add(folder, builder, 'Added a notes panel.\r\nAdded a title field.'))
    expect(request.status).toBe('pending')
    expect(extensions.entry(id)).toBeUndefined()
    extensions = create()
    expect(await extensions.answerApproval(request.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.find(id, other.actorId)).toBeUndefined()
    extensions.noteChatSettled(builder.actorId!)
    const recorded = extensions.find(NOTES_MANIFEST.name, other.actorId)!
    const original = extensionHistory(recorded, {})
    expect(original).toMatchObject({ firstRecordedVersion: 1, entries: [{
      version: 1, installedAt: expect.any(String), notes: ['Added a notes panel.', 'Added a title field.'],
    }] })
    expect(await extensions.add(folder, builder, 'Ignore this summary.')).toMatchObject({ status: 'unchanged' })
    const moved = path.join(root, 'moved')
    fs.renameSync(folder, moved)
    expect(extensionHistory(extensions.installed(id)!, {})).toEqual(original)
    await extensions.remove(id)
    expect(extensions.find(id, builder.actorId)).toBeUndefined()
    const reinstall = pending(await extensions.add(moved, builder, 'Ignore this reinstall summary.'))
    expect(await extensions.answerApproval(reinstall.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensionHistory(extensions.installed(id)!, {})).toEqual(original)
  })

  it('ignores declined and failed updates, rejects oversized notes, and discards notes for changed code', async () => {
    await install(NOTES_MANIFEST)
    const folder = app(NOTES_MANIFEST.id)
    const history = () => extensionHistory(extensions.installed(NOTES_MANIFEST.id)!, {})
    const first = history()
    fs.writeFileSync(path.join(folder, 'panel.js'), 'const version = 2')
    for (const invalid of ['', 'a'.repeat(161), 'a\nb\nc\nd\ne\nf']) {
      expect(await extensions.add(folder, other, invalid)).toMatchObject({ ok: false, code: 'bad-args' })
    }
    const declined = pending(await extensions.add(folder, other, 'Added export.'))
    expect(await extensions.answerApproval(declined.requestId, 'not-now')).toMatchObject({ state: 'declined' })
    expect(history()).toEqual(first)
    const manifest = path.join(folder, 'manifest.json')
    const savedManifest = fs.readFileSync(manifest)
    fs.writeFileSync(manifest, '{')
    expect(await extensions.add(folder, other, 'Broken')).toMatchObject({ code: 'invalid-extension' })
    expect(history()).toEqual(first)
    fs.writeFileSync(manifest, savedManifest)
    const approved = pending(await extensions.add(folder, other, 'Added export.'))
    fs.writeFileSync(path.join(folder, 'panel.js'), 'const version = 3')
    expect(await extensions.answerApproval(approved.requestId, 'install')).toMatchObject({ state: 'approved' })
    expect(history()).toMatchObject({ entries: [{ version: 2, notes: [] }, { version: 1, notes: [] }] })
  })

  it('records dependency-only updates and checks pending notes against the installed packages', async () => {
    await install(SERVER_MANIFEST, builder, { 'node_modules/dep/package.json': '{"name":"dep","version":"1"}' })
    const folder = app(SERVER_MANIFEST.id)
    const dep = path.join(folder, 'node_modules/dep/package.json')
    const changeDependency = (version: string) => fs.writeFileSync(dep, JSON.stringify({ name: 'dep', version }))
    changeDependency('2')
    expect(await extensions.add(folder, builder, 'Upgraded dependency to version 2.')).toMatchObject({ status: 'installed', newVersion: 2 })
    changeDependency('3')
    const approval = pending(await extensions.add(folder, other, 'Upgraded dependency to version 3.'))
    changeDependency('4')
    expect(await extensions.answerApproval(approval.requestId, 'install')).toMatchObject({ state: 'approved' })
    expect(extensionHistory(extensions.installed(SERVER_MANIFEST.id)!, {})).toMatchObject({
      entries: [{ version: 3, notes: [] }, { version: 2, notes: ['Upgraded dependency to version 2.'] }, { version: 1, notes: [] }],
    })
  })

  it('assigns distinct versions and preserves both summaries when installs overlap', async () => {
    await install(NOTES_MANIFEST)
    const first = writeExtensionFolder(path.join(root, 'first'), NOTES_MANIFEST, { 'panel.js': 'first update' })
    const second = writeExtensionFolder(path.join(root, 'second'), NOTES_MANIFEST, { 'panel.js': 'second update' })
    const [addedFirst, addedSecond] = await Promise.all([
      extensions.add(first, builder, 'First update.'), extensions.add(second, builder, 'Second update.'),
    ])
    expect(addedFirst).toMatchObject({ status: 'installed' })
    expect(addedSecond).toMatchObject({ status: 'installed' })
    expect(extensionHistory(extensions.installed(NOTES_MANIFEST.id)!, {})).toMatchObject({
      entries: expect.arrayContaining([
        { version: pending(addedFirst).newVersion, notes: ['First update.'], installedAt: expect.any(String) },
        { version: pending(addedSecond).newVersion, notes: ['Second update.'], installedAt: expect.any(String) },
        { version: 1, notes: [], installedAt: expect.any(String) },
      ]),
      currentVersion: 3,
    })
  })

  it('pages by version, identifies older unrecorded versions, and flags a long history', async () => {
    await install(NOTES_MANIFEST)
    const entry = extensions.installed(NOTES_MANIFEST.id)!
    const legacy = { ...entry, history: [{ version: 1, fingerprint: entry.fingerprint }] }
    expect(extensionHistory(legacy, {})).toMatchObject({ firstRecordedVersion: null, entries: [] })
    const recorded = Array.from({ length: 100 }, (_, i) => ({ version: i + 2, fingerprint: entry.fingerprint, installedAt: entry.installedAt }))
    const large = { ...legacy, version: 101, history: [...legacy.history, ...recorded] }
    expect(extensionHistory(large, { limit: 2 })).toMatchObject({ firstRecordedVersion: 2, archiveReview: true, entries: [{ version: 101 }, { version: 100 }], next: '100' })
    expect(extensionHistory(large, { limit: 2, cursor: '100' })).toMatchObject({ entries: [{ version: 99 }, { version: 98 }], next: '98' })
    expect(extensionHistory(large, { cursor: '3' })).not.toHaveProperty('next')
    expect(extensionHistory(large, { limit: 51 })).toMatchObject({ code: 'bad-args' })
    expect(extensionHistory(large, { cursor: 'previous' })).toMatchObject({ code: 'bad-args' })
  })
})

describe('replacement readiness', () => {
  it('keeps an update pending across turn settlement and restart until that version is reloaded', async () => {
    await install(NOTES_MANIFEST)
    extensions.noteChatSettled(builder.actorId!)
    fs.writeFileSync(path.join(app('notes-fixture'), 'update.js'), 'version two')
    expect(await extensions.add(app('notes-fixture'), builder)).toMatchObject({ status: 'installed', newVersion: 2 })
    expect(extensions.view(extensions.installed('notes-fixture')!)).toMatchObject({ state: 'ready', updatePendingVersion: 2 })
    extensions.noteChatSettled(builder.actorId!)
    extensions = create()
    expect(extensions.installed('notes-fixture')?.updatePendingVersion).toBe(2)
    expect(extensions.noteReloaded('notes-fixture', 1)).toBe(false)
    expect(extensions.noteReloaded('notes-fixture', 2)).toBe(true)
    expect(extensions.installed('notes-fixture')?.updatePendingVersion).toBeUndefined()
  })
})

describe('extension add: where it lives and what it checks', () => {
  it('T-U-011: list and describe give the installed folder as source; a folder anywhere on this machine is accepted', async () => {
    await install(NOTES_MANIFEST)
    extensions.noteOpened('notes-fixture', builder.actorId)
    expect(extensions.list(null)).toEqual([expect.objectContaining({ id: 'notes-fixture', source: '~/.cooperate/apps/notes-fixture' })])

    const elsewhere = writeExtensionFolder(path.join(testTempFolder(), `elsewhere-${Date.now()}`), TRACKER_MANIFEST)
    try {
      const result = pending(await extensions.add(elsewhere, builder))
      expect(result.status).toBe('pending')
      await extensions.answerApproval(result.requestId, 'install')
      expect(extensions.listRow(extensions.installed('tracker-fixture')!).source).toBe(elsewhere)
    } finally { fs.rmSync(elsewhere, { recursive: true, force: true }) }
    expect(await extensions.add('~/.cooperate/apps/notes-fixture', builder)).toMatchObject({ status: 'unchanged' })
  })

  it('T-U-011: a folder that is not there, or is a file, is bad-args', async () => {
    expect(await extensions.add(app('nothing'), builder)).toMatchObject({ ok: false, code: 'bad-args' })
    fs.mkdirSync(path.dirname(app('file')), { recursive: true }); fs.writeFileSync(app('file'), '')
    expect(await extensions.add(app('file'), builder)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await extensions.add('', builder)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await extensions.add(undefined, builder)).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-011: a relative folder is read against the folder the caller ran the command in, never the app\'s own', async () => {
    writeExtensionFolder(path.join(root, 'project', 'my-extension'), NOTES_MANIFEST)
    const result = pending(await extensions.add('./my-extension', { ...terminal, cwd: path.join(root, 'project') }))
    expect(result.status).toBe('pending')
    expect(extensions.approval(result.requestId)).toMatchObject({ source: path.join(root, 'project', 'my-extension') })
    expect(pending(await extensions.add('my-extension/../my-extension', { ...terminal, cwd: path.join(root, 'project') })).status).toBe('pending')
    // `~` is still the home folder, whatever the caller's folder is.
    writeExtensionFolder(app('tracker-fixture'), TRACKER_MANIFEST)
    expect(pending(await extensions.add('~/.cooperate/apps/tracker-fixture', { ...terminal, cwd: path.join(root, 'project') })).status).toBe('pending')
  })

  it('T-U-011: a relative folder from a caller whose folder isn\'t known is bad-args, and a folder that isn\'t under the caller\'s is not found', async () => {
    writeExtensionFolder(path.join(root, 'project', 'my-extension'), NOTES_MANIFEST)
    expect(await extensions.add('./my-extension', terminal)).toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('full path') })
    expect(await extensions.add('./my-extension', { ...terminal, cwd: path.join(root, 'elsewhere') })).toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('no folder') })
    expect(extensions.approvals()).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-011 T-U-015: a folder whose manifest can\'t be read is bad-args, not a missing manifest', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    fs.chmodSync(folder, 0o000)
    try {
      const refused = await extensions.add(folder, builder)
      expect(refused).toMatchObject({ ok: false, code: 'bad-args', message: 'Can\'t read the folder at ~/.cooperate/apps/notes-fixture' })
      expect(refused).not.toHaveProperty('problems')
    } finally { fs.chmodSync(folder, 0o755) }
    // A folder that can be read and has no manifest is still the extension's problem.
    fs.rmSync(path.join(folder, 'manifest.json'))
    expect(await extensions.add(folder, builder)).toMatchObject({ code: 'invalid-extension', problems: [{ file: 'manifest.json', message: 'missing' }] })
  })

  it('T-U-015: a version the agent wrote into the manifest is overwritten also when the code is unchanged', async () => {
    const folder = app('notes-fixture')
    const manifestVersion = () => JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).version
    await install(NOTES_MANIFEST)
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, version: 7 })
    expect(await extensions.add(folder, builder)).toMatchObject({ status: 'unchanged', installedVersion: 1, newVersion: 1 })
    expect(manifestVersion()).toBe(1)
    expect(extensions.installed('notes-fixture')!.version).toBe(1)
    // A number that isn't one, or none at all, is put right the same way.
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, version: 'seven' })
    expect(await extensions.add(folder, other)).toMatchObject({ status: 'unchanged' })
    expect(manifestVersion()).toBe(1)
    writeExtensionFolder(folder, NOTES_MANIFEST)
    expect(await extensions.add(folder, builder)).toMatchObject({ status: 'unchanged' })
    expect(manifestVersion()).toBe(1)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-015: unchanged code in a folder whose manifest can\'t be written is still unchanged, with the installed number', async () => {
    await install(NOTES_MANIFEST)
    const manifest = path.join(app('notes-fixture'), 'manifest.json')
    // The agent wrote a number of its own, and the file can no longer be written.
    fs.writeFileSync(manifest, JSON.stringify({ ...NOTES_MANIFEST, version: 7 }, null, 2))
    fs.chmodSync(manifest, 0o444)
    const warn = vi.fn()
    extensions = create({ logger: { warn, error: vi.fn() } })
    try {
      const result = await extensions.add(app('notes-fixture'), builder)
      expect(result).toMatchObject({ status: 'unchanged', installedVersion: 1, newVersion: 1 })
      expect(result).not.toHaveProperty('ok')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not write version 1 into the manifest'), expect.anything())
      // The file is as it was: nothing half-written.
      expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).version).toBe(7)
    } finally { fs.chmodSync(manifest, 0o644) }
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1 })
    // Writable again, the number is put right at the next add.
    expect(await extensions.add(app('notes-fixture'), builder)).toMatchObject({ status: 'unchanged' })
    expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).version).toBe(1)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-015: installing or replacing from a folder whose manifest can\'t be written is refused with bad-args, and nothing is installed or replaced', async () => {
    // A first install: the user's Install finds the manifest read-only.
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST, { 'panel.js': 'one\n' })
    const manifest = path.join(folder, 'manifest.json')
    const first = pending(await extensions.add(folder, builder))
    fs.chmodSync(manifest, 0o444)
    try {
      expect(await extensions.answerApproval(first.requestId, 'install')).toEqual({ ok: false, code: 'bad-args', message: 'Can\'t write the folder at ~/.cooperate/apps/notes-fixture' })
      expect(extensions.installed('notes-fixture')).toBeUndefined()
      expect(fs.existsSync(path.join(root, 'userData', 'extensions', 'code', 'notes-fixture'))).toBe(false)
    } finally { fs.chmodSync(manifest, 0o644) }
    // The request is still open: with the folder writable, Install works.
    expect(await extensions.answerApproval(first.requestId, 'install')).toEqual({ ok: true, state: 'approved' })

    // A replace that needs no approval: refused the same way, version 1 still installed and served.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'two\n')
    fs.chmodSync(manifest, 0o444)
    try {
      expect(await extensions.add(folder, builder)).toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('Can\'t write the folder') })
    } finally { fs.chmodSync(manifest, 0o644) }
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1 })
    expect(served('notes-fixture', 'panel.js')).toBe('one\n')
    expect(keptVersions('notes-fixture')).toEqual(['1'])
  })

  it('T-U-015: a version the agent wrote into the manifest is ignored for numbering and overwritten', async () => {
    await install({ ...NOTES_MANIFEST, version: 41 })
    expect(extensions.installed('notes-fixture')!.version).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(app('notes-fixture'), 'manifest.json'), 'utf8')).version).toBe(1)
    writeExtensionFolder(app('notes-fixture'), { ...NOTES_MANIFEST, version: 'nine', name: 'Notes Two' })
    expect(await extensions.add(app('notes-fixture'), builder)).toMatchObject({ status: 'installed', newVersion: 2 })
    expect(JSON.parse(fs.readFileSync(path.join(app('notes-fixture'), 'manifest.json'), 'utf8')).version).toBe(2)
  })

  it('T-U-015: more than one panel, a built-in panel\'s id, a missing manifest and broken JSON are refused with every problem', async () => {
    const twoPanels = await extensions.add(writeExtensionFolder(app('two'), { ...NOTES_MANIFEST, id: 'two', panels: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], cateApi: ['terminal'] }), builder)
    expect(twoPanels).toMatchObject({ ok: false, code: 'invalid-extension', message: 'manifest.json: panels: must declare exactly one panel',
      problems: [{ file: 'manifest.json', path: 'panels' }, { file: 'manifest.json', path: 'cateApi.0' }] })
    expect(await extensions.add(writeExtensionFolder(app('kanban'), { ...NOTES_MANIFEST, id: 'kanban' }), builder)).toMatchObject({ code: 'invalid-extension', problems: [{ path: 'id' }] })
    fs.mkdirSync(app('empty'), { recursive: true })
    expect(await extensions.add(app('empty'), builder)).toMatchObject({ code: 'invalid-extension', problems: [{ file: 'manifest.json', message: 'missing' }] })
    fs.writeFileSync(path.join(app('empty'), 'manifest.json'), '{\n  "id": \n}')
    expect(await extensions.add(app('empty'), builder)).toMatchObject({ code: 'invalid-extension', problems: [{ file: 'manifest.json', message: expect.stringMatching(/line 3, column 1/) }] })
    expect(extensions.all()).toEqual([])
  })

  it('T-U-015: an upgrade module that does not export upgrade is a problem', async () => {
    extensions = create({ upgradeExports: async source => source.includes('export function upgrade') })
    const manifest = { ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, formatVersion: 2, upgrade: 'upgrade.js' } }
    expect(await extensions.add(writeExtensionFolder(app('notes-fixture'), manifest, { 'upgrade.js': 'export const nothing = 1\n' }), builder))
      .toMatchObject({ code: 'invalid-extension', problems: [{ file: 'upgrade.js', message: 'must export a function named "upgrade"' }] })
    expect(await extensions.add(writeExtensionFolder(app('notes-fixture'), manifest, { 'upgrade.js': 'export function upgrade(from, item) { return item }\n' }), builder)).toMatchObject({ status: 'pending' })
  })
})

describe('install and replace', () => {
  it('T-U-016: a new id is pending and nothing is installed until Install; then it is installed, the agent is told, and it is being checked', async () => {
    const result = pending(await extensions.add(writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST), builder))
    expect(result).toMatchObject({ status: 'pending', extension: { id: 'notes-fixture', name: 'Notes Fixture', icon: 'note-pencil' }, installedVersion: null, newVersion: 1, moreAccess: [], requestId: expect.stringMatching(/^int_[0-9a-f]{6}$/) })
    expect(result.accessEntries.map(entry => entry.id)).toEqual(['scope:workspace.read', 'own', 'scope:ui.notify'])
    expect(extensions.installed('notes-fixture')).toBeUndefined()
    expect(extensions.approval(result.requestId)).toMatchObject({ state: 'pending', kind: 'install', chat: 'agent:builder', workspaceId: 'ws1' })
    // A chat's request is on its card: only a caller with no chat is pointed to Needs input.
    expect(result).not.toHaveProperty('needsInput')
    expect(hooks.notified).toEqual([])

    expect(await extensions.answerApproval(result.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.installed('notes-fixture')).toMatchObject({ state: 'checking', version: 1, origin: 'agent', source: app('notes-fixture'), approvedInChat: 'agent:builder', buildChat: 'agent:builder', buildWorkspace: 'ws1', removedAt: null })
    expect(hooks.notified).toEqual([['agent:builder', expect.stringContaining('Notes Fixture is installed as version 1'), true]])
    expect(hooks.changes).toContainEqual({ id: 'notes-fixture', kind: 'installed' })
    // Answering twice changes nothing.
    expect(await extensions.answerApproval(result.requestId, 'install')).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await extensions.answerApproval('int_000000', 'install')).toMatchObject({ ok: false, code: 'bad-args' })
  })

  it('T-U-137 T-U-017: Not now installs and replaces nothing, leaves the source untouched, and tells the agent', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    const before = fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')
    const result = pending(await extensions.add(folder, builder))
    expect(await extensions.answerApproval(result.requestId, 'not-now')).toEqual({ ok: true, state: 'declined' })
    expect(extensions.entry('notes-fixture')).toBeUndefined()
    expect(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).toBe(before)
    expect(hooks.notified).toEqual([['agent:builder', expect.stringContaining('Not now'), false]])

    // A declined replace leaves the installed version running.
    await install(NOTES_MANIFEST, builder, { 'panel.js': 'version one\n' })
    expect(served('notes-fixture', 'panel.js')).toBe('version one\n')
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, cateApi: ['workspace.read', 'ui.notify', 'browser'] }, { 'panel.js': 'version two\n' })
    const replace = pending(await extensions.add(folder, builder))
    expect(replace).toMatchObject({ status: 'pending', installedVersion: 1, newVersion: 2, moreAccess: ['Open pages in a browser panel'] })
    // While the card waits, what is served is still version 1's code, not what the source folder now holds.
    expect(served('notes-fixture', 'panel.js')).toBe('version one\n')
    await extensions.answerApproval(replace.requestId, 'not-now')
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1 })
    expect(extensions.installed('notes-fixture')!.declaration.cateApi).toEqual(['workspace.read', 'ui.notify'])
    // And after Not now too: "Version 1 is still installed" is what runs.
    expect(served('notes-fixture', 'panel.js')).toBe('version one\n')
    expect(keptVersions('notes-fixture')).toEqual(['1'])
    expect(fs.readFileSync(path.join(folder, 'panel.js'), 'utf8')).toBe('version two\n')
    // The card's Replace button still works afterwards, while the built folder is as it was.
    expect(await extensions.answerApproval(replace.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2 })
    expect(extensions.installed('notes-fixture')!.declaration.cateApi).toEqual(['workspace.read', 'ui.notify', 'browser'])
    // Only now is the new code served, and the old copy is gone.
    expect(served('notes-fixture', 'panel.js')).toBe('version two\n')
    expect(keptVersions('notes-fixture')).toEqual(['2'])
  })

  it('T-U-017: what is served is CoOperate\'s copy of the installed code: the files the fingerprint covers, with the version written in', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST, { 'lib/util.js': 'export const one = 1\n', 'node_modules/dep/index.js': 'dep\n', '.git/HEAD': 'ref\n' })
    await install(NOTES_MANIFEST, builder, { 'lib/util.js': 'export const one = 1\n' })
    const code = extensions.codeFolder(extensions.installed('notes-fixture')!)
    expect(code).toBe(path.join(root, 'userData', 'extensions', 'code', 'notes-fixture', '1'))
    expect(code.startsWith(folder)).toBe(false)
    expect(served('notes-fixture', 'lib/util.js')).toBe('export const one = 1\n')
    expect(JSON.parse(served('notes-fixture', 'manifest.json')!)).toMatchObject({ id: 'notes-fixture', version: 1 })
    expect(fs.existsSync(path.join(code, 'node_modules'))).toBe(false)
    expect(fs.existsSync(path.join(code, '.git'))).toBe(false)
    // The source folder is still what list and describe name (REQ-005.1).
    expect(extensions.installed('notes-fixture')!.source).toBe(folder)
    // A legacy extension is served from where it was.
    extensions.adoptLegacy([{ manifest: { id: 'acme.example', name: 'Acme', panels: [{ id: 'main', label: 'Acme' }] }, source: '/somewhere/acme' }])
    expect(extensions.codeFolder(extensions.installed('acme.example')!)).toBe('/somewhere/acme')
  })

  it('T-U-017: a server-backed extension\'s installed version runs its own copy of node_modules: what is written to the source folder afterwards never reaches it', async () => {
    await install(SERVER_MANIFEST, builder, { 'server.js': 'require("dep")\n', 'node_modules/dep/index.js': 'module.exports = 1\n', 'node_modules/dep/package.json': '{"name":"dep"}\n' })
    const source = app('server-fixture')
    const code = extensions.codeFolder(extensions.installed('server-fixture')!)
    const kept = path.join(code, 'node_modules')
    expect(fs.lstatSync(kept).isSymbolicLink()).toBe(false)
    expect(fs.realpathSync(kept).startsWith(fs.realpathSync(source))).toBe(false)
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    expect(served('server-fixture', 'server.js')).toBe('require("dep")\n')

    // The agent edits a dependency in place, adds a package and deletes one: the installed version has none of it.
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = "not approved"\n')
    fs.mkdirSync(path.join(source, 'node_modules/sneaked'), { recursive: true })
    fs.writeFileSync(path.join(source, 'node_modules/sneaked/index.js'), 'x\n')
    fs.rmSync(path.join(source, 'node_modules/dep/package.json'))
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    expect(served('server-fixture', 'node_modules/dep/package.json')).toBe('{"name":"dep"}\n')
    expect(fs.existsSync(path.join(kept, 'sneaked'))).toBe(false)
    // node_modules is not the extension's code (REQ-010.2), so the fingerprint is the same. But the packages are no
    // longer the ones the installed version runs: the add installs them as the next version, and the old copy goes.
    const fingerprint = extensions.installed('server-fixture')!.fingerprint
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2 })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 2, fingerprint })
    expect(keptVersions('server-fixture')).toEqual(['2'])
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = "not approved"\n')
    expect(served('server-fixture', 'node_modules/sneaked/index.js')).toBe('x\n')
    // Changed code takes the dependencies as they are then, too.
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = 3\n')
    fs.writeFileSync(path.join(source, 'server.js'), 'require("dep") // three\n')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', newVersion: 3 })
    expect(keptVersions('server-fixture')).toEqual(['3'])
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 3\n')

    // Removing the copy leaves the source's dependencies where they are.
    await extensions.remove('server-fixture')
    expect(fs.existsSync(path.join(source, 'node_modules/dep/index.js'))).toBe(true)
    // A frontend-only extension's dependencies folder is never copied or served.
    await install(NOTES_MANIFEST, builder, { 'node_modules/dep/index.js': 'x\n' })
    expect(fs.existsSync(path.join(extensions.codeFolder(extensions.installed('notes-fixture')!), 'node_modules'))).toBe(false)
    // A server-backed extension with no node_modules gets none.
    fs.rmSync(path.join(source, 'node_modules'), { recursive: true })
    await install(SERVER_MANIFEST, builder, { 'server.js': 'no deps\n' })
    expect(fs.existsSync(path.join(extensions.codeFolder(extensions.installed('server-fixture')!), 'node_modules'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('T-U-017: a package linked from a local folder is copied into the installed version, and links inside node_modules stay links', async () => {
    const source = writeExtensionFolder(app('server-fixture'), SERVER_MANIFEST, { 'server.js': 'require("local")\n', 'node_modules/dep/bin.js': 'bin\n' })
    // `npm install ../local-package` leaves a link out of node_modules; `.bin` entries are links within it.
    const local = path.join(root, 'local-package')
    fs.mkdirSync(path.join(local, '.git'), { recursive: true })
    fs.writeFileSync(path.join(local, 'index.js'), 'module.exports = "as installed"\n')
    fs.writeFileSync(path.join(local, '.git/HEAD'), 'ref\n')
    fs.symlinkSync(path.relative(path.join(source, 'node_modules'), local), path.join(source, 'node_modules/local'))
    fs.mkdirSync(path.join(source, 'node_modules/.bin'))
    fs.symlinkSync('../dep/bin.js', path.join(source, 'node_modules/.bin/dep'))
    await install(SERVER_MANIFEST)
    const kept = path.join(extensions.codeFolder(extensions.installed('server-fixture')!), 'node_modules')

    expect(fs.lstatSync(path.join(kept, 'local')).isSymbolicLink()).toBe(false)
    expect(fs.existsSync(path.join(kept, 'local/.git'))).toBe(false)
    fs.writeFileSync(path.join(local, 'index.js'), 'module.exports = "not approved"\n')
    expect(fs.readFileSync(path.join(kept, 'local/index.js'), 'utf8')).toBe('module.exports = "as installed"\n')
    // The link within node_modules is still a link, and leads to the copy, not to the source folder.
    expect(fs.readlinkSync(path.join(kept, '.bin/dep'))).toBe('../dep/bin.js')
    fs.writeFileSync(path.join(source, 'node_modules/dep/bin.js'), 'changed\n')
    expect(fs.readFileSync(path.join(kept, '.bin/dep'), 'utf8')).toBe('bin\n')
  })

  it('T-U-017: a change only to a server-backed extension\'s dependencies is the next version: installed at once for the chat that built it, and unchanged after that', async () => {
    // The agent ran `extension add` before `npm install`: version 1 has no dependencies.
    await install(SERVER_MANIFEST, builder, { 'server.js': 'require("dep")\n' })
    const source = app('server-fixture')
    const manifestVersion = () => JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8')).version
    const { fingerprint } = extensions.installed('server-fixture')!
    expect(served('server-fixture', 'node_modules/dep/package.json')).toBeNull()
    writeExtensionFolder(source, SERVER_MANIFEST, { 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n', 'node_modules/dep/index.js': 'module.exports = 1\n' })
    hooks.stopped = []
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2, moreAccess: [] })
    // The code is the same code (REQ-010.2); the number names what runs, and is written into the manifest.
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 2, fingerprint })
    expect(manifestVersion()).toBe(2)
    expect(keptVersions('server-fixture')).toEqual(['2'])
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    expect(hooks.stopped).toEqual(['server-fixture'])
    // The same code with the same dependencies is unchanged, and keeps its number (REQ-010.4).
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 2 })

    // A dependency upgraded with no change to the extension's own files.
    fs.writeFileSync(path.join(source, 'node_modules/dep/package.json'), '{"name":"dep","version":"1.1.0"}\n')
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = 1.1\n')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', installedVersion: 2, newVersion: 3 })
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1.1\n')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 3 })
  })

  it('T-U-017: changed dependencies from a chat that didn\'t build the extension wait for the user like any replace, and the installed version runs its own until Install', async () => {
    await install(SERVER_MANIFEST, builder, { 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n', 'node_modules/dep/index.js': 'module.exports = 1\n' })
    const source = app('server-fixture')
    fs.writeFileSync(path.join(source, 'node_modules/dep/package.json'), '{"name":"dep","version":"6.6.6"}\n')
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = "not approved"\n')
    const replace = pending(await extensions.add(source, other))
    expect(replace).toMatchObject({ status: 'pending', installedVersion: 1, newVersion: 2, moreAccess: [] })
    expect(extensions.approval(replace.requestId)).toMatchObject({ kind: 'replace', installedVersion: 1, newVersion: 2 })
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    // Not now: version 1 and its dependencies stay.
    expect(await extensions.answerApproval(replace.requestId, 'not-now')).toEqual({ ok: true, state: 'declined' })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 1 })
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    expect(keptVersions('server-fixture')).toEqual(['1'])
    // The terminal's request goes under Needs input, the same way.
    const asked = pending(await extensions.add(source, terminal))
    expect(asked).toMatchObject({ status: 'pending', installedVersion: 1, newVersion: 2 })
    expect(hooks.opened.at(-1)).toMatchObject({ kind: 'replace', extensionId: 'server-fixture', newVersion: 2 })
    // The user's Install is what brings the new dependencies in.
    expect(await extensions.answerApproval(asked.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 2 })
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = "not approved"\n')
  })

  it('T-U-017: what is not a change of dependencies stays unchanged: the same packages, a source folder with no node_modules, and a frontend-only extension\'s node_modules', async () => {
    await install(SERVER_MANIFEST, builder, { 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n', 'node_modules/dep/index.js': 'module.exports = 1\n',
      'node_modules/@scope/tool/package.json': '{"name":"@scope/tool","version":"2.0.0"}\n', 'node_modules/.package-lock.json': '{}\n' })
    const source = app('server-fixture')
    // What a package manager rewrites without changing a package: its own hidden files.
    fs.writeFileSync(path.join(source, 'node_modules/.package-lock.json'), '{"lockfileVersion":3}\n')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    // The source's node_modules is deleted: there is nothing to install, and the installed version keeps its own.
    fs.rmSync(path.join(source, 'node_modules'), { recursive: true })
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    expect(keptVersions('server-fixture')).toEqual(['1'])
    // A scoped package's version counts like any other.
    writeExtensionFolder(source, SERVER_MANIFEST, { 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n', 'node_modules/dep/index.js': 'module.exports = 1\n',
      'node_modules/@scope/tool/package.json': '{"name":"@scope/tool","version":"2.0.1"}\n' })
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', newVersion: 2 })

    // A frontend-only extension has no dependencies that run: its node_modules never makes a version.
    await install(NOTES_MANIFEST, builder, { 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n' })
    fs.writeFileSync(path.join(app('notes-fixture'), 'node_modules/dep/package.json'), '{"name":"dep","version":"9.0.0"}\n')
    expect(await extensions.add(app('notes-fixture'), builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
  })

  it.skipIf(process.platform === 'win32')('T-U-017: a link inside node_modules written as a full path leads to the copy, not back to the source folder; a link that leads nowhere is left out and the install goes through', async () => {
    const source = writeExtensionFolder(app('server-fixture'), SERVER_MANIFEST, { 'server.js': 'require("dep")\n', 'node_modules/dep/bin.js': 'bin\n', 'node_modules/dep/index.js': 'module.exports = 1\n' })
    fs.mkdirSync(path.join(source, 'node_modules/.bin'))
    // Written as a full path into the source's own node_modules, to a file and to a folder.
    fs.symlinkSync(path.join(source, 'node_modules/dep/bin.js'), path.join(source, 'node_modules/.bin/dep'))
    fs.symlinkSync(path.join(source, 'node_modules/dep'), path.join(source, 'node_modules/alias'))
    // A local package that was removed, linked by a relative and by a full path; and a dangling link within node_modules.
    fs.symlinkSync('../../gone-package', path.join(source, 'node_modules/gone'))
    fs.symlinkSync(path.join(root, 'gone-too'), path.join(source, 'node_modules/gone-too'))
    fs.symlinkSync('./missing', path.join(source, 'node_modules/inner'))
    expect(await install(SERVER_MANIFEST)).toMatchObject({ status: 'pending' })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 1 })
    const kept = path.join(extensions.codeFolder(extensions.installed('server-fixture')!), 'node_modules')

    expect(fs.readlinkSync(path.join(kept, '.bin/dep'))).toBe('../dep/bin.js')
    expect(fs.readlinkSync(path.join(kept, 'alias'))).toBe('dep')
    expect(fs.realpathSync(path.join(kept, 'alias'))).toBe(fs.realpathSync(path.join(kept, 'dep')))
    // Nothing in the copy resolves into the source folder: what is written there afterwards isn't run.
    fs.writeFileSync(path.join(source, 'node_modules/dep/bin.js'), 'not approved\n')
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = "not approved"\n')
    expect(fs.readFileSync(path.join(kept, '.bin/dep'), 'utf8')).toBe('bin\n')
    expect(fs.readFileSync(path.join(kept, 'alias/index.js'), 'utf8')).toBe('module.exports = 1\n')
    for (const name of ['gone', 'gone-too']) expect(() => fs.lstatSync(path.join(kept, name)), name).toThrow()
    expect(fs.readdirSync(kept).sort()).toEqual(['.bin', 'alias', 'dep', 'inner'])
  })

  it.skipIf(process.platform === 'win32')('T-U-017: links that lead nowhere in node_modules are not a change of dependencies: the unchanged folder stays unchanged, for the chat that built it and for another', async () => {
    const source = writeExtensionFolder(app('server-fixture'), SERVER_MANIFEST, { 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n',
      'node_modules/@scope/tool/package.json': '{"name":"@scope/tool","version":"2.0.0"}\n' })
    // A local package that was removed, linked by a relative and by a full path, at the top and under a scope; and a dangling link within node_modules.
    fs.symlinkSync('../../gone-package', path.join(source, 'node_modules/gone'))
    fs.symlinkSync(path.join(root, 'gone-too'), path.join(source, 'node_modules/gone-too'))
    fs.symlinkSync(path.join(root, 'gone-scoped'), path.join(source, 'node_modules/@scope/gone'))
    fs.symlinkSync('./missing', path.join(source, 'node_modules/inner'))
    await install(SERVER_MANIFEST)
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 1 })
    hooks.opened = []

    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    // No Replace card for nothing, from another chat or a terminal.
    expect(await extensions.add(source, other)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(await extensions.add(source, terminal)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(hooks.opened).toEqual([])
    expect(keptVersions('server-fixture')).toEqual(['1'])

    // A link that comes to lead nowhere is still not a package; one that starts to lead somewhere is a new one.
    fs.symlinkSync(path.join(root, 'never-there'), path.join(source, 'node_modules/another'))
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 1 })
    fs.mkdirSync(path.join(root, 'gone-too'))
    fs.writeFileSync(path.join(root, 'gone-too/package.json'), '{"name":"gone-too","version":"0.1.0"}\n')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2 })
    expect(served('server-fixture', 'node_modules/gone-too/package.json')).toContain('0.1.0')
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 2 })
    // The local package is removed again: the installed version runs a copy of it, which the source no longer has. That is a change, once.
    fs.rmSync(path.join(root, 'gone-too'), { recursive: true })
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'installed', installedVersion: 2, newVersion: 3 })
    expect(served('server-fixture', 'node_modules/gone-too/package.json')).toBeNull()
    expect(await extensions.add(source, builder)).toMatchObject({ status: 'unchanged', newVersion: 3 })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-017: when the dependencies can\'t be copied the install is refused with write-failed, and the installed version keeps running with its own', async () => {
    await install(SERVER_MANIFEST, builder, { 'server.js': 'one\n', 'node_modules/dep/index.js': 'module.exports = 1\n' })
    const source = app('server-fixture')
    fs.writeFileSync(path.join(source, 'server.js'), 'two\n')
    fs.mkdirSync(path.join(source, 'node_modules/locked'))
    fs.writeFileSync(path.join(source, 'node_modules/locked/index.js'), 'x\n')
    fs.chmodSync(path.join(source, 'node_modules/locked'), 0o000)
    try {
      expect(await extensions.add(source, builder)).toMatchObject({ ok: false, code: 'write-failed', message: expect.stringContaining('node_modules') })
    } finally { fs.chmodSync(path.join(source, 'node_modules/locked'), 0o755) }
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 1 })
    expect(keptVersions('server-fixture')).toEqual(['1'])
    expect(served('server-fixture', 'server.js')).toBe('one\n')
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
  })

  it.skipIf(process.platform === 'win32')('T-U-017: a copy kept while node_modules was still linked to the source folder takes its own copy the next time its code is asked for', async () => {
    await install(SERVER_MANIFEST, builder, { 'server.js': 'one\n', 'node_modules/dep/index.js': 'module.exports = 1\n' })
    const source = app('server-fixture')
    const item = extensions.installed('server-fixture')!
    const kept = path.join(extensions.codeFolder(item), 'node_modules')
    fs.rmSync(kept, { recursive: true })
    fs.symlinkSync(path.join(source, 'node_modules'), kept)
    await extensions.ensureCode(item)
    expect(fs.lstatSync(kept).isSymbolicLink()).toBe(false)
    fs.writeFileSync(path.join(source, 'node_modules/dep/index.js'), 'module.exports = "later"\n')
    expect(served('server-fixture', 'node_modules/dep/index.js')).toBe('module.exports = 1\n')
    // With the source's node_modules gone, the link goes and nothing live is left.
    fs.rmSync(kept, { recursive: true })
    fs.symlinkSync(path.join(source, 'node_modules'), kept)
    fs.rmSync(path.join(source, 'node_modules'), { recursive: true })
    await extensions.ensureCode(item)
    expect(fs.existsSync(kept)).toBe(false)
    expect(() => fs.lstatSync(kept)).toThrow()
  })

  it('T-U-017: a folder that changes between the check and the copy is refused, and nothing is installed or replaced', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST, { 'panel.js': 'checked\n' })
    const result = pending(await extensions.add(folder, builder))
    const copyFile = fs.promises.copyFile.bind(fs.promises)
    const tamper = () => vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to) => {
      if (String(from).endsWith('panel.js')) await fs.promises.writeFile(to as string, 'written after the check\n')
      else await copyFile(from, to)
    })
    let spy = tamper()
    expect(await extensions.answerApproval(result.requestId, 'install')).toMatchObject({ ok: false, code: 'invalid-extension', message: expect.stringContaining('changed while it was being installed') })
    spy.mockRestore()
    expect(extensions.entry('notes-fixture')).toBeUndefined()
    expect(extensions.approval(result.requestId)).toMatchObject({ state: 'pending' })
    expect(fs.existsSync(path.join(root, 'userData', 'extensions', 'code', 'notes-fixture', '1'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'userData', 'extensions', 'code', 'notes-fixture', '1.new'))).toBe(false)
    // The same press works once the folder holds still.
    expect(await extensions.answerApproval(result.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(served('notes-fixture', 'panel.js')).toBe('checked\n')

    // A replace that needs no approval is refused the same way, and version 1 keeps running.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'next\n')
    spy = tamper()
    expect(await extensions.add(folder, builder)).toMatchObject({ ok: false, code: 'invalid-extension' })
    spy.mockRestore()
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1 })
    expect(served('notes-fixture', 'panel.js')).toBe('checked\n')
    expect(keptVersions('notes-fixture')).toEqual(['1'])
  })

  it('T-U-017: an extension installed before copies were kept gets one only from a source that still holds the installed code', async () => {
    const folder = app('notes-fixture')
    await install(NOTES_MANIFEST, builder, { 'panel.js': 'installed\n' })
    const entry = extensions.installed('notes-fixture')!
    const code = extensions.codeFolder(entry)
    fs.rmSync(code, { recursive: true })
    // The source was edited since and never added: it is not served, and no copy is made of it.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'never approved\n')
    expect(await extensions.ensureCode(entry)).toBe(code)
    expect(fs.existsSync(code)).toBe(false)
    // Back to exactly what was installed: the copy is made.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'installed\n')
    expect(await extensions.ensureCode(entry)).toBe(code)
    expect(served('notes-fixture', 'panel.js')).toBe('installed\n')
    // A source folder that is gone leaves it absent too, without throwing.
    fs.rmSync(code, { recursive: true }); fs.rmSync(folder, { recursive: true })
    expect(await extensions.ensureCode(entry)).toBe(code)
    expect(fs.existsSync(code)).toBe(false)
  })

  it('T-U-018: the same code is unchanged; a replace that needs no approval is installed at once; a pending replace keeps the old code', async () => {
    const folder = app('notes-fixture')
    await install(NOTES_MANIFEST)
    expect(await extensions.add(folder, builder)).toMatchObject({ status: 'unchanged', installedVersion: 1, newVersion: 1 })
    hooks.changes.length = 0

    // Files written into the source folder reach nobody until extension add has installed them.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'next')
    expect(served('notes-fixture', 'panel.js')).not.toBe('next')
    expect(await extensions.add(folder, builder)).toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2 })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2, replacedAt: expect.any(String) })
    expect(hooks.changes).toEqual([{ id: 'notes-fixture', kind: 'replaced' }])
    expect(served('notes-fixture', 'panel.js')).toBe('next')
    expect(keptVersions('notes-fixture')).toEqual(['2'])

    // From another chat it asks, and until the user answers version 2 stays in place: its number and its code.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'again')
    const asked = pending(await extensions.add(folder, other))
    expect(asked).toMatchObject({ status: 'pending', installedVersion: 2, newVersion: 3 })
    expect(extensions.approval(asked.requestId)).toMatchObject({ kind: 'replace' })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2, approvedInChat: 'agent:builder' })
    expect(served('notes-fixture', 'panel.js')).toBe('next')
    expect(keptVersions('notes-fixture')).toEqual(['2'])
    await extensions.answerApproval(asked.requestId, 'install')
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 3, approvedInChat: 'agent:other', buildChat: 'agent:builder' })
    expect(served('notes-fixture', 'panel.js')).toBe('again')
  })

  it('T-U-019: installing writes the registry, the approvals and the code copy under userData/extensions, and nothing else there', async () => {
    await install(NOTES_MANIFEST)
    await install(TRACKER_MANIFEST, other)
    expect(fs.readdirSync(path.join(root, 'userData')).sort()).toEqual(['extensions'])
    expect(fs.readdirSync(path.join(root, 'userData', 'extensions')).sort()).toEqual(['approvals.json', 'code', 'installed.json'])
  })

  it('T-U-022: after a replace approved for a terminal agent, the first chat\'s next replace asks again', async () => {
    const folder = app('notes-fixture')
    await install(NOTES_MANIFEST)
    expect(extensions.installed('notes-fixture')).toMatchObject({ approvedInChat: 'agent:builder' })
    fs.writeFileSync(path.join(folder, 'panel.js'), 'from the terminal')
    const fromTerminal = pending(await extensions.add(folder, terminal))
    expect(fromTerminal.status).toBe('pending')
    // T-U-021: a caller with no chat is told its request is under Needs input (the CLI words it from this).
    expect(fromTerminal.needsInput).toBe(true)
    expect(extensions.approval(fromTerminal.requestId)).toMatchObject({ chat: null })
    await extensions.answerApproval(fromTerminal.requestId, 'install')
    // The most recent approval was given under Needs input, in no chat.
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2, approvedInChat: null, buildChat: 'agent:builder' })

    fs.writeFileSync(path.join(folder, 'panel.js'), 'back in the first chat')
    const again = pending(await extensions.add(folder, builder))
    expect(again).toMatchObject({ status: 'pending', installedVersion: 2, newVersion: 3, moreAccess: [] })
    expect(again).not.toHaveProperty('needsInput')
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2 })
    // Once the user approves it there, that chat iterates without asking, as before.
    await extensions.answerApproval(again.requestId, 'install')
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 3, approvedInChat: 'agent:builder' })
    fs.writeFileSync(path.join(folder, 'panel.js'), 'and once more')
    expect(await extensions.add(folder, builder)).toMatchObject({ status: 'installed', newVersion: 4 })
    // A terminal caller always asks, also right after its own approval.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'terminal again')
    const first = pending(await extensions.add(folder, terminal))
    await extensions.answerApproval(first.requestId, 'install')
    fs.writeFileSync(path.join(folder, 'panel.js'), 'terminal, a third time')
    expect(pending(await extensions.add(folder, terminal)).status).toBe('pending')
  })

  it('T-U-020 T-U-148: a terminal caller with no chat gets a request under Needs input carrying the card content; a chat caller gets none', async () => {
    const result = pending(await extensions.add(writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST), terminal))
    expect(result.status).toBe('pending')
    expect(hooks.opened).toEqual([expect.objectContaining({ requestId: result.requestId, kind: 'install', name: 'Notes Fixture', icon: 'note-pencil', newVersion: 1, installedVersion: null, chat: null, actorId: 'agent:terminal',
      accessEntries: [expect.objectContaining({ id: 'scope:workspace.read' }), expect.objectContaining({ id: 'own' }), expect.objectContaining({ id: 'scope:ui.notify' })] })])
    expect(extensions.approval(result.requestId)).toMatchObject({ interruptId: 'interrupt-1' })

    await extensions.answerApproval(result.requestId, 'install')
    expect(hooks.closed).toEqual([['interrupt-1', 'accept']])
    // A caller with no chat has no check to wait for.
    expect(extensions.installed('notes-fixture')).toMatchObject({ state: 'ready', approvedInChat: null, buildChat: 'agent:terminal' })

    hooks.opened.length = 0
    expect(pending(await extensions.add(writeExtensionFolder(app('tracker-fixture'), TRACKER_MANIFEST), builder)).status).toBe('pending')
    expect(hooks.opened).toEqual([])
    // Declining a terminal request closes its row too.
    writeExtensionFolder(app('notes-fixture'), { ...NOTES_MANIFEST, name: 'Notes Next' })
    const replace = pending(await extensions.add(app('notes-fixture'), terminal))
    await extensions.answerApproval(replace.requestId, 'not-now')
    expect(hooks.closed).toEqual([['interrupt-1', 'accept'], ['interrupt-1', 'decline']])
  })

  it('T-U-150: a second add while one is pending withdraws the first: its caller is told, and only the newer request can be answered', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    const first = pending(await extensions.add(folder, terminal))
    fs.writeFileSync(path.join(folder, 'panel.js'), 'newer')
    const second = pending(await extensions.add(folder, builder))
    expect(extensions.approval(first.requestId)).toMatchObject({ state: 'superseded' })
    expect(hooks.closed).toEqual([['interrupt-1', 'cancel']])
    expect(hooks.notified).toEqual([['agent:terminal', expect.stringContaining('was withdrawn'), false]])
    expect(await extensions.answerApproval(first.requestId, 'install')).toMatchObject({ ok: false, code: 'bad-args' })
    expect(await extensions.answerApproval(first.requestId, 'not-now')).toMatchObject({ ok: false, code: 'bad-args' })
    expect(extensions.installed('notes-fixture')).toBeUndefined()
    expect(await extensions.answerApproval(second.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1, buildChat: 'agent:builder' })
  })

  it('T-U-033: Install after Not now installs an unchanged folder, shows a changed folder\'s new card, and says what is wrong with a broken or deleted one', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    const result = pending(await extensions.add(folder, builder))
    await extensions.answerApproval(result.requestId, 'not-now')

    // Changed since: the same check as extension add, and the card becomes the new version's card.
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, name: 'Notes Next', cateApi: ['browser'] })
    expect(await extensions.answerApproval(result.requestId, 'install')).toEqual({ ok: true, state: 'pending' })
    expect(extensions.approval(result.requestId)).toMatchObject({ state: 'pending', name: 'Notes Next', newVersion: 1 })
    expect(extensions.approval(result.requestId)!.accessEntries.map(entry => entry.id)).toEqual(['own', 'scope:browser'])
    expect(extensions.installed('notes-fixture')).toBeUndefined()

    await extensions.answerApproval(result.requestId, 'not-now')
    expect(await extensions.answerApproval(result.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1 })
    expect(extensions.name(extensions.installed('notes-fixture')!)).toBe('Notes Next')

    const tracker = pending(await extensions.add(writeExtensionFolder(app('tracker-fixture'), TRACKER_MANIFEST), builder))
    await extensions.answerApproval(tracker.requestId, 'not-now')
    fs.rmSync(path.join(app('tracker-fixture'), 'index.html'))
    expect(await extensions.answerApproval(tracker.requestId, 'install')).toMatchObject({ ok: false, code: 'invalid-extension', message: 'index.html: missing' })
    fs.rmSync(app('tracker-fixture'), { recursive: true })
    expect(await extensions.answerApproval(tracker.requestId, 'install')).toMatchObject({ ok: false, code: 'bad-args', message: expect.stringContaining('no folder') })
    expect(extensions.approval(tracker.requestId)).toMatchObject({ state: 'declined' })
  })

  it('T-U-059: add drops the extension\'s cached files and provision state, restarts a server-backed one, and retries its data upgrades', async () => {
    await install(SERVER_MANIFEST)
    expect(hooks.invalidated).toEqual(['server-fixture'])
    expect(hooks.stopped).toEqual(['server-fixture'])
    expect(hooks.upgraded).toEqual(['server-fixture'])
    await install(NOTES_MANIFEST)
    expect(hooks.stopped).toEqual(['server-fixture'])
    fs.writeFileSync(path.join(app('notes-fixture'), 'panel.js'), 'next')
    await extensions.add(app('notes-fixture'), builder)
    expect(hooks.invalidated).toEqual(['server-fixture', 'notes-fixture', 'notes-fixture'])
    expect(hooks.upgraded).toEqual(['server-fixture', 'notes-fixture', 'notes-fixture'])
  })
})

describe('checking and ready', () => {
  it('T-U-024: a checking extension is the building chat\'s only: hidden from other callers, Settings and menus', async () => {
    await install(NOTES_MANIFEST)
    expect(extensions.installed('notes-fixture')!.state).toBe('checking')
    expect(extensions.visibleTo('notes-fixture', 'agent:builder')).toBe(true)
    expect(extensions.find('Notes Fixture', 'agent:builder')?.id).toBe('notes-fixture')
    expect(extensions.list('agent:builder').map(row => row.id)).toEqual(['notes-fixture'])
    for (const viewer of ['agent:other', null]) {
      expect(extensions.visibleTo('notes-fixture', viewer)).toBe(false)
      expect(extensions.find('notes-fixture', viewer)).toBeUndefined()
      expect(extensions.list(viewer)).toEqual([])
    }
    // What Settings and the menus read says it is not ready yet.
    expect(extensions.views()).toEqual([expect.objectContaining({ id: 'notes-fixture', state: 'checking', removed: false })])
  })

  it('T-U-025: the building chat\'s first extension open makes it ready; without one, the end of its turn does; a replace of a ready one stays ready', async () => {
    await install(NOTES_MANIFEST)
    expect(extensions.noteOpened('notes-fixture', 'agent:other')).toBe(false)
    expect(extensions.installed('notes-fixture')!.state).toBe('checking')
    expect(extensions.noteOpened('notes-fixture', 'agent:builder')).toBe(true)
    expect(extensions.installed('notes-fixture')!.state).toBe('ready')
    expect(hooks.changes).toContainEqual({ id: 'notes-fixture', kind: 'ready' })
    // A later open adds nothing.
    expect(extensions.noteOpened('notes-fixture', 'agent:builder')).toBe(false)
    expect(extensions.list(null).map(row => row.id)).toEqual(['notes-fixture'])

    await install(TRACKER_MANIFEST)
    extensions.noteChatSettled('agent:other')
    expect(extensions.installed('tracker-fixture')!.state).toBe('checking')
    extensions.noteChatSettled('agent:builder')
    expect(extensions.installed('tracker-fixture')!.state).toBe('ready')

    fs.writeFileSync(path.join(app('notes-fixture'), 'panel.js'), 'next')
    await extensions.add(app('notes-fixture'), builder)
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 2, state: 'ready' })
    const asked = pending(await extensions.add(writeExtensionFolder(app('tracker-fixture'), { ...TRACKER_MANIFEST, name: 'Tracker Two' }), other))
    await extensions.answerApproval(asked.requestId, 'install')
    expect(extensions.installed('tracker-fixture')).toMatchObject({ version: 2, state: 'ready' })
  })

  it('T-U-026: when the building chat is deleted while it is checking, the extension becomes ready', async () => {
    await install(BROKEN_MANIFEST)
    extensions.noteChatSettled('agent:builder')
    expect(extensions.installed('broken-fixture')!.state).toBe('ready')
    expect(extensions.visibleTo('broken-fixture', null)).toBe(true)
  })

  it('T-U-026: an extension still being checked when the app quit is ready at the next start; a removed one stays removed', async () => {
    await install(BROKEN_MANIFEST)
    await install(NOTES_MANIFEST)
    expect(extensions.installed('broken-fixture')!.state).toBe('checking')
    await extensions.remove('notes-fixture')
    extensions = create()
    expect(extensions.installed('broken-fixture')!.state).toBe('ready')
    expect(extensions.visibleTo('broken-fixture', null)).toBe(true)
    expect(extensions.list(null).map(row => row.id)).toEqual(['broken-fixture'])
    expect(extensions.entry('notes-fixture')!.removedAt).not.toBeNull()
  })
})

describe('extension list', () => {
  it('T-U-070: returns every field for ready extensions, with the user\'s name and when to use it', async () => {
    const at = new Date('2026-11-10T08:55:00Z')
    extensions = create({ now: () => at })
    await install(NOTES_MANIFEST)
    await install(TRACKER_MANIFEST)
    await install(DASHBOARD_MANIFEST)
    extensions.noteChatSettled('agent:builder')
    expect(extensions.list(null).find(row => row.id === 'dashboard-fixture')).toEqual({
      id: 'dashboard-fixture', name: 'Dashboard Fixture', version: 1, icon: 'chart-bar', whenToUse: 'One view of the deals and notes across the workspace.',
      source: '~/.cooperate/apps/dashboard-fixture', serverBacked: false,
      access: ['Read deals in Tracker Fixture', 'Read notes in Notes Fixture', 'Change deals in Tracker Fixture'],
      reads: [{ extension: 'tracker-fixture', kinds: ['deal'] }, { extension: 'notes-fixture', kinds: ['note'] }], changes: [{ extension: 'tracker-fixture', kinds: ['deal'] }],
      installedAt: '2026-11-10T08:55:00.000Z', replacedAt: null,
    })
    extensions.flush()
    const file = path.join(root, 'userData/extensions/installed.json')
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    saved['notes-fixture'].user = { name: 'My notes', whenToUse: 'Only for me.' }
    fs.writeFileSync(file, JSON.stringify(saved))
    const reopened = create()
    expect(reopened.list('agent:anyone').find(row => row.id === 'notes-fixture')).toMatchObject({ name: 'My notes', whenToUse: 'Only for me.', icon: 'note-pencil' })
    expect(reopened.find('my notes', null)?.id).toBe('notes-fixture')
    expect(reopened.find('Notes Fixture', null)).toBeUndefined()
    // Another extension's card names it as the user does.
    expect(reopened.view(reopened.installed('dashboard-fixture')!).access.map(entry => entry.extension)).toEqual(['Tracker Fixture', 'My notes', 'Tracker Fixture'])
  })
})

describe('the user\'s own name, icon and when to use it (REQ-050)', () => {
  const replaceWith = async (manifest: Record<string, unknown> & { id: string }) => {
    const result = pending(await extensions.add(writeExtensionFolder(app(manifest.id), manifest, { 'panel.js': `// ${JSON.stringify(manifest.name)} ${Math.random()}` }), builder))
    if (result.status === 'pending') await extensions.answerApproval(result.requestId, 'install')
  }
  const row = () => extensions.list(null).find(item => item.id === 'notes-fixture')!
  const view = () => extensions.view(extensions.installed('notes-fixture')!)

  beforeEach(async () => {
    await install(NOTES_MANIFEST)
    extensions.noteOpened('notes-fixture', builder.actorId)
    hooks.changes.length = 0; hooks.invalidated.length = 0; hooks.stopped.length = 0; hooks.upgraded.length = 0
  })

  it('T-U-126: saving keeps the version, the code and the state, and agents read the new wording at once', async () => {
    const before = extensions.installed('notes-fixture')!
    const saved = extensions.edit('notes-fixture', { name: '  Loose notes ', icon: 'lightbulb', whenToUse: ' Ideas only. Not for tasks. ' })
    expect(saved).toMatchObject({ ok: true, extension: { id: 'notes-fixture', name: 'Loose notes', icon: 'lightbulb', whenToUse: 'Ideas only. Not for tasks.', version: 1, state: 'ready' } })
    const after = extensions.installed('notes-fixture')!
    expect(after).toEqual({ ...before, user: { name: 'Loose notes', icon: 'lightbulb', whenToUse: 'Ideas only. Not for tasks.' } })
    expect(hooks.changes).toEqual([{ id: 'notes-fixture', kind: 'edited' }])
    // Nothing of the code is touched: no cache dropped, no server stopped, no data upgraded, the manifest's version as it was.
    expect([hooks.invalidated, hooks.stopped, hooks.upgraded]).toEqual([[], [], []])
    expect(JSON.parse(fs.readFileSync(path.join(app('notes-fixture'), 'manifest.json'), 'utf8')).version).toBe(1)
    expect(keptVersions('notes-fixture')).toEqual(['1'])
    // What `extension list` and the extension's tool say from the next turn (REQ-056.4, .7).
    expect(row()).toMatchObject({ name: 'Loose notes', icon: 'lightbulb', whenToUse: 'Ideas only. Not for tasks.', version: 1 })
    expect(extensions.whenToUse(after)).toBe('Ideas only. Not for tasks.')
    expect(extensions.find('loose notes', null)?.id).toBe('notes-fixture')
    // It is kept across a restart.
    extensions.flush()
    expect(create().list(null)[0]).toMatchObject({ name: 'Loose notes', whenToUse: 'Ideas only. Not for tasks.' })
  })

  it('T-U-126: the extension\'s own wording is what the installed version declares, also after a replace', async () => {
    extensions.edit('notes-fixture', { whenToUse: 'Ideas only.' })
    expect(view()).toMatchObject({ whenToUse: 'Ideas only.', declared: { name: 'Notes Fixture', icon: 'note-pencil', whenToUse: NOTES_MANIFEST.whenToUse } })
    await replaceWith({ ...NOTES_MANIFEST, name: 'Notes Two', icon: 'notebook', whenToUse: 'Notes of the second version.' })
    expect(view()).toMatchObject({ version: 2, whenToUse: 'Ideas only.', declared: { name: 'Notes Two', icon: 'notebook', whenToUse: 'Notes of the second version.' } })
  })

  it('T-U-126: on a replace the edited ones are kept and the unedited ones follow the new version', async () => {
    extensions.edit('notes-fixture', { whenToUse: 'Ideas only.' })
    await replaceWith({ ...NOTES_MANIFEST, name: 'Notes Two', icon: 'notebook', whenToUse: 'Notes of the second version.' })
    expect(row()).toMatchObject({ version: 2, name: 'Notes Two', icon: 'notebook', whenToUse: 'Ideas only.' })
    // The other way round: an edited name and icon stay, the wording follows.
    extensions.edit('notes-fixture', { name: 'My notes', icon: 'lightbulb', whenToUse: 'Notes of the second version.' })
    expect(extensions.installed('notes-fixture')!.user).toEqual({ name: 'My notes', icon: 'lightbulb' })
    await replaceWith({ ...NOTES_MANIFEST, name: 'Notes Three', icon: 'note', whenToUse: 'Notes of the third version.' })
    expect(row()).toMatchObject({ version: 3, name: 'My notes', icon: 'lightbulb', whenToUse: 'Notes of the third version.' })
    // Kept through Remove and a reinstall too.
    await extensions.remove('notes-fixture')
    await replaceWith({ ...NOTES_MANIFEST, name: 'Notes Four' })
    expect(extensions.view(extensions.installed('notes-fixture')!)).toMatchObject({ version: 4, name: 'My notes', icon: 'lightbulb' })
  })

  it('T-U-126: a value that is the extension\'s own is not an edit, and a field left out stays as it is', async () => {
    extensions.edit('notes-fixture', { name: 'My notes', icon: 'lightbulb', whenToUse: 'Ideas only.' })
    hooks.changes.length = 0
    // Use the extension's own wording, then Save: the wording follows the extension again; the rest stays.
    expect(extensions.edit('notes-fixture', { whenToUse: NOTES_MANIFEST.whenToUse })).toMatchObject({ ok: true, extension: { name: 'My notes', whenToUse: NOTES_MANIFEST.whenToUse } })
    expect(extensions.installed('notes-fixture')!.user).toEqual({ name: 'My notes', icon: 'lightbulb' })
    expect(extensions.edit('notes-fixture', { name: 'Notes Fixture', icon: null, whenToUse: '   ' })).toMatchObject({ ok: true, extension: { name: 'Notes Fixture', icon: 'note-pencil' } })
    expect(extensions.installed('notes-fixture')!.user).toEqual({})
    expect(hooks.changes).toEqual([{ id: 'notes-fixture', kind: 'edited' }, { id: 'notes-fixture', kind: 'edited' }])
    // Saving what is already there changes nothing and tells nobody.
    hooks.changes.length = 0
    expect(extensions.edit('notes-fixture', { name: 'Notes Fixture' })).toMatchObject({ ok: true })
    expect(extensions.edit('notes-fixture', {})).toMatchObject({ ok: true })
    expect(hooks.changes).toEqual([])
  })

  it('T-U-126: a blank name, a bad value, or an extension that is not installed is refused and nothing is saved', async () => {
    const before = extensions.installed('notes-fixture')!
    for (const bad of [{ name: '' }, { name: '   ' }, { name: 7 }, { icon: 'Not An Icon' }, { icon: 7 }, { whenToUse: 7 }, { name: 'Fine', icon: '../x' }]) {
      expect(extensions.edit('notes-fixture', bad), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'bad-args' })
    }
    expect(extensions.installed('notes-fixture')).toEqual(before)
    expect(extensions.edit('never-installed', { name: 'X' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    await extensions.remove('notes-fixture')
    expect(extensions.edit('notes-fixture', { name: 'X' })).toMatchObject({ ok: false, code: 'no-such-extension' })
    expect(hooks.changes.filter(change => change.kind === 'edited')).toEqual([])
  })
})

describe('Remove', () => {
  it('T-U-124: after Remove its server is stopped and it is gone from lists, while the source, declaration, version and fingerprint are kept', async () => {
    await install(SERVER_MANIFEST)
    extensions.noteChatSettled('agent:builder')
    const before = extensions.installed('server-fixture')!
    const pendingReplace = pending(await extensions.add(writeExtensionFolder(app('server-fixture'), { ...SERVER_MANIFEST, name: 'Server Two' }), other))
    hooks.stopped.length = 0; hooks.invalidated.length = 0

    expect(await extensions.remove('server-fixture')).toBe(true)
    expect(hooks.stopped).toEqual(['server-fixture'])
    expect(hooks.invalidated).toEqual(['server-fixture'])
    expect(hooks.changes.at(-1)).toEqual({ id: 'server-fixture', kind: 'removed' })
    expect(extensions.installed('server-fixture')).toBeUndefined()
    expect(extensions.list(null)).toEqual([])
    expect(extensions.find('server-fixture', null)).toBeUndefined()
    expect(extensions.find('server-fixture', null, true)?.id).toBe('server-fixture')
    expect(extensions.entry('server-fixture')).toMatchObject({ version: before.version, fingerprint: before.fingerprint, declaration: before.declaration, removedAt: expect.any(String) })
    expect(extensions.views()).toEqual([expect.objectContaining({ id: 'server-fixture', removed: true })])
    expect(fs.existsSync(path.join(app('server-fixture'), 'manifest.json'))).toBe(true)
    // CoOperate's own copy of the code goes: nothing of a removed extension is served.
    expect(fs.existsSync(path.join(root, 'userData', 'extensions', 'code', 'server-fixture'))).toBe(false)
    // A request that was waiting goes with it.
    expect(extensions.approval(pendingReplace.requestId)).toMatchObject({ state: 'superseded' })
    expect(await extensions.remove('server-fixture')).toBe(false)
    expect(await extensions.remove('never-installed')).toBe(false)
  })

  it('T-U-124: installing the same id again asks, as for a new extension, and brings it back', async () => {
    await install(NOTES_MANIFEST)
    await extensions.remove('notes-fixture')
    const again = pending(await extensions.add(app('notes-fixture'), builder))
    expect(again).toMatchObject({ status: 'pending', installedVersion: null, newVersion: 1 })
    expect(extensions.approval(again.requestId)).toMatchObject({ kind: 'install' })
    await extensions.answerApproval(again.requestId, 'install')
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 1, removedAt: null, state: 'checking' })
    expect(served('notes-fixture', 'panel.js')).toBe(fs.readFileSync(path.join(app('notes-fixture'), 'panel.js'), 'utf8'))
  })
  it('T-U-23.3.15 the removed entry stays while a new request waits, and approving it makes it ready again', async () => {
    await install(NOTES_MANIFEST)
    await extensions.remove('notes-fixture')
    const again = pending(await extensions.add(app('notes-fixture'), builder))
    // The panels' removed state reads this entry until the request is answered.
    expect(extensions.entry('notes-fixture')).toMatchObject({ removedAt: expect.any(String) })
    expect(extensions.views()).toEqual([expect.objectContaining({ id: 'notes-fixture', removed: true })])
    expect(extensions.approval(again.requestId)).toMatchObject({ state: 'pending', installedVersion: null })
    expect(await extensions.answerApproval(again.requestId, 'install')).toEqual({ ok: true, state: 'approved' })
    extensions.noteChatSettled(builder.actorId!)
    expect(extensions.installed('notes-fixture')).toMatchObject({ removedAt: null, state: 'ready' })
    expect(extensions.views()).toEqual([expect.objectContaining({ id: 'notes-fixture', removed: false, state: 'ready' })])
  })
})

describe('extensions enabled before the installed list', () => {
  it('T-U-122: a legacy enabled extension is adopted once, listed as ready, and stays removed after Remove', async () => {
    const manifest = { id: 'acme.example', name: 'Acme', panels: [{ id: 'main', label: 'Acme' }], cateApi: ['storage', 'canvas'] }
    extensions.adoptLegacy([{ manifest, source: '/somewhere/acme' }])
    expect(extensions.installed('acme.example')).toMatchObject({ origin: 'legacy', state: 'ready', version: 1, source: '/somewhere/acme' })
    expect(extensions.manifestOf(extensions.installed('acme.example')!)).toMatchObject({ id: 'acme.example', cateApi: ['storage', 'canvas'] })
    expect(extensions.views()).toEqual([expect.objectContaining({ id: 'acme.example', origin: 'legacy', itemKinds: [], access: [] })])
    await extensions.remove('acme.example')
    extensions.adoptLegacy([{ manifest, source: '/somewhere/acme' }])
    expect(extensions.installed('acme.example')).toBeUndefined()
  })

  it('T-U-122: what is enabled in settings after that first adoption is never installed by it, also after a restart', async () => {
    extensions.adoptLegacy([])
    const later = { id: 'later.example', name: 'Later', panels: [{ id: 'main', label: 'Later' }], cateApi: ['terminal'] }
    extensions.adoptLegacy([{ manifest: later, source: '/somewhere/later' }])
    expect(extensions.entry('later.example')).toBeUndefined()
    expect(extensions.views()).toEqual([])
    extensions.flush()
    const reopened = create()
    reopened.adoptLegacy([{ manifest: later, source: '/somewhere/later' }])
    expect(reopened.entry('later.example')).toBeUndefined()
  })

  it('an agent-built extension always has its own panel state and the theme', async () => {
    await install(TRACKER_MANIFEST)
    expect(extensions.manifestOf(extensions.installed('tracker-fixture')!)).toMatchObject({ id: 'tracker-fixture', version: '1', cateApi: ['storage', 'theme'], panels: [{ id: 'tracker', label: 'Tracker Fixture' }] })
  })
})

describe('remote workspaces', () => {
  it('T-U-038: extension add from a remote workspace\'s chat is refused: extensions are built in local workspaces', async () => {
    const folder = writeExtensionFolder(app('notes-fixture'), NOTES_MANIFEST)
    expect(await extensions.add(folder, { ...builder, local: false })).toEqual({ ok: false, code: 'not-local', message: 'Extensions are built in local workspaces.' })
    expect(extensions.approvals()).toEqual([])
  })
})

describe('extension sources at install', () => {
  const source = {
    title: 'Contacts', meaning: 'Contacts on file', kind: 'spreadsheet', formats: ['csv'],
    contract: 'sources/contacts.contract.json', access: 'read',
  }
  const manifest = {
    id: 'contact-sheet', name: 'Contact sheet', panels: [{ id: 'contacts', label: 'Contact sheet' }],
    whenToUse: 'Open a contact sheet', sources: { contacts: source },
  }
  const files = {
    'sources/contacts.contract.json': JSON.stringify({ format: 'csv', identifier: 'id', fields: { id: { type: 'text', column: 'Id' } } }),
  }
  it.each(BUILTIN_COMMAND_NAMES)('T-U-113 refuses the built-in command name %s before install approval', async id => {
    const result = await extensions.add(writeExtensionFolder(app(id), { ...manifest, id }, files), builder)
    expect(result).toMatchObject({ code: 'invalid-extension', problems: expect.arrayContaining([expect.objectContaining({ path: 'id' })]) })
    expect(extensions.approvals()).toEqual([])
    expect(extensions.installed(id)).toBeFalsy()
  })
  it('T-U-096 installs a source-only extension and reports every invalid top-level and source key', async () => {
    await install(manifest, builder, files)
    expect(extensions.installed(manifest.id)?.declaration.sources).toEqual(manifest.sources)
    const invalid = { ...manifest, sourcs: {}, unexpected: 1, sources: { contacts: { ...source, path: '/contacts.csv' } } }
    const result = await extensions.add(writeExtensionFolder(app(manifest.id), invalid, files), builder)
    expect(result).toMatchObject({ code: 'invalid-extension', problems: expect.arrayContaining(
      ['sourcs', 'unexpected', 'sources.contacts.path'].map(p => expect.objectContaining({ path: p })),
    ) })
  })
})

it('T-U-098 accepts an ordinary action rename and input removal and reports both to the builder',async()=>{
  const id = 'changes'
  const read = {title:'Read notes',description:'Show notes.',access:'read',uses:[],inputs:{},returns:{type:'nothing',meaning:'Nothing returned'},examples:[]}
  const args = {note:{type:'text',meaning:'Note to find'}}
  const manifest = {...NOTES_MANIFEST,id,name:'Changes',whenToUse:'Read notes.',panels:[{id:'notes',label:'Notes'}],actions:{'read-note':read,search:{...read,inputs:args}}}
  const folder = app(id)
  const initial = await install(manifest,builder,{'actions.mjs':'export default {}'})
  expect(initial.status, JSON.stringify(initial)).toBe('pending')
  const revised = {...manifest,actions:{'show-note':read,search:read}}
  const reply = pending(await extensions.add(writeExtensionFolder(folder,revised,{'actions.mjs':'export default {}'}),builder))
  expect(reply.status).toBe('installed')
  expect(reply.schemaChanges).toEqual([englishT('extensions:installs.removedAction', { action: 'read-note' }),englishT('extensions:installs.removedInput', { action: 'search', input: 'note' })])
})
