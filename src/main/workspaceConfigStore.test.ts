// Test Plan: external-tools §4.3.7
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {
  WORKSPACE_CONFIG_GET,
  WORKSPACE_CONFIG_CHANGE,
  WORKSPACE_CONFIG_CHANGED,
} from '../shared/ipc-channels'
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  workspaces: new Map<string, { id: string; rootPath: string }>(),
  broadcasts: vi.fn(),connected:false,runtime:undefined as any,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/unused' }, ipcMain: { handle: (channel: string, handler: (...args: any[]) => Promise<any>) => state.handlers.set(channel, handler) } }))
vi.mock('./logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }))
vi.mock('./workspaceManager', () => ({ getWorkspaceInfo: (id: string) => state.workspaces.get(id), workspaceUsingRoot: (root: string) => [...state.workspaces.values()].find(w => w.rootPath === root) }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: state.broadcasts }))
vi.mock('./runtime/runtimeManager', () => ({ runtimes: { isConnected: () => state.connected,resolve:()=>state.runtime } }))
vi.mock('./workspaceFileRuntime', () => ({ workspaceFileRuntime: () => { throw new Error('Disconnected') } }))
import {
  changeSkillsConfig,
  getSkillsConfig,
  updateSkillsConfig,
} from '../skills/main/skillsConfig'
import { attachWorkspaceConfig, serializeWorkspaceConfig, getWorkspaceConfig, registerWorkspaceConfigHandlers, releaseWorkspaceConfig, workspaceConfigSnapshot } from './workspaceConfigStore'
import { BRAND } from '../shared/brand'
import { makeTestTemp } from '../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
registerWorkspaceConfigHandlers()
let root: string
const invoke = (channel: string, value: unknown) => state.handlers.get(channel)!({}, value)
/** Captures the config file's poll listener so a test fires the outside-edit
 *  event itself instead of waiting on the 1 s stat poll. */
