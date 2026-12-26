// Workspace format — migration, recovery and Git rules
// Test Plan: workspace-portability §2
import { test, expect, afterEach, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { simpleGit } from 'simple-git'
import { makeTestTemp } from '../test/testTempFolder'
import { chatFiles } from '../test/chatFiles'
import { PROJECT_DIR, PROJECT_AGENT_DIR } from '../shared/brandFolders'
import { prepareWorkspaceFormat, portableIgnore } from './workspaceFormat'

let root: string
let dir: string
const read = (name: string) => fs.readFile(path.join(dir, name), 'utf8')
const write = (name: string, data: unknown) => fs.writeFile(path.join(dir, name), JSON.stringify(data))
const files = { ...chatFiles, mkdir: (p: string) => fs.mkdir(p, { recursive: true }), remove: (p: string) => fs.rm(p, { force: true }) }
beforeEach(async () => {
  root = makeTestTemp('portable-')
  dir = path.join(root, PROJECT_DIR)
  await fs.mkdir(dir)
  await write('workspace.json', { version: 1, name: 'Saved', color: '' })
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

// Requirement: REQ-010: The app shall migrate once while retaining the old data.
test('T-I-901 upgrades moved chats and skills and retains the original bytes', async () => {
  const transcript = PROJECT_AGENT_DIR + '/sessions/old/id.jsonl'
  const old = { chats: [{ sessionFile: 'C:\\old\\' + transcript.replaceAll('/', '\\'), title: 'C:\\old' }], extra: 42 }
  await write('chats.json', old)
  await write('skills.json', { skills: [{ path: 'C:/old/.claude/skills/test/SKILL.md' }] })
  await prepareWorkspaceFormat(files, root, 'one')
  await prepareWorkspaceFormat(files, root, 'two')
  expect(JSON.parse(await read('format.json'))).toMatchObject({ formatVersion: 2, createdWith: null, migrations: [{ from: 1, to: 2, appVersion: 'one' }] })
  expect(JSON.parse(await read('chats.json'))).toStrictEqual({ chats: [{ sessionFile: transcript, title: 'C:\\old' }], extra: 42 })
  expect(JSON.parse(await read('skills.json')).skills[0].path).toBe('.claude/skills/test/SKILL.md')
  await expect(read('recovery/v1/chats.json')).resolves.toBe(JSON.stringify(old))
})

// Requirement: REQ-009: The app shall refuse unsupported versions before writing.
test('T-I-902 refuses a future format', async () => {
  await write('format.json', { formatVersion: 99 })
  await expect(prepareWorkspaceFormat(files, root, 'one')).rejects.toThrow(/99/)
  await expect(fs.readdir(dir)).resolves.toStrictEqual(['format.json', 'workspace.json'])
})

// Requirement: REQ-010: The app shall restore the original bytes after a failed commit.
test('T-I-903 restores the original on a failed version commit', async () => {
  const original = { chats: [{ sessionFile: root + '/' + PROJECT_AGENT_DIR + '/sessions/a/b.jsonl' }] }
  await write('chats.json', original)
  const rename = async (from: string, to: string) => {
    if (path.basename(to) === 'format.json') throw new Error('full')
    await fs.rename(from, to)
  }
  await expect(prepareWorkspaceFormat({ ...files, rename }, root, 'one')).rejects.toThrow('full')
  await expect(read('chats.json')).resolves.toBe(JSON.stringify(original))
  await expect(read('format.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

// Requirement: REQ-012: The app shall expose durable files and exclude machine data from Git.
test('T-I-904 exposes chats and skills to the parent repository without credentials', async () => {
  const git = simpleGit(root)
  await git.init()
  const nested = 'child/' + PROJECT_DIR + '/'
  await fs.mkdir(path.join(root, nested), { recursive: true })
  await fs.writeFile(path.join(root, nested, '.gitignore'), portableIgnore)
  const ignored = ['session.json', 'agent/auth.json', 'recovery/v1/chats.json', 'workspace-search.sqlite'].map(name => nested + name)
  const visible = ['format.json', 'chats.json', 'agent/sessions/old/a.jsonl', 'agent/skills/x/SKILL.md', 'boards/a/card.md'].map(name => nested + name)
  await expect(git.checkIgnore([...ignored, ...visible])).resolves.toStrictEqual(ignored)
})

// Requirement: REQ-009: The app shall record the creation release and begin with empty history.
test('T-I-906 creates a portable workspace in an ordinary folder', async () => {
  const { makeWorkspaceFolder } = await import('./serve/serverFolders')
  const folder = path.join(root, 'nested')
  await fs.mkdir(folder)
  await makeWorkspaceFolder(folder)
  const base = path.join(folder, PROJECT_DIR)
  const info = JSON.parse(await fs.readFile(path.join(base, 'format.json'), 'utf8'))
  expect(info).toMatchObject({ formatVersion: 2, createdWith: expect.any(String), createdAt: expect.any(String), migrations: [] })
  await expect(fs.readFile(path.join(base, '.gitignore'), 'utf8')).resolves.toBe(portableIgnore)
})

// Requirement: REQ-013: The app shall ask once before replacing legacy rules and preserve custom rules.
test('T-I-908 preserves custom rules and asks once for an unchanged legacy file', async () => {
  const { CATE_GITIGNORE_CONTENT } = await import('./projectStateGitignore')
  const { offerIgnoreUpgrade } = await import('./workspaceFormat')
  const choose = vi.fn<() => Promise<boolean>>(async () => false)
  await fs.writeFile(path.join(dir, '.gitignore'), 'custom')
  await offerIgnoreUpgrade(files, root, choose)
  await expect(read('.gitignore')).resolves.toBe('custom')
  expect(choose).not.toHaveBeenCalled()
  await fs.writeFile(path.join(dir, '.gitignore'), CATE_GITIGNORE_CONTENT)
  await offerIgnoreUpgrade(files, root, choose)
  await offerIgnoreUpgrade(files, root, choose)
  expect(choose).toHaveBeenCalledExactlyOnceWith()
  await expect(read('.gitignore')).resolves.toBe(CATE_GITIGNORE_CONTENT)
})

// Requirement: REQ-009: The app shall refuse an inconsistent history.
test('T-I-912 blocks a damaged version history', async () => {
  await write('format.json', { formatVersion: 2, migrations: [{ from: 1, to: 3 }] })
  await expect(prepareWorkspaceFormat(files, root, 'one')).rejects.toThrow(/upgrade/)
})

// Requirement: REQ-010: The app shall preserve intervening edits during recovery.
test('T-I-913 keeps a concurrent edit when a transaction is interrupted', async () => {
  await fs.mkdir(path.join(dir, 'recovery/v1'), { recursive: true })
  await write('recovery/v1/chats.json', { chats: [] })
  const { createHash } = await import('node:crypto')
  const before = createHash('sha256').update(JSON.stringify({ chats: [] })).digest('hex')
  await write('recovery/v1/pending.json', [{ name: 'chats.json', before, after: 'different' }])
  const edit = { chats: [{ title: 'later' }] }
  await write('chats.json', edit)
  await expect(prepareWorkspaceFormat(files, root, 'one')).rejects.toThrow(/changed during/)
  expect(JSON.parse(await read('chats.json'))).toStrictEqual(edit)
})

// Requirement: REQ-011: The app shall upgrade internal source, board and map registry paths.
test('T-I-914 migrates the structured content registries', async () => {
  for (const folder of ['boards', 'maps', 'sources']) await fs.mkdir(path.join(dir, folder))
  await write('sources/registry.json', [{ id: 's', path: path.join(root, 'docs', 'x.csv'), bookmark: 'old' }])
  await write('boards/registry.json', { b: { path: 'docs\\board' } })
  await write('maps/registry.json', { m: { path: 'docs\\map' } })
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('sources/registry.json'))).toStrictEqual([{ id: 's', relativePath: 'docs/x.csv' }])
  expect(JSON.parse(await read('boards/registry.json')).b.path).toBe('docs/board')
  expect(JSON.parse(await read('maps/registry.json')).m.path).toBe('docs/map')
})

// Requirement: REQ-013: The app shall recheck owner rules and retain a backup before adoption.
test('T-I-915 leaves a concurrent customization untouched and backs up adopted rules', async () => {
  const { CATE_GITIGNORE_CONTENT } = await import('./projectStateGitignore')
  const { offerIgnoreUpgrade } = await import('./workspaceFormat')
  const rules = path.join(dir, '.gitignore')
  await fs.writeFile(rules, CATE_GITIGNORE_CONTENT)
  await offerIgnoreUpgrade(files, root, async () => { await fs.writeFile(rules, 'custom'); return true })
  await expect(read('.gitignore')).resolves.toBe('custom')
  await fs.writeFile(rules, CATE_GITIGNORE_CONTENT)
  await offerIgnoreUpgrade(files, root, async () => true)
  await expect(read('.gitignore')).resolves.toBe(portableIgnore)
  await expect(read('recovery/previous.gitignore')).resolves.toBe(CATE_GITIGNORE_CONTENT)
})

// Requirement: REQ-011: The app shall preserve external paths when the old root is ambiguous.
test('T-I-916 avoids guessing the old root of external skill bundles', async () => {
  const chats = ['/first', '/second'].map(base => ({ sessionFile: base + '/' + PROJECT_AGENT_DIR + '/sessions/old/a.jsonl' }))
  await write('chats.json', { chats })
  const skill = { path: '/other/' + PROJECT_AGENT_DIR + '/skills/test/SKILL.md' }
  await write('skills.json', { skills: [skill] })
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('skills.json')).skills).toStrictEqual([skill])
})

// Requirement: REQ-010: After a crash, the upgrader shall recover the original and commit once.
test('T-I-918 replays verified interrupted changes once', async () => {
  const { createHash } = await import('node:crypto')
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const before = { chats: [{ sessionFile: path.join(root, PROJECT_AGENT_DIR, 'sessions/old/a.jsonl') }] }
  const after = { chats: [{ sessionFile: PROJECT_AGENT_DIR + '/sessions/old/a.jsonl' }] }
  await fs.mkdir(path.join(dir, 'recovery/v1'), { recursive: true })
  await write('recovery/v1/chats.json', before)
  await write('recovery/v1/pending.json', [{ name: 'chats.json', before: hash(before), after: hash(after) }])
  await write('chats.json', after)
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('chats.json'))).toStrictEqual(after)
  expect(JSON.parse(await read('recovery/v1/chats.json'))).toStrictEqual(before)
  expect(JSON.parse(await read('format.json')).migrations).toHaveLength(1)
})

// Requirement: REQ-009: When a saved layout is damaged, the upgrader shall leave its format unset.
test('T-I-919 refuses to mark an invalid layout as upgraded', async () => {
  await write('workspace.json', { version: 1, panels: [] })
  await expect(prepareWorkspaceFormat(files, root, 'one')).rejects.toThrow(/upgrade/)
  await expect(read('format.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

// Requirement: REQ-011: When the destination contains a managed skill bundle, the registration shall follow it.
test('T-I-922 restores a skill-only workspace without relying on chat history', async () => {
  const managed = PROJECT_AGENT_DIR + '/skills/x/SKILL.md'
  await chatFiles.writeFile(path.join(root, managed), '# Skill')
  await write('skills.json', { skills: [{ path: '/old/' + managed }, { path: '/outside/skills/external/SKILL.md' }] })
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('skills.json')).skills).toStrictEqual([{ path: managed }, { path: '/outside/skills/external/SKILL.md' }])
})

// Requirement: REQ-010: When a format marker exists, the upgrade shall retain the original marker.
test('T-I-923 keeps the previous marker and preserves its creation release', async () => {
  const old = { formatVersion: 1, createdWith: 'first', migrations: [] }
  await write('format.json', old)
  await prepareWorkspaceFormat(files, root, 'second')
  expect(JSON.parse(await read('format.json')).createdWith).toBe('first')
  expect(JSON.parse(await read('recovery/v1/format.json'))).toStrictEqual(old)
})

// Requirement: REQ-003: When runtime authorities differ, the upgrade shall preserve foreign references.
test('T-I-925 keeps external runtime registrations with matching host prefixes', async () => {
  const { formatLocator } = await import('../shared/runtimeLocator')
  const foreign = formatLocator({ runtimeId: 'elsewhere', path: '/old/skills/a' })
  await write('chats.json', { chats: [{ sessionFile: '/old/' + PROJECT_AGENT_DIR + '/sessions/--old--/a.jsonl' }] })
  await write('skills.json', { skills: [{ path: foreign }] })
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('skills.json')).skills[0].path).toBe(foreign)
})

// Requirement: REQ-009: If layout metadata is missing, the creator shall retain existing workspace history.
test('T-I-929 does not initialize an incomplete legacy tree as a new folder', async () => {
  const { makeWorkspaceFolder } = await import('./serve/serverFolders')
  await fs.unlink(path.join(dir, 'workspace.json'))
  await write('chats.json', { chats: [] })
  await makeWorkspaceFolder(root)
  await expect(read('format.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

// Requirement: REQ-011: When transcript roots conflict, the upgrade shall preserve ambiguous references for repair.
test('T-I-930 does not merge two different sessions with identical suffixes', async () => {
  const chats = ['/first', '/second'].map(base => ({ sessionFile: base + '/' + PROJECT_AGENT_DIR + '/sessions/old/a.jsonl' }))
  await write('chats.json', { chats })
  await expect(prepareWorkspaceFormat(files, root, 'one')).resolves.toMatchObject({ unresolved: 2 })
  expect(JSON.parse(await read('chats.json')).chats).toStrictEqual(chats)
})

// Requirement: REQ-011: When a managed installation identifies a moved root, the app shall restore dependent fields without chats.
test('T-I-931 moves a skill-backed legacy layout with no chat history', async () => {
  const bundle = PROJECT_AGENT_DIR + '/skills/plan/SKILL.md'
  await chatFiles.writeFile(path.join(root, bundle), '# Plan')
  await write('skills.json', { skills: [{ path: '/previous/' + bundle }] })
  const search = { query: '/previous/q', results: { hits: [{ path: '/previous/a' }], stats: { failures: [{ path: '/previous/b' }] } } }
  await write('workspace.json', { version: 1, name: 'X', color: '', panels: { t: { type: 'terminal' }, f: { type: 'editor', filePath: '/previous/a', search } }, mediaTranscripts: { '/previous/song': '/previous/subs' }, opaque: '/previous/x' })
  await write('session.json', { panels: { t: { workingDirectory: '/previous/sub' } } })
  await fs.mkdir(path.join(dir, 'sources'))
  await write('sources/registry.json', [{ path: '/previous/input.csv', bookmark: 'old' }])
  await prepareWorkspaceFormat(files, root, 'two')
  expect.soft(JSON.parse(await read('workspace.json'))).toMatchObject({
    panels: { t: { workingDirectory: 'sub' }, f: { filePath: 'a', search: { query: '/previous/q', results: { hits: [{ path: 'a' }], stats: { failures: [{ path: 'b' }] } } } } },
    mediaTranscripts: { song: 'subs' }, opaque: '/previous/x',
  })
  expect(JSON.parse(await read('sources/registry.json'))).toStrictEqual([{ relativePath: 'input.csv' }])
})

// Requirement: REQ-011: When installations imply different roots, the app shall flag unresolved operational paths.
test('T-I-932 keeps ambiguous layout references for repair', async () => {
  const skills = []
  for (const name of ['a', 'b']) {
    const bundle = PROJECT_AGENT_DIR + '/skills/' + name + '/SKILL.md'
    await chatFiles.writeFile(path.join(root, bundle), '# Plan')
    skills.push({ path: '/' + name + '/' + bundle })
  }
  await write('skills.json', { skills })
  await write('workspace.json', { version: 1, name: 'X', color: '', panels: { f: { type: 'editor', filePath: '/a/notes' } } })
  await expect(prepareWorkspaceFormat(files, root, 'two')).resolves.toMatchObject({ unresolved: 1 })
  expect(JSON.parse(await read('workspace.json')).panels.f.filePath).toBe('/a/notes')
})

// Requirement: REQ-009: If current metadata is structurally invalid, the app shall stop before writing.
test('T-I-935 refuses a current marker with malformed creation records', async () => {
  const marker = { formatVersion: 2, createdWith: [], createdAt: 'invalid', migrations: [] }
  await write('format.json', marker)
  await expect(prepareWorkspaceFormat(files, root, 'two')).rejects.toThrow(/upgrade/)
  await expect(read('format.json')).resolves.toBe(JSON.stringify(marker))
})

// Requirement: REQ-010: Before replacing a file, the app shall verify the backup at its final destination.
test('T-I-936 stops if the final recovery copy was corrupted', async () => {
  const original = { skills: [{ path: path.join(root, 'my-skill') }] }
  await write('skills.json', original)
  const rename = async (from: string, to: string) => {
    await fs.rename(from, to)
    if (to === path.join(dir, 'recovery/v1/skills.json')) await fs.writeFile(to, 'broken')
  }
  await expect(prepareWorkspaceFormat({ ...files, rename }, root, 'two')).rejects.toThrow(/upgrade/)
  await expect(read('skills.json')).resolves.toBe(JSON.stringify(original))
  await expect(read('format.json')).rejects.toMatchObject({ code: 'ENOENT' })
})

// Requirement: REQ-012: Git shall admit persistent resources while excluding local stores in included trees.
test('T-I-937 separates nested private state from portable resources', async () => {
  const git = simpleGit(root)
  await git.init()
  await fs.writeFile(path.join(dir, '.gitignore'), portableIgnore)
  const names = (list: string[]) => list.map(name => PROJECT_DIR + '/' + name)
  const hidden = names(['extensions/a/node_modules/b/x', 'extensions/a/.cache/cache', 'agent/profile/auth.json', 'agent/profile/.env.local', 'sources/native-bookmarks.json', 'extensions/a/.DS_Store'])
  const durable = names(['extensions/a/storage.json', 'agent/memory/x.md', 'annotations/a.json', 'bookmarks/index.json', 'knowledge/index.md', 'automations/a.json', 'attachments/photo.jpg'])
  await expect(git.checkIgnore([...hidden, ...durable])).resolves.toStrictEqual(hidden)
})

// Requirement: REQ-012: Portable sources shall exclude native grants and local file identities.
test('T-I-943 removes local grants and device IDs but keeps the exact original for recovery', async () => {
  await fs.mkdir(path.join(dir, 'sources'))
  const original = [{ id: 'internal', path: path.join(root, 'data.csv'), bookmark: 'local', fileId: { device: 'old', inode: '123' } },
    { id: 'external', path: '/external/other.csv', bookmark: 'outside' }]
  await write('sources/registry.json', original)
  await prepareWorkspaceFormat(files, root, 'two')
  expect(JSON.parse(await read('sources/registry.json'))).toStrictEqual([{ id: 'internal', relativePath: 'data.csv' }, { id: 'external', path: '/external/other.csv' }])
  await expect(read('recovery/v1/sources/registry.json')).resolves.toBe(JSON.stringify(original))
})

// Requirement: REQ-010: After a refused write, competing opens shall commit only one migration.
test('T-I-944 serializes concurrent retries after storage refuses staging', async () => {
  const original = { skills: [{ path: path.join(root, 'my-skill') }] }
  await write('skills.json', original)
  const denied = { ...files, writeFile: async () => { throw new Error('EROFS') } }
  await expect(prepareWorkspaceFormat(denied, root, 'two')).rejects.toThrow('EROFS')
  await expect(read('skills.json')).resolves.toBe(JSON.stringify(original))
  const results = await Promise.all(['a', 'b'].map(version => prepareWorkspaceFormat(files, root, version)))
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(JSON.parse(await read('format.json')).migrations).toHaveLength(1)
})

// Requirement: REQ-011: A symlink to an external bundle shall not identify the original workspace root.
test('T-I-945 ignores untrusted skill evidence outside the workspace', async () => {
  const outside = makeTestTemp('external-skill-')
  try {
    const bundle = PROJECT_AGENT_DIR + '/skills/x/SKILL.md'
    await fs.mkdir(path.join(root, PROJECT_AGENT_DIR, 'skills'), { recursive: true })
    await fs.writeFile(path.join(outside, 'SKILL.md'), '# outside')
    await fs.symlink(outside, path.dirname(path.join(root, bundle)), 'junction')
    await write('skills.json', { skills: [{ path: '/other/' + bundle }] })
    await write('workspace.json', { version: 1, name: 'X', color: '', panels: { f: { type: 'editor', filePath: '/other/a' } } })
    await prepareWorkspaceFormat({ ...files, canonical: (file: string) => fs.realpath(file) }, root, 'two')
    expect(JSON.parse(await read('workspace.json')).panels.f.filePath).toBe('/other/a')
  } finally { await fs.rm(outside, { recursive: true, force: true }) }
})

// Requirement: REQ-004: A legacy detached editor and appearance shall follow the same folder.
test('T-I-946 converts detached panels and wallpaper during migration', async () => {
  await write('session.json', { panels: {}, dockWindows: [{ panels: { e: { filePath: path.join(root, 'file'), cwd: path.join(root, 'folder') } } }] })
  await write('workspace-config.json', { appearance: { backgroundImage: path.join(root, 'wall.jpg') } })
  await prepareWorkspaceFormat(files, root, 'two')
  expect.soft(JSON.parse(await read('session.json')).dockWindows[0].panels.e).toMatchObject({ filePath: 'file', cwd: 'folder' })
  expect(JSON.parse(await read('workspace-config.json')).appearance.backgroundImage).toBe('wall.jpg')
})

// Requirement: REQ-010: If the journal does not survive staging, the original files shall remain untouched.
test('T-I-951 verifies the committed pending journal before replacing originals', async () => {
  const original = { skills: [{ path: path.join(root, 'my-skill') }] }
  await write('skills.json', original)
  const rename = async (from: string, to: string) => {
    await fs.rename(from, to)
    if (to.endsWith('pending.json')) await fs.writeFile(to, '{}')
  }
  await expect(prepareWorkspaceFormat({ ...files, rename }, root, 'two')).rejects.toThrow(/upgrade/)
  await expect(read('skills.json')).resolves.toBe(JSON.stringify(original))
  await expect(read('recovery/v1/skills.json')).resolves.toBe(JSON.stringify(original))
})

// Requirement: REQ-011: When a working directory has no evidence tying it to an old root, upgrade shall report the ambiguity.
test('T-I-952 flags a legacy working directory without root evidence', async () => {
  const session = { panels: { t: { workingDirectory: '/unknown/docs' } } }
  await fs.mkdir(path.join(root, 'docs'))
  await write('session.json', session)
  await expect(prepareWorkspaceFormat(files, root, 'two')).resolves.toMatchObject({ unresolved: 1 })
  expect(JSON.parse(await read('session.json'))).toStrictEqual(session)
})

// Requirement: REQ-009: If a marker is malformed, the owner shall explain the problem and prevent writes.
test('T-I-954 reports a damaged format marker before writing', async () => {
  await fs.writeFile(path.join(dir, 'format.json'), '{')
  await expect(prepareWorkspaceFormat(files, root, 'two')).rejects.toThrow(/upgrade/)
  await expect(read('format.json')).resolves.toBe('{')
})

// Requirement: REQ-007: When one saved file is damaged, the app shall still upgrade and open the rest of the workspace,
// leaving the damaged file as it was for the feature that owns it to recover.
test.each(['chats.json', 'skills.json', 'session.json', 'workspace-config.json', 'sources/registry.json', 'boards/registry.json',
  'maps/registry.json', 'artifacts/registry.json'])('upgrades the rest of the workspace when %s is damaged', async damaged => {
  const healthy = damaged === 'skills.json' ? 'chats.json' : 'skills.json'
  const inside = PROJECT_AGENT_DIR + '/sessions/a/b.jsonl'
  await write(healthy, healthy === 'chats.json' ? { chats: [{ sessionFile: root + '/' + inside }] } : { skills: [{ path: root + '/.claude/skills/x/SKILL.md' }] })
  await fs.mkdir(path.dirname(path.join(dir, damaged)), { recursive: true })
  await fs.writeFile(path.join(dir, damaged), '{"cut off')
  await expect(prepareWorkspaceFormat(files, root, 'one')).resolves.toMatchObject({ version: 2 })
  await expect(read(damaged)).resolves.toBe('{"cut off')
  await expect(read(healthy)).resolves.not.toContain(root)
})

// Requirement: REQ-007: Rows of an unexpected shape shall not keep the workspace from opening or be dropped.
test('upgrades around rows it does not recognize and keeps them', async () => {
  await write('chats.json', { chats: [null, 'odd', { sessionFile: root + '/' + PROJECT_AGENT_DIR + '/sessions/a/b.jsonl' }] })
  await write('skills.json', { skills: {} })
  await prepareWorkspaceFormat(files, root, 'one')
  expect(JSON.parse(await read('chats.json')).chats).toStrictEqual([null, 'odd', { sessionFile: PROJECT_AGENT_DIR + '/sessions/a/b.jsonl' }])
  expect(JSON.parse(await read('skills.json'))).toStrictEqual({ skills: {} })
})
