// Workspace copies — destination bindings and startup
// Test Plan: workspace-portability §2
import { test, expect, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../test/testTempFolder'
import { chatFiles } from '../test/chatFiles'
import { PROJECT_DIR, PROJECT_AGENT_DIR } from '../shared/brandFolders'
import { loadChats, saveChats } from './projectChatsStore'
import { readManifest } from '../skills/main/skillsInstaller'
import { buildWorkspaceFile, projectFilesToSnapshot } from '../renderer/lib/workspace/sessionSerialize'
import type { Runtime } from './runtime/types'

vi.mock(import('electron'), () => ({ app: { getPath: () => '/tmp' }, ipcMain: { handle: vi.fn<() => void>() } }) as never)
vi.mock(import('./workspaceManager'), () => ({ workspaceUsingRoot: () => ({ id: 'test' }) }) as never)
vi.mock(import('./runtime/runtimeManager'), () => ({ runtimes: { resolve: () => ({ file: {
  ...chatFiles,
  async readDir(dir: string) {
    const files = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    return files.map(file => ({ name: file.name, isDirectory: file.isDirectory() }))
  },
} }) } }) as never)

// Requirement: REQ-002: The app shall bind chats, skills and terminals to the destination folder.
test('T-I-905 opens saved resources in the copy while the original is still present', async () => {
  const old = makeTestTemp('original-')
  const copy = makeTestTemp('destination-')
  try {
    const session = PROJECT_AGENT_DIR + '/sessions/old/test.jsonl'
    await saveChats(old, [{ id: 'a', title: 'chat', createdAt: 1, updatedAt: 1, sessionFile: path.join(old, session) }])
    await chatFiles.writeFile(path.join(old, PROJECT_DIR, 'skills.json'), JSON.stringify({ skills: [{ targetId: 'claude-code', path: '.claude/skills/x/SKILL.md' }] }))
    await fs.cp(old, copy, { recursive: true })
    const layout = buildWorkspaceFile({ workspaceName: 'test', rootPath: old, panels: { t: { id: 't', type: 'terminal', isDirty: false, owner: null, creatorActorId: 'a', title: 'shell' } }, terminalCwds: { t: path.join(old, 'docs') } }, old)
    expect.soft((await loadChats(copy))[0].sessionFile).toBe(path.join(copy, session))
    expect.soft((await readManifest({ file: chatFiles } as unknown as Runtime, 'local', copy))[0].path).toBe(path.join(copy, '.claude/skills/x/SKILL.md'))
    expect(projectFilesToSnapshot(layout, null, copy).panels?.t.cwd).toBe(path.join(copy, 'docs'))
  } finally {
    await fs.rm(old, { recursive: true, force: true })
    await fs.rm(copy, { recursive: true, force: true })
  }
})

// Requirement: REQ-005: The app shall discover previous session folders and exclude event logs.
test('T-I-907 finds a moved transcript without treating its event log as a chat', async () => {
  const root = makeTestTemp('sessions-')
  try {
    const { listSessions } = await import('../agent/main/sessionFiles')
    const dir = path.join(root, PROJECT_AGENT_DIR, 'sessions', '--old--')
    const header = JSON.stringify({ type: 'session', id: 'existing', cwd: '/old', timestamp: '2026-01-01T00:00:00Z' })
    await chatFiles.writeFile(path.join(dir, 'a.jsonl'), header)
    await chatFiles.writeFile(path.join(dir, 'a.jsonl.events.jsonl'), header)
    expect((await listSessions(root, { scopeId: 'test' })).map(s => s.id)).toStrictEqual(['existing'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-007: The app shall retain internal source identities in a copy.
test('T-I-910 binds the source to the copy instead of the original file', async () => {
  const { SourceRegistry } = await import('./sources/registry')
  const old = await fs.realpath(makeTestTemp('source-'))
  const copy = await fs.realpath(makeTestTemp('copy-'))
  try {
    await fs.writeFile(path.join(old, 'people.csv'), 'id,name\n1,Ann\n')
    const { id } = new SourceRegistry(old).connect(path.join(old, 'people.csv'), { extensionId: 'test', itemId: 'item', sourceId: 'csv' })
    await fs.cp(old, copy, { recursive: true })
    expect(new SourceRegistry(copy).list()).toMatchObject([{ id, path: path.join(copy, 'people.csv') }])
  } finally {
    await fs.rm(old, { recursive: true, force: true })
    await fs.rm(copy, { recursive: true, force: true })
  }
})

// Requirement: REQ-004: The app shall resolve saved working directories on the destination server.
test('T-I-911 returns absolute working directories on the destination server', async () => {
  const { updateSessionFromModel } = await import('./projectWorkspaceStore')
  const old = makeTestTemp('old-')
  const copy = makeTestTemp('copy-')
  try {
    await updateSessionFromModel(old, session => ({ ...session, panels: { p: { panelId: 'p', workingDirectory: path.join(old, 'docs') } } }))
    await fs.cp(old, copy, { recursive: true })
    await updateSessionFromModel(copy, session => {
      expect(session.panels.p.workingDirectory).toBe(path.join(copy, 'docs'))
      return null
    })
    expect(JSON.parse(await chatFiles.readFile(path.join(old, PROJECT_DIR, 'session.json'))).panels.p.workingDirectory).toBe('docs')
  } finally {
    await fs.rm(old, { recursive: true, force: true })
    await fs.rm(copy, { recursive: true, force: true })
  }
})

// Requirement: REQ-005: When a quick chat is copied, the file subject shall follow the destination.
test('T-I-917 preserves a file-linked quick chat across a move', async () => {
  const old = makeTestTemp('chat-file-')
  const copy = makeTestTemp('chat-copy-')
  try {
    const id = path.join(old, 'guide.md')
    await saveChats(old, [{ id: 'q', title: id, createdAt: 1, updatedAt: 1, quick: true, quickSubject: { kind: 'file', name: 'guide.md', id } }])
    await fs.cp(old, copy, { recursive: true })
    await expect(loadChats(copy)).resolves.toMatchObject([{ title: id, quickSubject: { id: path.join(copy, 'guide.md') } }])
  } finally {
    await fs.rm(old, { recursive: true, force: true })
    await fs.rm(copy, { recursive: true, force: true })
  }
})

// Requirement: REQ-003: When a copied internal source points outside the root, the registry shall refuse the binding.
test('T-I-920 refuses an internal source replaced by an escaping symlink', async () => {
  const { SourceRegistry } = await import('./sources/registry')
  const root = await fs.realpath(makeTestTemp('links-'))
  try {
    const folder = path.join(root, 'workspace')
    await fs.mkdir(folder)
    const file = path.join(folder, 'people.csv')
    await fs.writeFile(file, 'id,name\n1,Ann\n')
    new SourceRegistry(folder).connect(file, { extensionId: 'test', itemId: 'item', sourceId: 'csv' })
    const copy = path.join(root, 'other')
    await fs.cp(folder, copy, { recursive: true })
    await fs.unlink(path.join(copy, 'people.csv'))
    await fs.symlink(folder, path.join(copy, 'escape'), 'junction')
    const registry = path.join(copy, PROJECT_DIR, 'sources/registry.json')
    const edited = (await fs.readFile(registry, 'utf8')).replace('"people.csv"', '"escape/people.csv"')
    await fs.writeFile(registry, edited)
    expect(new SourceRegistry(copy).list()).toStrictEqual([])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-009: When startup reads a newer workspace, the reader shall refuse its layout.
test('T-I-921 checks the format before startup reads the saved layout', async () => {
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('future-')
  try {
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'format.json'), '{"formatVersion":99}')
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'workspace.json'), '{"version":1,"name":"Newer","color":""}')
    await expect(loadProjectState(root)).rejects.toThrow(/99/)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-004: When startup encounters a moved terminal, the session shall resolve it before opening panels.
test('T-I-924 restores a legacy terminal without using the previous checkout', async () => {
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('legacy-')
  try {
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'workspace.json'), '{"version":1,"name":"Old","color":"","panels":{"t":{"type":"terminal"}}}')
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'chats.json'), JSON.stringify({ chats: [{ sessionFile: '/old/' + PROJECT_AGENT_DIR + '/sessions/--old--/a.jsonl' }] }))
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'session.json'), '{"version":1,"panels":{"t":{"panelId":"t","workingDirectory":"/old/docs"}}}')
    await fs.mkdir(path.join(root, 'docs'))
    expect((await loadProjectState(root))?.session?.panels.t.workingDirectory).toBe(path.join(root, 'docs'))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-005: File outcomes of quick chats shall resolve inside each copy.
test('T-I-933 restores quick outcomes without editing the summary', async () => {
  const root = makeTestTemp('outcome-')
  try {
    const copy = path.join(root, 'copy')
    const id = path.join(root, 'note')
    await saveChats(root, [{ id: 'q', title: 'Q', quick: true, createdAt: 1, updatedAt: 1, quickOutcome: { line: id, made: { kind: 'file', id, name: 'note' } } }])
    await fs.cp(path.join(root, PROJECT_DIR), path.join(copy, PROJECT_DIR), { recursive: true })
    await expect(loadChats(copy)).resolves.toMatchObject([{ quickOutcome: { line: id, made: { id: path.join(copy, 'note') } } }])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-011: Startup shall rebase a legacy layout even without a local session file.
test('T-I-934 previews a moved layout before a session is created', async () => {
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('preview-')
  try {
    const layout = path.join(root, PROJECT_DIR, 'workspace.json')
    const raw = JSON.stringify({ version: 1, name: 'Old', color: '', panels: { f: { type: 'editor', filePath: '/old/doc' } } })
    await chatFiles.writeFile(layout, raw)
    const bundle = PROJECT_AGENT_DIR + '/skills/x/SKILL.md'
    await chatFiles.writeFile(path.join(root, bundle), '# x')
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'skills.json'), JSON.stringify({ skills: [{ path: '/old/' + bundle }] }))
    await expect(loadProjectState(root)).resolves.toMatchObject({ workspace: { panels: { f: { filePath: 'doc' } } }, session: null })
    await expect(fs.readFile(layout, 'utf8')).resolves.toBe(raw)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-004: When a portable terminal folder is missing, restore shall use the workspace root only for that panel.
test('T-I-939 keeps available terminal directories and falls back for missing destinations', async () => {
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('terminal-')
  try {
    await fs.mkdir(path.join(root, 'ok'))
    const panels = Object.fromEntries(['gone', 'ok', '/external'].map(workingDirectory => [workingDirectory, { type: 'terminal', workingDirectory }]))
    const raw = JSON.stringify({ version: 1, name: 'Old', color: '', panels })
    const layout = path.join(root, PROJECT_DIR, 'workspace.json')
    await chatFiles.writeFile(layout, raw)
    const state = await loadProjectState(root)
    const snapshot = projectFilesToSnapshot(state!.workspace, state!.session, root)
    expect(snapshot.terminalCwds).toStrictEqual({ gone: root, ok: path.join(root, 'ok'), '/external': '/external' })
    await expect(fs.readFile(layout, 'utf8')).resolves.toBe(raw)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-007: A link replaced after a successful source lookup shall not authorize access outside the copy.
test('T-I-941 revalidates cached source paths without discarding repairable entries', async () => {
  const { SourceRegistry } = await import('./sources/registry')
  const root = await fs.realpath(makeTestTemp('source-cache-'))
  try {
    const folder = path.join(root, 'workspace')
    await fs.mkdir(path.join(folder, 'data'), { recursive: true })
    const file = path.join(folder, 'data', 'people.csv')
    await fs.writeFile(file, 'id,name\n1,Ann\n')
    const registry = new SourceRegistry(folder)
    const { id } = registry.connect(file, { extensionId: 'test', itemId: 'item', sourceId: 'csv' })
    const saved = path.join(folder, PROJECT_DIR, 'sources', 'registry.json')
    const raw = await fs.readFile(saved, 'utf8')
    await fs.rename(path.dirname(file), path.join(root, 'outside'))
    await fs.symlink(path.join(root, 'outside'), path.dirname(file), 'junction')
    expect.soft(registry.list()).toStrictEqual([])
    await expect(fs.readFile(saved, 'utf8')).resolves.toBe(raw)
    await fs.unlink(path.dirname(file))
    await fs.rename(path.join(root, 'outside'), path.dirname(file))
    expect(registry.list()).toMatchObject([{ id, path: file }])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-005: A corrupt transcript pointer shall not be silently changed to an unwritten chat.
test('T-I-947 refuses an escaping transcript reference without erasing it', async () => {
  const root = makeTestTemp('bad-session-')
  try {
    const file = path.join(root, PROJECT_DIR, 'chats.json')
    const raw = JSON.stringify({ chats: [{ id: 'x', title: 'old', sessionFile: '../outside.jsonl' }] })
    await chatFiles.writeFile(file, raw)
    await expect(loadChats(root)).rejects.toThrow(/session|transcript/i)
    await expect(fs.readFile(file, 'utf8')).resolves.toBe(raw)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-003: A missing file under an escaping parent link shall not be authorized.
test('T-I-949 rejects an outside source parent even if its leaf is missing', async () => {
  const { SourceRegistry } = await import('./sources/registry')
  const root = await fs.realpath(makeTestTemp('source-link-'))
  try {
    const folder = path.join(root, 'workspace')
    const dir = path.join(folder, 'data')
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, 'x.csv')
    await fs.writeFile(file, 'name\nAda\n')
    const registry = new SourceRegistry(folder)
    registry.connect(file, { extensionId: 'test', itemId: 'item', sourceId: 'csv' })
    await fs.rm(dir, { recursive: true })
    await fs.symlink(root, dir, 'junction')
    expect(registry.list()).toStrictEqual([])
    await expect(fs.readFile(path.join(folder, PROJECT_DIR, 'sources/registry.json'), 'utf8')).resolves.toContain('data/x.csv')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-005: A broken reference shall not erase or prevent restoring unrelated conversations.
test('T-I-960 retains the unavailable transcript during a healthy chat save', async () => {
  const root = makeTestTemp('partial-chats-')
  try {
    const file = path.join(root, PROJECT_DIR, 'chats.json')
    const broken = { id: 'x', title: 'old', sessionFile: '../outside.jsonl', opaque: 'original' }
    const good = { id: 'y', title: 'saved', createdAt: 1, updatedAt: 1 }
    await chatFiles.writeFile(file, JSON.stringify({ chats: [broken, good] }))
    const chats = await loadChats(root)
    expect(chats.map(chat => chat.id)).toStrictEqual(['y'])
    await saveChats(root, [{ ...chats[0], title: 'edited' }])
    expect(JSON.parse(await fs.readFile(file, 'utf8')).chats).toMatchObject([broken, { id: 'y', title: 'edited' }])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-009: The app shall check compatibility again when queued local writes run.
test('T-I-961 refuses local saves after another client upgrades the folder', async () => {
  const { saveProjectStateLocal, updateSessionFromModel, updateWorkspaceFromModel } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('future-save-')
  try {
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'format.json'), '{"formatVersion":99}')
    const workspace = { version: 1 as const, name: 'Old', color: '' }
    await expect.soft(saveProjectStateLocal(root, workspace, { version: 1, panels: {} })).rejects.toThrow(/99/)
    await expect.soft(updateWorkspaceFromModel(root, () => workspace)).rejects.toThrow(/99/)
    await expect.soft(updateSessionFromModel(root, session => session)).rejects.toThrow(/99/)
    await expect(fs.readdir(path.join(root, PROJECT_DIR))).resolves.toStrictEqual(['format.json'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-010: An interrupted transaction shall take priority over an unrelated save.
test('T-I-962 prevents a windowless writer from bypassing recovery', async () => {
  const { updateWorkspaceFromModel } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('pending-save-')
  try {
    await chatFiles.writeFile(path.join(root, PROJECT_DIR, 'recovery/v1/pending.json'), '[]')
    await expect(updateWorkspaceFromModel(root, () => ({ version: 1, name: 'Old', color: '' }))).rejects.toThrow(/recover|upgrade/i)
    await expect(fs.readdir(path.join(root, PROJECT_DIR))).resolves.toStrictEqual(['recovery'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

// Requirement: REQ-003: When metadata points outside the workspace, the app shall refuse both creation and restore.
test('T-I-964 blocks a linked metadata directory outside the destination', async () => {
  const { makeWorkspaceFolder } = await import('./serve/serverFolders')
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const base = makeTestTemp('outside-state-')
  const root = path.join(base, 'copy')
  const other = path.join(base, 'original')
  try {
    await fs.mkdir(root)
    await fs.mkdir(other)
    await fs.symlink(other, path.join(root, PROJECT_DIR), 'junction')
    await expect.soft(makeWorkspaceFolder(root)).resolves.toMatchObject({ ok: false })
    await expect.soft(fs.readdir(other)).resolves.toStrictEqual([])
    await fs.writeFile(path.join(other, 'workspace.json'), '{"version":1,"name":"Original","color":""}')
    await expect(loadProjectState(root)).rejects.toThrow(/outside|workspace/i)
  } finally { await fs.rm(base, { recursive: true, force: true }) }
})

// Requirement: REQ-003: A linked metadata folder that remains inside the root shall work.
test('T-I-965 accepts a contained metadata directory', async () => {
  const { makeWorkspaceFolder } = await import('./serve/serverFolders')
  const { loadProjectState } = await import('./projectWorkspaceStore')
  const root = makeTestTemp('inside-state-')
  try {
    await fs.mkdir(path.join(root, 'state'))
    await fs.symlink(path.join(root, 'state'), path.join(root, PROJECT_DIR), 'junction')
    await expect(makeWorkspaceFolder(root, 'Inside')).resolves.toMatchObject({ ok: true })
    await expect(loadProjectState(root)).resolves.toMatchObject({ workspace: { name: 'Inside' } })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