function captureOutsideEdits(): { edited: (file: string) => void; restore: () => void } {
  const listeners = new Map<string, () => void>()
  const watch = vi.spyOn(fs, 'watchFile').mockImplementation(((file: fs.PathLike, _options: unknown, listener: () => void) => {
    listeners.set(String(file), listener)
    return {} as fs.StatWatcher
  }) as typeof fs.watchFile)
  const unwatch = vi.spyOn(fs, 'unwatchFile').mockImplementation(() => {})
  return {
    edited: file => {
      const listener = listeners.get(file)
      if (!listener) throw new Error(`no watcher for ${file}`)
      listener()
    },
    restore: () => { watch.mockRestore(); unwatch.mockRestore() },
  }
}
let outside: ReturnType<typeof captureOutsideEdits>
const change = (section: string, value: unknown, workspaceId = 'first') => invoke(WORKSPACE_CONFIG_CHANGE, { workspaceId, change: { section, value } })
beforeEach(() => {
  state.connected=false;state.runtime=undefined
  root = makeTestTemp('workspace-config-')
  state.workspaces.set('first', { id: 'first', rootPath: root })
  state.broadcasts.mockClear()
  outside = captureOutsideEdits()
})
afterEach(() => {
  outside.restore()
  for (const workspace of state.workspaces.values()) releaseWorkspaceConfig(workspace.id, workspace.rootPath)
  state.workspaces.clear()
  fs.rmSync(root, { recursive: true, force: true })
})
test('phase17 T-I-057 loads defaults without writing a file; workspace values never migrate from global keys', async () => {
  const snapshot = await invoke(WORKSPACE_CONFIG_GET, { workspaceId: 'first' })
  expect(snapshot.editable).toBe(true)
  expect(snapshot.config.voice.keepLog).toBe(true)
  expect(fs.existsSync(path.join(root, TEST_PROJECT_DIR))).toBe(false)
  await expect(change('voice', { keepLog: false })).resolves.toStrictEqual({ ok: true })
  const dir = path.join(root, TEST_PROJECT_DIR)
  // The atomic writer leaves only the finished file behind, holding the whole object.
  expect(fs.readdirSync(dir).filter(name => name.startsWith('workspace-config')))
    .toStrictEqual(['workspace-config.json'])
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'workspace-config.json'), 'utf8')))
    .toStrictEqual(JSON.parse(JSON.stringify(getWorkspaceConfig(root))))
})
test('T-U-017 the chats section saves agentSearch and refuses unknown fields, bad values and sections', async () => {
  await expect(change('chats', { agentSearch: false })).resolves.toStrictEqual({ ok: true })
  expect(JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8'))).toMatchObject({ chats: { agentSearch: false } })
  expect(getWorkspaceConfig(root).chats.agentSearch).toBe(false)
  await expect(change('chats', { agentSearch: true, extra: 'x' })).resolves.toMatchObject({ ok: false, code: 'invalid' })
  await expect(change('chats', { agentSearch: 'yes' })).resolves.toMatchObject({ ok: false, code: 'invalid' })
  expect(getWorkspaceConfig(root).chats.agentSearch).toBe(false)
  await expect(change('chatz', { agentSearch: false })).resolves.toMatchObject({ ok: false, code: 'invalid' })
})
test('phase17 T-I-060 serializes simultaneous window edits and broadcasts only committed values', async () => {
  await Promise.all([change('voice', { keepLog: false }), change('appearance', { gridStyle: 'dots' })])
  const saved = JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8'))
  expect(saved).toMatchObject({ version: 1, voice: { keepLog: false }, appearance: { gridStyle: 'dots' } })
  expect(getWorkspaceConfig(root).voice.keepLog).toBe(false)
  expect(state.broadcasts).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ workspaceId: 'first', config: expect.objectContaining({ voice: { keepLog: false } }) }))
})
test('phase17 T-I-060 queues Skills saves with simultaneous Workspace Configuration edits', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const held = serializeWorkspaceConfig(root, () => gate)
  let skillsSaved = false
  // The path production uses: read, change and write inside the queue.
  const saving = updateSkillsConfig({ scope: 'workspace', cwd: root }, config => {
    config.workspaces[root].off = ['skills/demo/SKILL.md']
    return config
  }).then(() => { skillsSaved = true })
  const setting = change('appearance', { gridStyle: 'dots' })
  await Promise.resolve(); await Promise.resolve()
  expect(skillsSaved).toBe(false)
  expect(fs.existsSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`))).toBe(false)
  release()
  await Promise.all([held, saving, setting])
  const saved = JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8'))
  expect(saved).toMatchObject({skills:{off:['skills/demo/SKILL.md']},appearance:{gridStyle:'dots'}})
})
test('phase17 T-I-060 keeps both of two Skills changes sent at once for one workspace', async () => {
  const scope = { scope: 'workspace' as const, cwd: root }
  const skillFile = path.join(root, 'skills/demo/SKILL.md')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const held = serializeWorkspaceConfig(root, () => gate)
  const seen: string[][] = []
  const switchOff = updateSkillsConfig(scope, config =>
    changeSkillsConfig(config, scope, { type: 'switch', filePath: skillFile, enabled: false }, root))
  const addFolder = updateSkillsConfig(scope, config => {
    seen.push([...config.workspaces[root].off])
    return changeSkillsConfig(config, scope, { type: 'add-folder', folder: 'team-skills' }, root)
  })
  release()
  await Promise.all([held, switchOff, addFolder])
  expect(seen).toStrictEqual([['skills/demo/SKILL.md']])
  const saved = JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8'))
  expect(saved.skills).toMatchObject({ off: ['skills/demo/SKILL.md'], folders: ['team-skills'] })
  expect(getSkillsConfig(root).workspaces[root]).toMatchObject({
    off: ['skills/demo/SKILL.md'],
    folders: ['team-skills'],
  })
})
test('phase17 T-I-060 attaching a folder waits its turn and keeps a change sent at the same time', async () => {
  state.workspaces.set('first', { id: 'first', rootPath: '' })
  await change('appearance', { gridStyle: 'dots' })
  state.workspaces.set('first', { id: 'first', rootPath: root })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const held = serializeWorkspaceConfig(root, () => gate)
  const attaching = attachWorkspaceConfig('first', root)
  const setting = change('voice', { keepLog: false })
  await Promise.resolve(); await Promise.resolve()
  expect(fs.existsSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`))).toBe(false)
  release()
  await Promise.all([held, attaching, setting])
  const saved = JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8'))
  expect(saved).toMatchObject({ appearance: { gridStyle: 'dots' }, voice: { keepLog: false } })
})
test('keeps two workspaces independent, including empty exclusion lists', async () => {
  const second = path.join(root, 'second'); fs.mkdirSync(second)
  state.workspaces.set('second', { id: 'second', rootPath: second })
  await change('files', { excluded: [] })
  await change('files', { excluded: ['private'] }, 'second')
  expect(getWorkspaceConfig(root).files.excluded).toStrictEqual([])
  expect(getWorkspaceConfig(second).files.excluded).toStrictEqual(['private'])
})
test('phase17 T-I-099 rejects invalid types, unknown fields and unsafe links before writing', async () => {
  for (const [section, value] of [['voice', { keepLog: 'no' }], ['appearance', { backgroundImageOpacity: 3 }], ['terminalAgents', { cliEnabled: true }], ['files', { excluded: ['../secret'] }], ['worktrees', { links: [`${TEST_PROJECT_DIR}/auth.json`] }]]) {
    await expect(change(section as string, value)).resolves.toMatchObject({ ok: false, code: 'invalid' })
  }
  expect(fs.existsSync(path.join(root, TEST_PROJECT_DIR))).toBe(false)
})
test('phase17 T-I-059 a write failure keeps the on-disk value and does not broadcast the failed change', async () => {
  fs.writeFileSync(path.join(root, TEST_PROJECT_DIR), 'not a directory')
  await workspaceConfigSnapshot('first')
  state.broadcasts.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
  try {
    await expect(change('voice', { keepLog: false })).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    // A failed write is reported once; nothing is queued to try it again later.
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
  expect(getWorkspaceConfig(root).voice.keepLog).toBe(true)
  expect(fs.readFileSync(path.join(root, TEST_PROJECT_DIR), 'utf8')).toBe('not a directory')
  expect(state.broadcasts).not.toHaveBeenCalled()
})
test('phase17 T-I-059 quarantines malformed JSON and uses defaults until the next edit', async () => {
  fs.mkdirSync(path.join(root, TEST_PROJECT_DIR))
  const file = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`); fs.writeFileSync(file, '{broken')
  const snapshot = await invoke(WORKSPACE_CONFIG_GET, { workspaceId: 'first' })
  expect(snapshot.corruptBackup).toMatch(/^workspace-config.json.corrupt-/)
  expect(fs.readFileSync(path.join(root, TEST_PROJECT_DIR, snapshot.corruptBackup!), 'utf8')).toBe('{broken')
  expect(snapshot.config.appearance.gridStyle).toBe('lines')
})
test('phase17 T-I-058 observes valid outside edits and updates consumers live', async () => {
  await change('appearance', { gridStyle: 'dots' })
  const file = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`)
  fs.writeFileSync(file, JSON.stringify({ version: 1, voice: { keepLog: false }, permissions: { cliEnabled: true } }))
  state.broadcasts.mockClear()
  outside.edited(file)
  await vi.waitFor(() => expect(getWorkspaceConfig(root).voice.keepLog).toBe(false))
  expect(getWorkspaceConfig(root)).not.toHaveProperty('permissions')
  // One broadcast to every window (broadcastToAll) carries the new values.
  expect(state.broadcasts).toHaveBeenCalledTimes(1)
  expect(state.broadcasts).toHaveBeenCalledWith(WORKSPACE_CONFIG_CHANGED, expect.objectContaining({
    workspaceId: 'first',
    config: expect.objectContaining({ voice: { keepLog: false } }),
  }))
})
test('keeps a folderless background in memory, then saves it after a folder is selected', async () => {
  state.workspaces.set('first', { id: 'first', rootPath: '' })
  await expect(change('appearance', { gridStyle: 'dots' })).resolves.toStrictEqual({ ok: true })
  await expect(change('files', { excluded: [] })).resolves.toMatchObject({ ok: false, code: 'not-editable' })
  state.workspaces.set('first', { id: 'first', rootPath: root })
  await attachWorkspaceConfig('first', root)
  expect(JSON.parse(fs.readFileSync(path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`), 'utf8')).appearance.gridStyle).toBe('dots')
})
test('phase17 T-I-063 attaching a folder preserves its exclusions, agent choices, links and skills', async () => {
  fs.mkdirSync(path.join(root,TEST_PROJECT_DIR))
  fs.writeFileSync(path.join(root,`${TEST_PROJECT_DIR}/workspace-config.json`), JSON.stringify({ version:1, files:{excluded:['private']}, terminalAgents:{status:{codex:'off'}}, worktrees:{links:['node_modules']},skills:{folders:['skills'],off:[],catalog:[]} }))
  state.workspaces.set('first',{id:'first',rootPath:''})
  await change('appearance',{gridStyle:'dots'})
  state.workspaces.set('first',{id:'first',rootPath:root})
  await attachWorkspaceConfig('first',root)
  expect(getWorkspaceConfig(root)).toMatchObject({ appearance:{gridStyle:'dots'},files:{excluded:['private']}, terminalAgents:{status:{codex:'off'}}, worktrees:{links:['node_modules']},skills:{folders:['skills']} })
})

test('phase17 T-I-086 forwards each root on attach, change and a replacement runtime after reconnect',async()=>{
 const second=path.join(root,'second');fs.mkdirSync(second)
 state.workspaces.set('second',{id:'second',rootPath:second})
 state.connected=true
 const initial=vi.fn(async()=>{});state.runtime={setExclusions:initial}
 await attachWorkspaceConfig('first',root);await attachWorkspaceConfig('second',second)
 expect(initial).toHaveBeenCalledWith(root,expect.any(Array));expect(initial).toHaveBeenCalledWith(second,expect.any(Array))
 initial.mockClear();await change('files',{excluded:['private']})
 expect(initial).toHaveBeenCalledExactlyOnceWith(root,['private'])
 const reconnected=vi.fn(async()=>{});state.runtime={setExclusions:reconnected}
 await attachWorkspaceConfig('first',root);await attachWorkspaceConfig('second',second)
 expect(reconnected).toHaveBeenCalledWith(root,['private'])
 expect(reconnected).toHaveBeenCalledWith(second,expect.not.arrayContaining(['private']))
})

test('phase17 T-I-059 sets aside an unsupported config version and keeps the copy after a later write', async () => {
  fs.mkdirSync(path.join(root, TEST_PROJECT_DIR))
  const file = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`)
  const bytes = JSON.stringify({ version: 2, appearance: { gridStyle: 'dots' } })
  fs.writeFileSync(file, bytes)
  const snapshot = await workspaceConfigSnapshot('first')
  expect(snapshot.corruptBackup).toBeTruthy()
  const backup = path.join(root, TEST_PROJECT_DIR, snapshot.corruptBackup!)
  expect(fs.readFileSync(backup, 'utf8')).toBe(bytes)
  await expect(change('voice', { keepLog: false })).resolves.toStrictEqual({ ok: true })
  expect(fs.readFileSync(backup, 'utf8')).toBe(bytes)
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(1)
})

test('phase17 T-I-059 retains last good settings and publishes a recovery notice after a corrupt outside edit', async () => {
  await change('appearance', { gridStyle: 'dots' })
  const file = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`)
  fs.writeFileSync(file, '{broken mid-session')
  outside.edited(file)
  await vi.waitFor(() => expect(state.broadcasts).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ corruptKeepingValues: true, corruptBackup: undefined })))
  const snapshot = await workspaceConfigSnapshot('first')
  expect(snapshot.config.appearance.gridStyle).toBe('dots')
  expect(snapshot.corruptKeepingValues).toBe(true)
  expect(snapshot.corruptBackup).toBeUndefined()
  expect(fs.readFileSync(file, 'utf8')).toBe('{broken mid-session')
  expect(fs.readdirSync(path.dirname(file))).toStrictEqual(['workspace-config.json'])
  await change('voice', { keepLog: false })
  const saved = await workspaceConfigSnapshot('first')
  const backup = path.join(root, TEST_PROJECT_DIR, saved.corruptBackup!)
  expect(saved.corruptKeepingValues).toBe(true)
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).appearance.gridStyle).toBe('dots')
  expect(fs.readFileSync(backup, 'utf8')).toBe('{broken mid-session')
})

test('reads never broadcast and one real change publishes once',async()=>{
 await invoke(WORKSPACE_CONFIG_GET,{workspaceId:'first'})
 await invoke(WORKSPACE_CONFIG_GET,{workspaceId:'first'})
 expect(state.broadcasts).not.toHaveBeenCalled()
 await change('appearance',{gridStyle:'dots'})
 expect(state.broadcasts).toHaveBeenCalledTimes(1)
 await change('appearance',{gridStyle:'dots'})
 await invoke(WORKSPACE_CONFIG_GET,{workspaceId:'first'})
 expect(state.broadcasts).toHaveBeenCalledTimes(1)
})

test('phase17 T-I-059 refuses to overwrite an invalid edit when its recovery copy fails', async () => {
  await change('appearance', { gridStyle: 'dots' })
  const file = path.join(root, `${TEST_PROJECT_DIR}/workspace-config.json`)
  fs.writeFileSync(file, '{keep this broken edit')
  outside.edited(file)
  await vi.waitFor(async () => expect((await workspaceConfigSnapshot('first')).corruptKeepingValues).toBe(true))
  const copy = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw new Error('read-only backup location') })
  try {
    await expect(change('voice', { keepLog: false })).resolves.toMatchObject({ ok: false, code: 'write-failed' })
    expect(fs.readFileSync(file, 'utf8')).toBe('{keep this broken edit')
    expect(getWorkspaceConfig(root).voice.keepLog).toBe(true)
  } finally { copy.mockRestore() }
})

test('phase17 T-I-056 old settings.json values do not seed a new workspace config', async () => {
  const { app } = await import('electron')
  const { normalizeWorkspaceConfig, resolveWorkspaceConfig } =
    await import('../shared/workspaceConfig')
  const userData = makeTestTemp('old-settings-')
  const getPath = app.getPath
  app.getPath = (() => userData) as typeof app.getPath
  const settingsFile = await import('./settingsFile')
  try {
    // A profile from before workspace config existed, with values aimed at this workspace.
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
      fileExclusions: ['custom-build', 'secrets'],
      worktreeSymlinkPaths: ['node_modules', '.env'],
      agentHookInjection: { [root]: { 'claude-code': false, codex: false } },
    }))
    settingsFile.loadSettingsSync()
    const snapshot = await invoke(WORKSPACE_CONFIG_GET, { workspaceId: 'first' })
    const defaults = resolveWorkspaceConfig(normalizeWorkspaceConfig({ version: 1 }))
    expect(snapshot.config).toStrictEqual(defaults)
    expect(getWorkspaceConfig(root)).toStrictEqual(defaults)
    expect(JSON.stringify(snapshot.config)).not.toMatch(/custom-build|secrets|\.env/)
    expect(fs.existsSync(path.join(root, TEST_PROJECT_DIR))).toBe(false)
  } finally {
    settingsFile.flushPendingWritesSync()
    app.getPath = getPath
    fs.rmSync(userData, { recursive: true, force: true })
  }
})

test('T-U-21a.3.12 writes the off-list in the local workspace configuration and broadcasts it', async () => {
  await expect(change('externalTools', { off: ['brave', 'sample'] })).resolves.toStrictEqual({ ok: true })
  const saved = JSON.parse(fs.readFileSync(path.join(root, TEST_PROJECT_DIR, 'workspace-config.json'), 'utf8'))
  expect(saved.externalTools).toStrictEqual({ off: ['brave', 'sample'] })
  expect(state.broadcasts).toHaveBeenCalledWith(WORKSPACE_CONFIG_CHANGED, expect.objectContaining({
    workspaceId: 'first', config: expect.objectContaining({ externalTools: { off: ['brave', 'sample'] } }),
  }))
})

// Requirement: REQ-007: A wallpaper in a transferred folder shall follow it without changing a built-in identifier.
test('T-I-942 reopens custom and built-in wallpapers in an independent copy', async () => {
  const copy = path.join(root, 'copy')
  state.workspaces.set('second', { id: 'second', rootPath: copy })
  await change('appearance', { backgroundImage: path.join(root, 'wall.jpg') })
  fs.cpSync(path.join(root, TEST_PROJECT_DIR), path.join(copy, TEST_PROJECT_DIR), { recursive: true })
  expect.soft(getWorkspaceConfig(copy).appearance.backgroundImage).toBe(path.join(copy, 'wall.jpg'))
  await change('appearance', { backgroundImage: 'builtin:sky' }, 'second')
  expect(getWorkspaceConfig(copy).appearance.backgroundImage).toBe('builtin:sky')
  expect(getWorkspaceConfig(root).appearance.backgroundImage).toBe(path.join(root, 'wall.jpg'))
})
