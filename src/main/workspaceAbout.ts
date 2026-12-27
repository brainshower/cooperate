import { englishT } from '../shared/i18n'
import { grantFileAccess } from './ipc/pathValidation'
import { recordPersistentGrant } from './grantedPathStore'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { ipcMain } from 'electron'
import { watch, type FSWatcher } from 'chokidar'
import { getWorkspaceInfo } from './workspaceManager'
import { workspaceFileRuntime } from './workspaceFileRuntime'
import { isLocalLocator, parseLocator, formatLocator } from '../shared/runtimeLocator'
import { broadcastToAll, windowFromEvent } from './windowRegistry'
import { notifySkillsAdded } from '../skills/main/skillsChanges'
import { WORKSPACE_DIAGNOSTICS, WORKSPACE_ABOUT_GET, WORKSPACE_ABOUT_SET, WORKSPACE_ABOUT_OPEN, WORKSPACE_ABOUT_CHANGED } from '../shared/ipc-channels'
import type { WorkspaceAboutSnapshot } from '../shared/workspaceConfig'
import { KeyedLock } from './keyedLock'
import { PROJECT_AGENT_DIR, PROJECT_DIR } from '../shared/brandFolders'

const fingerprints = new Map<string, string>()
const watched = new Map<string, FSWatcher>()
const mirrors = new Map<string, Set<string>>()
const queues = new KeyedLock()
const names = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
function rootFor(id: string): string {
  const root = getWorkspaceInfo(id)?.rootPath
  if (!root) throw new Error(englishT('workspaceConfig:workspaceInstructions.workspaceFolderMissing'))
  return root
}
function descriptionPath(root: string): string { return path.join(root, `${PROJECT_AGENT_DIR}/AGENTS.md`) }
async function assertManagedDirectory(root: string): Promise<void> {
  for (const dir of [path.join(root,PROJECT_DIR),path.join(root,PROJECT_AGENT_DIR)]) {
    const stat = await fs.lstat(dir).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    if (stat?.isSymbolicLink()) throw new Error(englishT('workspaceConfig:workspaceInstructions.directorySymlink'))
  }
}
export async function mirrorWorkspaceAbout(base: string, checkout: string): Promise<void> {
  if (base === checkout) return
  const targets = mirrors.get(base) ?? new Set<string>()
  targets.add(checkout); mirrors.set(base, targets)
  if (isLocalLocator(base) && isLocalLocator(checkout)) {
    await assertManagedDirectory(checkout)
    const source = descriptionPath(base), destination = descriptionPath(checkout)
    const text = await fs.readFile(source,'utf8').catch(error => { if(error.code === 'ENOENT') return null; throw error })
    if(text === null) await fs.rm(destination,{force:true})
    else {
      await fs.mkdir(path.dirname(destination),{recursive:true})
      const temporary = `${destination}.${Date.now()}.tmp`
      await fs.writeFile(temporary,text); await fs.rename(temporary,destination)
    }
    return
  }
  const { runtime } = workspaceFileRuntime(base)
  const source = parseLocator(base).path, target = parseLocator(checkout).path
  const dir = path.posix.join(target, PROJECT_AGENT_DIR)
  const text = await runtime.file.readFile(path.posix.join(source, `${PROJECT_AGENT_DIR}/AGENTS.md`)).catch(() => null)
  if (text === null) await runtime.file.remove(path.posix.join(dir, 'AGENTS.md')).catch(() => {})
  else { await runtime.file.mkdir(dir); await runtime.file.writeFile(path.posix.join(dir, 'AGENTS.md'), text) }
}
async function changed(workspaceId: string): Promise<void> {
  const root = rootFor(workspaceId)
  // A folder move emits removals; never let a reload recreate the missing workspace.
  if (isLocalLocator(root) && !(await fs.stat(root).catch(() => null))?.isDirectory()) return
  for (const checkout of mirrors.get(root) ?? []) await mirrorWorkspaceAbout(root, checkout)
  notifySkillsAdded({ scope: 'workspace', cwd: root, workspaceId })
  broadcastToAll(WORKSPACE_ABOUT_CHANGED, { workspaceId, value: await readWorkspaceAbout(workspaceId) })
}
/** Start tracking on workspace registration, and re-read remote files before a prompt. */
export async function refreshWorkspaceAbout(workspaceId: string): Promise<void> {
  const root = rootFor(workspaceId)
  const next = await readWorkspaceAbout(workspaceId)
  const fingerprint = JSON.stringify(next)
  const previous = fingerprints.get(root)
  fingerprints.set(root,fingerprint)
  if (previous !== undefined && previous !== fingerprint) await changed(workspaceId)
}
export async function readWorkspaceAbout(workspaceId: string): Promise<WorkspaceAboutSnapshot> {
  const root = rootFor(workspaceId)
  const local = isLocalLocator(root)
  const { runtimeId, path: hostRoot } = parseLocator(root)
  const api = local ? null : workspaceFileRuntime(root).runtime.file
  const read = (file: string) => local ? fs.readFile(file, 'utf8') : api!.readFile(file)
  const file = path.join(hostRoot, `${PROJECT_AGENT_DIR}/AGENTS.md`)
  const override = path.join(hostRoot, `${PROJECT_AGENT_DIR}/AGENTS.override.md`)
  const text = await read(file).catch(() => '')
  const hasOverride = await read(override).then(() => true, () => false)
  const also: string[] = []
  let dir = hostRoot
  for (;;) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (await read(candidate).then(() => true, () => false)) { also.push(formatLocator({ runtimeId, path: candidate })); break }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (local && !watched.has(root)) {
    const watcher = watch(path.dirname(file), { ignoreInitial: true, depth:1 })
    watched.set(root, watcher)
    watcher.on('ready', () => { if (getWorkspaceInfo(workspaceId)) void refreshWorkspaceAbout(workspaceId).catch(() => {}) })
    watcher.on('all', (_event, changedFile) => { if ((changedFile === file || changedFile === override) && getWorkspaceInfo(workspaceId)) void changed(workspaceId).catch(() => {}) })
  }
  const home = local ? os.homedir() : await api!.homeDirectory?.().catch(() => undefined)
  return { text, also, ...(home ? { home: formatLocator({ runtimeId, path: home }) } : {}), ...(hasOverride ? { override: formatLocator({ runtimeId, path: override }) } : {}) }
}
async function writeDescription(workspaceId: string, text: string, ensure = false): Promise<void> {
  const root = rootFor(workspaceId)
  if (isLocalLocator(root)) {
    const file = descriptionPath(root)
    await assertManagedDirectory(root)
    await fs.mkdir(path.dirname(file), { recursive: true })
    if (!text && !ensure) await fs.rm(file, { force: true })
    else {
      const tmp = `${file}.${Date.now()}.tmp`
      await fs.writeFile(tmp, text, 'utf8')
      await fs.rename(tmp, file)
    }
  } else {
    const { runtime, path: base } = workspaceFileRuntime(root)
    const file = path.posix.join(base, `${PROJECT_AGENT_DIR}/AGENTS.md`)
    await runtime.file.mkdir(path.posix.dirname(file))
    if (!text && !ensure) await runtime.file.remove(file).catch(() => {})
    else {
      const tmp = `${file}.${Date.now()}.tmp`
      await runtime.file.writeFile(tmp, text)
      await runtime.file.rename(tmp, file)
    }
  }
  await changed(workspaceId)
}
export function releaseWorkspaceAbout(root: string): void {
  void watched.get(root)?.close(); watched.delete(root); mirrors.delete(root); fingerprints.delete(root)
}
export function registerWorkspaceAboutHandlers(): void {
  ipcMain.handle(WORKSPACE_DIAGNOSTICS, async (_event, id: string, recheck?: boolean) => {
    const root = rootFor(id)
    const { joinedServeFor, callServer, reachedByJoin } = await import('./serve/joinedServer')
    const joined = joinedServeFor(id)
    if (joined) return callServer(joined, 'chat', 'diagnostics', [recheck])
    if (reachedByJoin(parseLocator(root).runtimeId)) return
    return (await import('./workspaceDiagnostics')).ownerReport(root, recheck === true)
  })
  ipcMain.handle(WORKSPACE_ABOUT_GET, (_event, workspaceId: string) => readWorkspaceAbout(workspaceId))
  ipcMain.handle(WORKSPACE_ABOUT_OPEN, async (event, workspaceId: string, requestedFile?: string) => {
    const snapshot = await readWorkspaceAbout(workspaceId)
    const root = rootFor(workspaceId)
    const parsed = parseLocator(root)
    const description = formatLocator({ runtimeId: parsed.runtimeId, path: path.join(parsed.path, `${PROJECT_AGENT_DIR}/AGENTS.md`) })
    const file = requestedFile ?? description
    if (file !== description && file !== snapshot.override && !snapshot.also.includes(file)) throw new Error(englishT('workspaceConfig:workspaceInstructions.foreignFile'))
    if (file === description) await writeDescription(workspaceId, snapshot.text, true)
    const win = windowFromEvent(event)
    if (win && isLocalLocator(file)) { const safe = await grantFileAccess(win.id, file); await recordPersistentGrant(safe); return safe }
    return file
  })
  ipcMain.handle(WORKSPACE_ABOUT_SET, (_event, workspaceId: string, text: string) => {
    return queues.run(workspaceId, async () => {
      if (typeof text !== 'string') return { ok: false }
      try { await writeDescription(workspaceId, text); return { ok: true } } catch { return { ok: false } }
    })
  })
}
