// Extension transfer — portable packages and independent installed registries
// Test Plan: extension-import-export §1
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NOTES_MANIFEST, NOTES_V2_MANIFEST, SERVER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { makeTestTemp } from '../../test/testTempFolder'
import { FIXTURE_UPGRADE, writeExtensionFolder } from './__fixtures__/extensionFolder'
import { createAgentExtensions, type AgentExtensionsOptions } from './agentExtensions'
import { createExtensionTransfer, exportFilename } from './extensionTransfer'
import { decode } from './extensionArchive'

const unpack = async (...args: Parameters<typeof decode>) => decode(...args)
let root: string
let file: string
const id = NOTES_MANIFEST.id
function instance(name: string, options: Partial<AgentExtensionsOptions> = {}) {
  const dir = path.join(root, name)
  const registry = createAgentExtensions({ dir, ...options })
  return { registry, transfer: createExtensionTransfer(registry, dir) }
}
let target: ReturnType<typeof instance>
beforeEach(() => {
  root = makeTestTemp('transfer-')
  file = path.join(root, 'Área de trabalho.cooperate-extension')
  target = instance('B')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function archive(files: unknown[], version = 1) {
  return gzipSync(JSON.stringify({ format: 'cooperate-extension', version, files }))
}
function fixture(manifest: object = NOTES_MANIFEST, extra: Record<string, string> = {}) {
  const folder = writeExtensionFolder(fs.mkdtempSync(path.join(root, 'source-')), { version: 1, ...manifest }, extra)
  const files = fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(name => fs.statSync(path.join(folder, name)).isFile())
  fs.writeFileSync(file, archive(files.map(name => [name, fs.readFileSync(path.join(folder, name)).toString('base64')])))
}
async function review(owner = 1) {
  const result = await target.transfer.inspect(owner, file)
  if (result.kind !== 'review') throw new Error(JSON.stringify(result))
  return result
}
async function accept() {
  const result = await review()
  await target.transfer.finish(1, result.token, true)
  return result
}

// Requirement: REQ-007: Save As shall suggest one Unicode-safe filename.
test('T-U-18.90.03 names cannot redirect Save As', () => {
  expect(exportFilename('Résumé/a:b', id)).toBe('Résumé-a-b.cooperate-extension')
  expect(exportFilename('  ', id)).toBe('notes-fixture.cooperate-extension')
})
// Requirement: REQ-012: Only a supported compressed document shall open.
test('T-U-18.90.04 rejects truncated, malformed and future packages', async () => {
  await expect(unpack(gzipSync('bad'))).rejects.toThrow('invalid')
  await expect(unpack(archive([]).subarray(0, 10))).rejects.toThrow('invalid')
  await expect(unpack(archive([], 2))).rejects.toThrow('unsupported')
})
// Requirement: REQ-012: Package files shall have unambiguous portable paths.
test('T-U-18.90.05 rejects escaping, conflicting and non-file entries', async () => {
  const conflicts = [['/abs'], ['../outside'], ['a\\b'], ['a', 'a'], ['A', 'a'], ['é', 'e\u0301'], ['a', 'a/b'], ['a/b', 'A'], ['A/b', 'a/c']]
  const results = conflicts.map(names => unpack(archive(names.map(name => [name, 'YQ==']))).catch((error: Error) => error.message))
  await expect(Promise.all(results)).resolves.toStrictEqual(conflicts.map(() => 'invalid'))
  await expect(unpack(archive([['.env', '']]))).rejects.toThrow('portable')
  await expect(unpack(archive([['sample/.keep/private', '']]))).rejects.toThrow('portable')
  await expect(unpack(archive([['sample/.hidden/.keep', '']]))).rejects.toThrow('portable')
  await expect(unpack(archive([['sample/records/.keep.env', '']]))).rejects.toThrow('portable')
  await expect(unpack(archive([['a.node', '']]))).rejects.toThrow('portable')
  await expect(unpack(archive([['link', 'YQ==', 'symlink']]))).rejects.toThrow('invalid')
  await expect(unpack(archive([['a', '?']]))).rejects.toThrow('invalid')
  expect(fs.existsSync(path.join(root, 'outside'))).toBe(false)
})
// Requirement: REQ-012: Both compressed and actual expanded bytes, path size and file count shall be bounded.
test('T-U-18.90.06 accepts exact bounds and refuses one over each', async () => {
  const bytes = archive([['ab', 'YQ==']])
  const limits = { compressed: bytes.length, expanded: gunzipSync(bytes).length, count: 1, path: 2 }
  await expect(unpack(bytes, limits)).resolves.toHaveLength(1)
  const exceeded = Object.entries(limits).map(([key, n]) => unpack(bytes, { ...limits, [key]: n - 1 }).catch((error: Error) => error.message))
  await expect(Promise.all(exceeded)).resolves.toStrictEqual(['limit', 'limit', 'limit', 'limit'])
})
// Requirement: REQ-012: Static inspection shall reject invalid declarations and missing assets.
test('T-U-18.90.07 rejects invalid manifests, missing assets, native code and reserved ids', async () => {
  fs.writeFileSync(file, archive([['manifest.json', Buffer.from('{}').toString('base64')]]))
  await expect(review()).rejects.toThrow(/id/)
  fs.writeFileSync(file, archive([['manifest.json', Buffer.from(JSON.stringify(NOTES_MANIFEST)).toString('base64')]]))
  await expect(review()).rejects.toThrow(/index.html|sample/)
  fixture(NOTES_MANIFEST, { 'lib.node': 'native' })
  await expect(review()).rejects.toThrow(/portable/)
  fixture()
  target = instance('reserved', { reservedIds: [id] })
  await expect(review()).rejects.toThrow(/built-in/)
})
// Requirement: REQ-017: Replacement shall use identity and known history rather than names.
test('T-U-18.90.10 distinguishes unrelated ids, same-number revisions and known older copies', async () => {
  fixture({ ...NOTES_MANIFEST, version: 1 })
  const first = fs.readFileSync(file)
  await accept()
  fixture({ ...NOTES_MANIFEST, version: 1, name: 'Changed' })
  await expect(accept()).resolves.toMatchObject({ installedVersion: 1, version: 2 })
  fs.writeFileSync(file, first)
  await expect(review()).rejects.toThrow(/older version/)
  fixture({ ...NOTES_MANIFEST, id: 'another', name: 'Changed' })
  expect((await accept()).version).toBe(1)
})
// Requirement: REQ-008: Export shall use installed program files without local state.
test('T-I-18.90.01 exports the installed bytes, excluding local overrides and source changes', async () => {
  fixture(NOTES_MANIFEST, { 'assets/é.txt': 'installed' })
  await accept()
  const entry = target.registry.installed(id)!
  fs.writeFileSync(path.join(entry.source, 'assets/é.txt'), 'source-only')
  target.registry.edit(id, { name: 'Private label' })
  await target.transfer.exportTo(id, file)
  const doc = JSON.parse(gunzipSync(fs.readFileSync(file)).toString())
  expect(doc.files).toContainEqual(['assets/é.txt', Buffer.from('installed').toString('base64')])
  expect(JSON.stringify(doc)).not.toContain(root)
  expect(doc.files.map(([, s]: string[]) => Buffer.from(s, 'base64').toString()).join()).not.toMatch(/source-only|Private label/)
})
// Requirement: REQ-010: Failed saves shall preserve existing files.
test('T-I-18.90.02 refuses to overwrite installed files and leaves no staged output on failure', async () => {
  fixture()
  await accept()
  const manifest = path.join(target.registry.codeFolder(target.registry.installed(id)!), 'manifest.json')
  const before = fs.readFileSync(manifest)
  await expect(target.transfer.exportTo(id, manifest)).rejects.toThrow(/save/)
  expect(fs.readFileSync(manifest)).toStrictEqual(before)
  const names = fs.readdirSync(root)
  await expect(target.transfer.exportTo(id, path.join(root, 'B'))).rejects.toThrow(/EISDIR|ENOTEMPTY/)
  expect(fs.readdirSync(root)).toStrictEqual(names)
})
// Requirement: REQ-016: A second profile shall keep working independently after restart.
test('T-I-18.90.04 round trips through a fresh registry without the archive or source', async () => {
  fixture(NOTES_V2_MANIFEST)
  await accept()
  await target.transfer.exportTo(id, file)
  target = instance('C')
  await accept()
  fs.rmSync(file)
  fs.rmSync(path.join(root, 'B'), { recursive: true })
  target = instance('C')
  await target.transfer.exportTo(id, file)
  expect(gunzipSync(fs.readFileSync(file)).toString()).toContain('upgrade.js')
  expect(target.registry.installed(id)?.state).toBe('ready')
})
// Requirement: REQ-011: Packaged server dependencies shall transfer without an installer.
test('T-I-18.90.05 keeps portable server dependencies and detects a dependency-only update', async () => {
  const versions = []
  for (const version of [1, 2]) {
    fixture(SERVER_MANIFEST, { 'server.js': 'require("x")', 'node_modules/x/index.js': 'module.exports=1', 'node_modules/x/package.json': JSON.stringify({ version: String(version) }) })
    versions.push((await accept()).version)
  }
  expect(versions).toStrictEqual([1, 2])
  await target.transfer.exportTo(SERVER_MANIFEST.id, file)
  target = instance('C')
  await accept()
  const folder = target.registry.codeFolder(target.registry.installed(SERVER_MANIFEST.id)!)
  expect(fs.readFileSync(path.join(folder, 'node_modules/x/index.js'), 'utf8')).toBe('module.exports=1')
})
// Requirement: REQ-013: Inspecting or cancelling shall never evaluate supplied upgrade code.
test('T-I-18.90.06 defers executable validation until explicit approval', async () => {
  const upgradeExports = vi.fn<(source: string) => Promise<boolean>>(async () => true)
  target = instance('D', { upgradeExports })
  fixture(NOTES_V2_MANIFEST)
  await target.transfer.finish(1, (await review()).token, false)
  expect(upgradeExports).not.toHaveBeenCalled()
  expect(target.registry.all()).toHaveLength(0)
  await accept()
  expect(upgradeExports).toHaveBeenCalledExactlyOnceWith(FIXTURE_UPGRADE)
})
// Requirement: REQ-014: Approval shall cover only the reviewed bytes in the initiating window.
test('T-I-18.90.07 ignores file swaps, other windows and replayed tokens', async () => {
  fixture()
  const { token } = await review()
  fixture(SERVER_MANIFEST)
  await expect(target.transfer.finish(2, token, true)).rejects.toThrow(/expired/)
  await target.transfer.finish(1, token, true)
  expect(target.registry.installed(id)?.version).toBe(1)
  await expect(target.transfer.finish(1, token, true)).rejects.toThrow(/expired/)
})
// Requirement: REQ-014: Concurrent changes shall require fresh review.
test('T-I-18.90.08 a competing install invalidates the original confirmation', async () => {
  fixture()
  const { token } = await review()
  fixture({ ...NOTES_MANIFEST, name: 'Competing' })
  const other = await review(2)
  await target.transfer.finish(2, other.token, true)
  await expect(target.transfer.finish(1, token, true)).rejects.toThrow(/expired/)
  expect(target.registry.installed(id)?.declaration.name).toBe('Competing')
})
// Requirement: REQ-018: A replacement shall retain local labels and trigger normal upgrades.
test('T-I-18.90.09 retains customization and invokes upgrade and invalidation hooks', async () => {
  const upgradeItems = vi.fn<(id: string) => void>(), invalidate = vi.fn<(id: string) => void>()
  target = instance('D', { upgradeItems, invalidate })
  fixture()
  await accept()
  target.registry.edit(id, { name: 'Mine' })
  fixture(NOTES_V2_MANIFEST)
  await accept()
  expect(target.registry.views()[0]).toMatchObject({ name: 'Mine', version: 2 })
  expect(upgradeItems).toHaveBeenCalledTimes(2)
  expect(invalidate).toHaveBeenCalledTimes(2)
})
// Requirement: REQ-019: Failed validation shall preserve the installed version.
test('T-I-18.90.10 validation refusal permits retry without losing old code', async () => {
  const upgradeExports = vi.fn<(source: string) => Promise<boolean>>(async () => false)
  target = instance('D', { upgradeExports })
  fixture()
  await accept()
  fixture(NOTES_V2_MANIFEST)
  await expect(accept()).rejects.toThrow(/upgrade/)
  expect(target.registry.installed(id)?.version).toBe(1)
  upgradeExports.mockResolvedValue(true)
  expect((await accept()).version).toBe(2)
})
// Requirement: REQ-017: Repeated imports shall respect local version history.
test('T-I-18.90.11 unchanged and reinstalled copies keep their number', async () => {
  fixture()
  await accept()
  expect((await target.transfer.inspect(1, file)).kind).toBe('unchanged')
  await target.registry.remove(id)
  expect((await accept()).version).toBe(1)
  expect(target.registry.views()).toHaveLength(1)
})
// Requirement: REQ-019: Closing the window shall drop its pending approval.
test('T-I-18.90.12 discarded reviews cannot be used again or after restart', async () => {
  fixture()
  const { token } = await review()
  target.transfer.forget(1)
  await expect(target.transfer.finish(1, token, true)).rejects.toThrow(/expired/)
  await expect(instance('B').transfer.finish(1, token, true)).rejects.toThrow(/expired/)
})
// Requirement: REQ-019: Upgrade startup failure after commit shall retain the installed copy.
test('T-I-18.90.13 a failed upgrade hook leaves the new installation available for recovery', async () => {
  target = instance('D', { upgradeItems: async () => { throw new Error('offline') }, logger: { warn: vi.fn<Console["warn"]>(), error: vi.fn<Console["error"]>() } })
  fixture()
  await accept()
  expect(instance('D').registry.installed(id)?.state).toBe('ready')
})

// Requirement: REQ-008: The exported extension shall retain .keep files that preserve empty sample directories.
test('T-I-18.90.14 an empty records directory survives export and installation on another instance', async () => {
  const marker = 'sample/records/.keep'
  const sender = instance('A')
  const folder = writeExtensionFolder(path.join(root, 'sender'), NOTES_MANIFEST, { [marker]: '' })
  const request = await sender.registry.add(folder, { workspaceId: 'ws', local: true, actorId: null, chat: false })
  expect(request.requestId).toBeTypeOf('string')
  await sender.registry.answerApproval(String(request.requestId), 'install')
  await sender.transfer.exportTo(id, file)
  await accept()
  fs.rmSync(file)
  const installed = target.registry.codeFolder(target.registry.installed(id)!)
  expect(fs.readFileSync(path.join(installed, marker), 'utf8')).toBe('')
})

async function installed(folder: string) {
  const sender = instance('A')
  const added = await sender.registry.add(folder, { workspaceId: 'ws', local: true, actorId: null, chat: false })
  if (typeof added.requestId !== 'string') throw new Error(JSON.stringify(added))
  await sender.registry.answerApproval(added.requestId, 'install')
  return sender
}
const SERVER_FILES = { 'server.js': 'require("x")', 'node_modules/x/cli.js': 'cli', 'node_modules/x/package.json': '{"version":"1.0.0"}' }
function linkCommand(folder: string, modules = 'node_modules') {
  fs.mkdirSync(path.join(folder, modules, '.bin'), { recursive: true })
  fs.symlinkSync('../x/cli.js', path.join(folder, modules, '.bin/x'))
}

// Covers: T-I-18.90.01
// Requirement: REQ-008: Export shall keep the development dotfiles that are part of the installed code.
test('development dotfiles survive export, so the copy is the same code', async () => {
  const sender = await installed(writeExtensionFolder(path.join(root, 'sender'), NOTES_MANIFEST, { '.gitignore': 'dist', 'assets/.gitattributes': '* text' }))
  await sender.transfer.exportTo(id, file)
  await accept()
  expect(target.registry.installed(id)?.fingerprint).toBe(sender.registry.installed(id)?.fingerprint)
})
// Covers: T-I-18.90.01
// Requirement: REQ-008: When a file cannot be transferred, export shall name it and write no archive.
test.each(['.env', 'assets/.secret', 'lib/addon.node'])('names %s when it stops an export', async name => {
  const sender = await installed(writeExtensionFolder(path.join(root, 'sender'), NOTES_MANIFEST, { [name]: 'x' }))
  await expect(sender.transfer.exportTo(id, file)).rejects.toThrow(`“${name}”`)
  expect(fs.existsSync(file)).toBe(false)
})
// Covers: T-I-18.90.05
// Requirement: REQ-011: Export shall leave out the command links npm generates and keep the packages they lead to.
test('server dependencies with generated command links export without the links', async () => {
  const folder = writeExtensionFolder(path.join(root, 'sender'), SERVER_MANIFEST, { ...SERVER_FILES, 'node_modules/y/node_modules/x/cli.js': 'nested' })
  linkCommand(folder)
  linkCommand(folder, 'node_modules/y/node_modules')
  const sender = await installed(folder)
  await sender.transfer.exportTo(SERVER_MANIFEST.id, file)
  await accept()
  const modules = path.join(target.registry.codeFolder(target.registry.installed(SERVER_MANIFEST.id)!), 'node_modules')
  expect(fs.readFileSync(path.join(modules, 'x/cli.js'), 'utf8')).toBe('cli')
  expect(fs.existsSync(path.join(modules, '.bin'))).toBe(false)
})
// Covers: T-I-18.90.05
// Requirement: REQ-011: When the server may start through a generated command link, export shall refuse and name the link.
test.each(['npx x', 'npm start', 'node node_modules/.bin/x'])('refuses to drop the links a server started with "%s" may need', async command => {
  const folder = writeExtensionFolder(path.join(root, 'sender'), { ...SERVER_MANIFEST, server: { command } }, SERVER_FILES)
  linkCommand(folder)
  const sender = await installed(folder)
  await expect(sender.transfer.exportTo(SERVER_MANIFEST.id, file)).rejects.toThrow('“node_modules/.bin/x”')
})
// Covers: T-I-18.90.05
// Requirement: REQ-011: When a package is a link, export shall refuse and name it.
test('names a linked package that stops an export', async () => {
  const folder = writeExtensionFolder(path.join(root, 'sender'), SERVER_MANIFEST, SERVER_FILES)
  fs.symlinkSync('x', path.join(folder, 'node_modules/alias'))
  const sender = await installed(folder)
  await expect(sender.transfer.exportTo(SERVER_MANIFEST.id, file)).rejects.toThrow('“node_modules/alias”')
})

const imports = () => fs.readdirSync(path.join(root, 'B/imports'))
// Covers: T-I-18.90.09
// Requirement: REQ-018: A replacement shall remove the previous import's unchanged source folder.
test('successive imports keep one source folder', async () => {
  for (const name of ['One', 'Two', 'Three']) {
    fixture({ ...NOTES_MANIFEST, name })
    await accept()
  }
  expect(imports()).toStrictEqual([path.basename(target.registry.installed(id)!.source)])
})
// Covers: T-I-18.90.09
// Requirement: REQ-018: Importing again after a Remove shall leave one source folder.
test('an import after Remove replaces the source folder that was kept', async () => {
  fixture()
  await accept()
  await target.registry.remove(id)
  await accept()
  expect(imports()).toStrictEqual([path.basename(target.registry.installed(id)!.source)])
})
// Covers: T-I-18.90.09
// Requirement: REQ-018: A replacement shall keep a source folder that holds changes not yet installed.
test.each(['manifest.json', 'index.html', '.git/HEAD', 'node_modules/x/index.js'])('keeps an earlier import whose %s was changed since', async name => {
  fixture()
  await accept()
  const { source, installedAt } = target.registry.installed(id)!
  // Some file systems stamp changes a few milliseconds behind the clock.
  await vi.waitFor(() => { expect(Date.now()).toBeGreaterThan(Date.parse(installedAt) + 20) })
  fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true })
  fs.writeFileSync(path.join(source, name), 'unfinished work')
  fixture({ ...NOTES_MANIFEST, name: 'Two' })
  await accept()
  expect(fs.readFileSync(path.join(source, name), 'utf8')).toBe('unfinished work')
})
// Covers: T-I-18.90.09
// Requirement: REQ-018: A replacement shall never remove a source folder outside the app's own imports.
test('keeps the folder an extension was built in', async () => {
  const folder = writeExtensionFolder(path.join(root, 'built'), NOTES_MANIFEST)
  const added = await target.registry.add(folder, { workspaceId: 'ws', local: true, actorId: null, chat: false })
  await target.registry.answerApproval(String('requestId' in added ? added.requestId : ''), 'install')
  fixture({ ...NOTES_MANIFEST, name: 'Two' })
  await accept()
  expect(fs.existsSync(path.join(folder, 'manifest.json'))).toBe(true)
})
