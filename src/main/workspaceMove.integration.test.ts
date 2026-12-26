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
    expect((await loadProjectState(root))?.session?.panels.t.workingDirectory).toBe(path.join(root, 'docs'))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
