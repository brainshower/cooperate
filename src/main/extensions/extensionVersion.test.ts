import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { NOTES_MANIFEST, SERVER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { createAgentExtensions, type AgentExtensions } from './agentExtensions'
import { decideVersion, dependenciesFingerprint, fingerprintFolder } from './extensionVersion'
import { writeExtensionFolder } from './__fixtures__/extensionFolder'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let extensions: AgentExtensions
const chat = { workspaceId: 'ws1', local: true, actorId: 'agent:builder', chat: true }
const manifestVersion = (folder: string) => JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).version

beforeEach(() => {
  root = makeTestTemp('ext-version-')
  extensions = createAgentExtensions({ dir: path.join(root, 'userData', 'extensions'), home: root })
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** `extension add`, answering Install when asked. */
async function addAndApprove(folder: string) {
  const result = await extensions.add(folder, chat)
  if ('status' in result && result.status === 'pending') await extensions.answerApproval(String(result.requestId), 'install')
  return result
}

describe('extension versions', () => {
  it('T-U-027 a first install is version 1 and writes it to the source manifest; changed code is +1; the same code is unchanged', async () => {
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    await expect(addAndApprove(folder)).resolves.toMatchObject({ status: 'pending', installedVersion: null, newVersion: 1 })
    expect(extensions.installed('notes-fixture')!.version).toBe(1)
    expect(manifestVersion(folder)).toBe(1)

    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(extensions.installed('notes-fixture')!.version).toBe(1)

    fs.writeFileSync(path.join(folder, 'panel.js'), 'console.log("changed")\n')
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2 })
    expect(extensions.installed('notes-fixture')!.version).toBe(2)
    expect(manifestVersion(folder)).toBe(2)
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'unchanged', newVersion: 2 })
  })

  it('T-U-028 the fingerprint ignores node_modules, dot-folders and the manifest version; any other file change changes it', async () => {
    const folder = writeExtensionFolder(path.join(root, 'ext'), NOTES_MANIFEST)
    const first = await fingerprintFolder(folder)
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, version: 7 }, { 'node_modules/dep/index.js': 'x', '.git/HEAD': 'ref', '.cache/a/b.txt': 'c', '.DS_Store': 'd' })
    await expect(fingerprintFolder(folder)).resolves.toBe(first)

    fs.writeFileSync(path.join(folder, 'panel.js'), 'changed')
    const changed = await fingerprintFolder(folder)
    expect(changed).not.toBe(first)
    fs.writeFileSync(path.join(folder, 'extra.css'), '')
    await expect(fingerprintFolder(folder)).resolves.not.toBe(changed)
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, name: 'Renamed' }, { 'panel.js': 'changed' })
    fs.rmSync(path.join(folder, 'extra.css'))
    await expect(fingerprintFolder(folder)).resolves.not.toBe(changed)
  })

  it('T-U-028 the fingerprint doesn\'t depend on the order of the manifest\'s keys or its layout, so writing the version in changes nothing', async () => {
    const { id, name, panels, ...rest } = NOTES_MANIFEST as { id: string; name: string; panels: unknown; [key: string]: unknown }
    const nameFirst = { name, panels, ...rest, id }
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), nameFirst)
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')))[0]).toBe('name')
    const before = await fingerprintFolder(folder)
    await expect(addAndApprove(folder)).resolves.toMatchObject({ status: 'pending', newVersion: 1 })
    // Writing the version moved keys in the file; the code is the same code.
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'))).slice(0, 3)).toStrictEqual(['id', 'name', 'version'])
    await expect(fingerprintFolder(folder)).resolves.toBe(before)
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'unchanged', installedVersion: 1, newVersion: 1 })
    // From another chat too: no Replace card for code that didn't change.
    await expect(extensions.add(folder, { ...chat, actorId: 'agent:other' })).resolves.toMatchObject({ status: 'unchanged', newVersion: 1 })
    expect(extensions.installed('notes-fixture')!.version).toBe(1)
    expect(extensions.approvals().filter(approval => approval.state === 'pending')).toStrictEqual([])
    // The same manifest laid out differently (one line, nested keys reversed) is the same code as well.
    const reversed = (value: unknown): unknown => Array.isArray(value) ? value.map(reversed)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reversed(inner)])) : value
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(reversed(JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')))))
    await expect(fingerprintFolder(folder)).resolves.toBe(before)
  })

  it('T-U-028 a change to any value in the manifest, or to the order of a list in it, is still a change', async () => {
    const folder = writeExtensionFolder(path.join(root, 'ext'), NOTES_MANIFEST)
    const first = await fingerprintFolder(folder)
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, cateApi: [...NOTES_MANIFEST.cateApi].reverse() })
    await expect(fingerprintFolder(folder)).resolves.not.toBe(first)
    writeExtensionFolder(folder, { ...NOTES_MANIFEST, whenToUse: 'Something else.' })
    await expect(fingerprintFolder(folder)).resolves.not.toBe(first)
    // A manifest that isn't JSON is hashed as it is, and doesn't throw.
    fs.writeFileSync(path.join(folder, 'manifest.json'), '{ not json')
    await expect(fingerprintFolder(folder)).resolves.not.toBe(first)
  })

  it('T-U-028 what tells one set of dependencies from another is each top package\'s name and version, never the fingerprint', async () => {
    const folder = writeExtensionFolder(path.join(root, 'apps', 'notes-fixture'), NOTES_MANIFEST, {
      'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0"}\n', 'node_modules/dep/index.js': 'one\n',
      'node_modules/@scope/tool/package.json': '{"name":"@scope/tool","version":"2.0.0"}\n',
      'node_modules/bare/index.js': 'no package.json\n', 'node_modules/broken/package.json': 'not json', 'node_modules/.bin/dep': 'x\n', 'node_modules/.package-lock.json': '{}\n',
    })
    const modules = path.join(folder, 'node_modules')
    const code = await fingerprintFolder(folder)
    const first = await dependenciesFingerprint(modules)
    expect(first).toBe(['@scope/tool@2.0.0', 'bare@?', 'broken@?', 'dep@1.0.0'].join('\n'))
    // A file inside a package, and the package manager's own hidden files, are not a different set.
    fs.writeFileSync(path.join(modules, 'dep/index.js'), 'two\n')
    fs.writeFileSync(path.join(modules, '.package-lock.json'), '{"lockfileVersion":3}\n')
    await expect(dependenciesFingerprint(modules)).resolves.toBe(first)
    // A version, a new package and a removed one each are.
    fs.writeFileSync(path.join(modules, 'dep/package.json'), '{"name":"dep","version":"1.0.1"}\n')
    await expect(dependenciesFingerprint(modules)).resolves.not.toBe(first)
    fs.writeFileSync(path.join(modules, 'dep/package.json'), '{"name":"dep","version":"1.0.0"}\n')
    fs.mkdirSync(path.join(modules, 'added'))
    await expect(dependenciesFingerprint(modules)).resolves.not.toBe(first)
    fs.rmSync(path.join(modules, 'added'), { recursive: true })
    fs.rmSync(path.join(modules, '@scope'), { recursive: true })
    await expect(dependenciesFingerprint(modules)).resolves.not.toBe(first)
    // A link that leads nowhere is no package, at the top or under a scope: the copy leaves it out, so it is not named here either.
    if (process.platform !== 'win32') {
      const before = await dependenciesFingerprint(modules)
      fs.mkdirSync(path.join(modules, '@scope'))
      fs.symlinkSync(path.join(root, 'gone'), path.join(modules, 'gone'))
      fs.symlinkSync('./missing', path.join(modules, 'inner'))
      fs.symlinkSync('../../../gone-scoped', path.join(modules, '@scope/gone'))
      await expect(dependenciesFingerprint(modules)).resolves.toBe(before)
      // One that leads somewhere is named, by what it leads to.
      fs.mkdirSync(path.join(root, 'gone'))
      fs.writeFileSync(path.join(root, 'gone/package.json'), '{"version":"3.0.0"}')
      await expect(dependenciesFingerprint(modules)).resolves.toBe(`${before}\ngone@3.0.0`)
    }
    // No folder, or a file in its place, is no dependencies.
    await expect(dependenciesFingerprint(path.join(folder, 'nowhere'))).resolves.toBe('')
    await expect(dependenciesFingerprint(path.join(folder, 'manifest.json'))).resolves.toBe('')
    // And none of it touched the fingerprint (REQ-010.2).
    await expect(fingerprintFolder(folder)).resolves.toBe(code)
  })

  it('T-U-029 after Remove nothing is installed, so an older numbered copy from another folder is not refused as older: it gets the next number', async () => {
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    await addAndApprove(folder)
    const copy = path.join(root, 'old-copy')
    fs.cpSync(folder, copy, { recursive: true })
    fs.writeFileSync(path.join(folder, 'panel.js'), 'two')
    await extensions.add(folder, chat)
    // While version 2 is installed, the copy is an older version.
    await expect(extensions.add(copy, chat)).resolves.toMatchObject({ ok: false, code: 'older-version', installedVersion: 2, version: 1 })

    await extensions.remove('notes-fixture')
    // Different code from the last numbered version: last numbered + 1 (REQ-010.5), never the old number (INV-07).
    await expect(addAndApprove(copy)).resolves.toMatchObject({ status: 'pending', installedVersion: null, newVersion: 3 })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 3, source: copy })
    expect(manifestVersion(copy)).toBe(3)
  })

  it('T-U-029 removed then reinstalled, the same code keeps its number and different code gets the next', async () => {
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    await addAndApprove(folder)
    fs.writeFileSync(path.join(folder, 'panel.js'), 'two')
    await extensions.add(folder, chat)
    expect(extensions.installed('notes-fixture')!.version).toBe(2)

    await extensions.remove('notes-fixture')
    expect(extensions.installed('notes-fixture')).toBeUndefined()
    expect(extensions.entry('notes-fixture')).toMatchObject({ version: 2, removedAt: expect.any(String) })
    await expect(addAndApprove(folder)).resolves.toMatchObject({ status: 'pending', newVersion: 2 })
    expect(extensions.installed('notes-fixture')!.version).toBe(2)

    await extensions.remove('notes-fixture')
    fs.writeFileSync(path.join(folder, 'panel.js'), 'three')
    await expect(addAndApprove(folder)).resolves.toMatchObject({ status: 'pending', newVersion: 3 })
    expect(extensions.installed('notes-fixture')!.version).toBe(3)
  })

  it('T-U-029 code equal to an older, superseded version gets the next number; a lower number is never installed', async () => {
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    await addAndApprove(folder)
    const original = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8')
    const copy = path.join(root, 'old-copy')
    fs.cpSync(folder, copy, { recursive: true })
    fs.writeFileSync(path.join(folder, 'panel.js'), 'two')
    await extensions.add(folder, chat)

    // Going back in the source folder is a new version, never the old number.
    fs.writeFileSync(path.join(folder, 'panel.js'), original)
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'installed', newVersion: 3 })
    expect(extensions.installed('notes-fixture')!.version).toBe(3)

    // Another folder holding what was numbered 1 is an older copy.
    fs.writeFileSync(path.join(folder, 'panel.js'), 'four')
    await extensions.add(folder, chat)
    await expect(extensions.add(copy, chat)).resolves.toMatchObject({ ok: false, code: 'older-version', installedVersion: 4, version: 1 })
    expect(extensions.installed('notes-fixture')).toMatchObject({ version: 4, source: folder })
    expect(decideVersion(extensions.entry('notes-fixture'), 'never-seen', { source: copy, manifestVersion: 1 })).toStrictEqual({ kind: 'install', version: 5 })
  })

  it('T-U-029 an older copy of a version that changed only the dependencies is refused under its own number, though an earlier version has the same code', async () => {
    const dep = (version: string) => ({ 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': `{"name":"dep","version":"${version}"}\n` })
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/server-fixture'), SERVER_MANIFEST, { 'server.js': 'require("dep")\n' })
    await addAndApprove(folder)
    const first = path.join(root, 'copy-of-1')
    fs.cpSync(folder, first, { recursive: true })
    // Version 2 is version 1's code with dependencies.
    writeExtensionFolder(folder, { ...SERVER_MANIFEST, version: 1 }, dep('1.0.0'))
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'installed', newVersion: 2 })
    const second = path.join(root, 'copy-of-2')
    fs.cpSync(folder, second, { recursive: true })
    expect(manifestVersion(second)).toBe(2)
    const { fingerprint } = extensions.installed('server-fixture')!
    expect(extensions.entry('server-fixture')!.history).toMatchObject([{ version: 1, fingerprint }, { version: 2, fingerprint }])
    fs.writeFileSync(path.join(folder, 'server.js'), 'require("dep") // three\n')
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'installed', newVersion: 3 })

    await expect(extensions.add(second, chat)).resolves.toMatchObject({ ok: false, code: 'older-version', installedVersion: 3, version: 2 })
    await expect(extensions.add(first, chat)).resolves.toMatchObject({ ok: false, code: 'older-version', installedVersion: 3, version: 1 })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 3, source: folder })
    // That code under a number CoOperate never gave it is not a copy of a version: it is the next one, as before.
    const entry = extensions.entry('server-fixture')
    expect(decideVersion(entry, fingerprint, { source: second, manifestVersion: 3 })).toStrictEqual({ kind: 'install', version: 4 })
    expect(decideVersion(entry, fingerprint, { source: second, manifestVersion: undefined })).toStrictEqual({ kind: 'install', version: 4 })
    // And in the installed source folder itself, going back is a new version.
    expect(decideVersion(entry, fingerprint, { source: folder, manifestVersion: 2 })).toStrictEqual({ kind: 'install', version: 4 })
  })

  it('T-U-029 a copy of the installed code with the dependencies of a lower version is an older copy; the same copy after Remove is not', async () => {
    const dep = (version: string) => ({ 'server.js': 'require("dep")\n', 'node_modules/dep/package.json': `{"name":"dep","version":"${version}"}\n` })
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/server-fixture'), SERVER_MANIFEST, dep('1.0.0'))
    await addAndApprove(folder)
    const first = path.join(root, 'copy-of-1')
    fs.cpSync(folder, first, { recursive: true })
    fs.writeFileSync(path.join(folder, 'node_modules/dep/package.json'), '{"name":"dep","version":"1.1.0"}\n')
    await expect(extensions.add(folder, chat)).resolves.toMatchObject({ status: 'installed', newVersion: 2 })

    // The installed code, but version 1's dependencies under version 1's number: never installed over version 2.
    await expect(extensions.add(first, chat)).resolves.toMatchObject({ ok: false, code: 'older-version', installedVersion: 2, version: 1 })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 2, source: folder })
    expect(fs.readFileSync(path.join(extensions.codeFolder(extensions.installed('server-fixture')!), 'node_modules/dep/package.json'), 'utf8')).toContain('1.1.0')
    // A copy of version 2 itself, elsewhere, is what is installed: unchanged.
    const same = path.join(root, 'copy-of-2')
    fs.cpSync(folder, same, { recursive: true })
    await expect(extensions.add(same, chat)).resolves.toMatchObject({ status: 'unchanged', newVersion: 2 })

    // After Remove nothing is installed, so there is nothing to be older than: the code keeps its number.
    await extensions.remove('server-fixture')
    await expect(addAndApprove(first)).resolves.toMatchObject({ status: 'pending', installedVersion: null, newVersion: 2 })
    expect(extensions.installed('server-fixture')).toMatchObject({ version: 2, source: first })
  })

  it('T-U-029 a file that cannot be read is a problem, and nothing is numbered', async () => {
    const folder = writeExtensionFolder(path.join(root, 'ext'), NOTES_MANIFEST)
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(folder, 'dangling.js'))
    fs.mkdirSync(path.join(folder, 'locked'))
    fs.writeFileSync(path.join(folder, 'locked', 'a.js'), '')
    fs.chmodSync(path.join(folder, 'locked'), 0o000)
    try {
      await expect(extensions.add(folder, chat)).resolves.toMatchObject({ ok: false, code: 'invalid-extension', problems: [{ file: 'locked', message: 'can\'t be read' }] })
      expect(extensions.entry('notes-fixture')).toBeUndefined()
    } finally { fs.chmodSync(path.join(folder, 'locked'), 0o755) }
  })

  it('T-U-030 what the user edits in Settings (name, icon, when to use it) leaves the version alone', async () => {
    const folder = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    await addAndApprove(folder)
    const file = path.join(root, 'userData/extensions/installed.json')
    extensions.flush()
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    saved['notes-fixture'].user = { name: 'My notes', icon: 'star', whenToUse: 'Mine.' }
    fs.writeFileSync(file, JSON.stringify(saved))
    const reopened = createAgentExtensions({ dir: path.join(root, 'userData', 'extensions'), home: root })
    expect(reopened.view(reopened.installed('notes-fixture')!)).toMatchObject({ name: 'My notes', icon: 'star', whenToUse: 'Mine.', version: 1 })
    await expect(reopened.add(folder, chat)).resolves.toMatchObject({ status: 'unchanged', newVersion: 1, extension: { name: 'My notes', icon: 'star' } })
  })
})
