import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { AGENT_DIR, PROJECT_AGENT_DIR, PROJECT_DIR } from '../shared/brandFolders'
import { agentForSkillTarget } from '../shared/agents'
import { formatLocator, isRuntimeLocator, parseLocator } from '../shared/runtimeLocator'
import { storeReference } from '../shared/workspaceReference'
import { englishT } from '../shared/i18n'
import { CATE_GITIGNORE_CONTENT } from './projectStateGitignore'
import type { ProjectPanelRef, ProjectWorkspaceFile } from '../shared/types'
import { isPlainObject } from './jsonUtils'
import { KeyedLock } from './keyedLock'

// Opt in durable trees explicitly. New top-level files and agent services can
// contain credentials, machine paths, process data or downloaded dependencies.
export const portableIgnore = `# Workspace content. Local state and unclassified files stay private.
/*
!/.gitignore
!/format.json
!/workspace.json
!/workspace-config.json
!/chats.json
!/chats/
!/timelines/
!/attachments/
!/annotations/
!/bookmarks/
!/automations/
!/knowledge/
!/skills.json
!/skills-generated.json
!/boards/
!/maps/
!/extensions/
!/artifacts/
!/voice/
!/sources/
!/slides/
!/provenance.jsonl
!/${AGENT_DIR}/
/${AGENT_DIR}/*
!/${AGENT_DIR}/sessions/
!/${AGENT_DIR}/skills/
!/${AGENT_DIR}/agents/
!/${AGENT_DIR}/memory/
!/${AGENT_DIR}/profile/
node_modules/
.cache/
.DS_Store
/sources/native-bookmarks.json
auth.json
credentials.json
.env
.env.*
*.key
*.pem
*.tmp
*.bak
*.lock
*.log
*.corrupt-*
`

export function isValidWorkspace(data: unknown): data is ProjectWorkspaceFile {
  if (!isPlainObject(data)) return false
  // workspace.json carries the shareable name/color; session.json does not —
  // that's what tells the two version-1 files apart.
  if (data.version !== 1 || typeof data.name !== 'string' || typeof data.color !== 'string') return false
  // workspace.json is committable and hand-editable, so also check the container
  // shapes the restore code dereferences. A structurally broken file degrades to
  // the .bak tier instead of flowing malformed entries into the renderer (or
  // crashing workspaceNodeCount on e.g. a null canvases entry).
  if (data.dockState !== undefined) {
    if (!isPlainObject(data.dockState) || !isPlainObject(data.dockState.zones)) return false
  }
  if (data.panels !== undefined) {
    if (!isPlainObject(data.panels)) return false
    for (const ref of Object.values(data.panels)) {
      if (!isPlainObject(ref) || typeof ref.type !== 'string') return false
    }
  }
  if (data.canvases !== undefined) {
    if (!isPlainObject(data.canvases)) return false
    for (const canvas of Object.values(data.canvases)) {
      if (!isPlainObject(canvas)) return false
      if (canvas.canvasNodes !== undefined && !isPlainObject(canvas.canvasNodes)) return false
    }
  }
  return true
}

const current = 2
export function newFormat(appVersion: string) {
  return { formatVersion: current, createdWith: appVersion, createdAt: new Date().toISOString(), migrations: [] }
}

export interface FormatFiles {
  canonical?(file: string): Promise<string>
  readFile(file: string): Promise<string>
  writeFile(file: string, text: string): Promise<unknown>
  rename(from: string, to: string): Promise<unknown>
  mkdir(dir: string): Promise<unknown>
  remove(file: string): Promise<unknown>
}

export async function readOptional(files: Pick<FormatFiles, 'readFile' | 'canonical'>, file: string) {
  try { return await files.readFile(file) }
  catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || /^ENOENT\b/.test(message)) return null
    throw error
  }
}

export function checkFormat(raw: string | null) {
  if (raw === null) return null
  let data
  try { data = JSON.parse(raw) }
  catch { throw new Error(englishT('main:workspaceFormat.invalid')) }
  if (data?.formatVersion !== 1 && data?.formatVersion !== current) {
    throw new Error(englishT('main:workspaceFormat.unsupported', { version: String(data?.formatVersion) }))
  }
  if ((data.createdWith != null && typeof data.createdWith !== 'string') ||
      (data.createdAt != null && (typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)))) ||
      (data.lastMigratedWith !== undefined && typeof data.lastMigratedWith !== 'string') ||
      (data.formatVersion === current && !Array.isArray(data.migrations))) {
    throw new Error(englishT('main:workspaceFormat.invalid'))
  }
  const steps = data.migrations ?? []
  if (!Array.isArray(steps) || steps.some((step, index) =>
    !Number.isInteger(step?.from) || step.from < 1 || step.to !== step.from + 1 ||
    (index && steps[index - 1].to !== step.from) || typeof step.appVersion !== 'string' ||
    !Number.isFinite(Date.parse(step.appliedAt))) || (steps.length && steps.at(-1).to !== data.formatVersion)) {
    throw new Error(englishT('main:workspaceFormat.invalid'))
  }
  return data
}

const locks = new KeyedLock()
const targets = ['chats.json', 'skills.json', 'session.json', 'workspace.json', 'workspace-config.json',
  'sources/registry.json', 'boards/registry.json', 'maps/registry.json', 'artifacts/registry.json'] as const
type Target = typeof targets[number]
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n'

export async function replaceText(files: FormatFiles, file: string, text: string) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  await files.writeFile(tmp, text)
  try {
    if (await files.readFile(tmp) !== text) throw new Error(englishT('main:workspaceFormat.invalid'))
    await files.rename(tmp, file)
  } catch (error) {
    await files.remove(tmp).catch(() => {})
    throw error
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of saved files this function only reads known fields from
const rowsOf = (value: unknown): any[] => Array.isArray(value) ? value.filter(isPlainObject) : []

// Only interpret managed fields. A transcript under this workspace's agent
// directory is evidence of the former root, unlike a path in message text.
async function upgrade(root: string, originals: Map<Target, string>, files?: Pick<FormatFiles, 'readFile' | 'canonical'>) {
  // The feature that owns a damaged file recovers it on load. It must not keep the rest from opening.
  const parsed = new Map([...originals].flatMap(([name, raw]) => {
    try { return [[name, JSON.parse(raw)] as const] }
    catch (error) {
      if (name === 'workspace.json') throw error
      return []
    }
  }))
  if (parsed.has('workspace.json') && !isValidWorkspace(parsed.get('workspace.json'))) {
    throw new Error(englishT('main:workspaceFormat.invalid'))
  }
  const previous = new Set<string>()
  const sessions = '/' + PROJECT_AGENT_DIR + '/sessions/'
  const chats = rowsOf(parsed.get('chats.json')?.chats)
  const skills = rowsOf(parsed.get('skills.json')?.skills)
  let unresolved = 0
  for (const chat of chats) {
    if (typeof chat.sessionFile !== 'string') continue
    const location = parseLocator(chat.sessionFile)
    const file = location.path.replace(/\\/g, '/')
    const index = file.lastIndexOf(sessions)
    if (index > 0 && !file.slice(index).split('/').includes('..')) {
      previous.add(formatLocator({ ...location, path: file.slice(0, index) }))
    }
  }
  for (const skill of skills) {
    if (typeof skill.path !== 'string') continue
    const old: string = skill.path
    if (!files || isRuntimeLocator(old) || storeReference(root, old) !== old) continue
    const base = agentForSkillTarget(skill.targetId)?.skills?.baseSegments.join('/') ?? PROJECT_AGENT_DIR + '/skills'
    const normalized = old.replace(/\\/g, '/')
    const index = normalized.lastIndexOf('/' + base + '/')
    if (index < 1) continue
    const candidate = normalized.slice(index + 1)
    if (candidate.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':'))) continue
    const host = root.startsWith('/') ? path.posix : path.win32
    const target = host.join(root, candidate)
    if (files.canonical) {
      const base = await files.canonical(root)
      const actual = await files.canonical(target).catch(() => null)
      if (!actual || storeReference(base, actual) === actual) continue
    }
    if (await readOptional(files, target) !== null) {
      previous.add(normalized.slice(0, index))
      skill.path = candidate
    }
  }
  const relative = (value: string) => {
    const saved = storeReference(root, value)
    if (saved !== value) return saved
    if (previous.size === 1) return storeReference([...previous][0], value)
    if ([...previous].some(base => storeReference(base, value) !== value)) unresolved++
    return value
  }
  for (const chat of chats) {
    if (typeof chat.sessionFile === 'string') {
      chat.sessionFile = relative(chat.sessionFile)
    }
    for (const link of [chat.quickSubject, chat.quickOutcome?.made]) {
      if (link?.kind !== 'file' || typeof link.id !== 'string') continue
      const id = relative(link.id)
      if (id !== link.id) link.id = './' + id
    }
  }
  for (const skill of skills) {
    if (typeof skill.path === 'string') skill.path = relative(skill.path)
  }
  for (const source of rowsOf(parsed.get('sources/registry.json'))) {
    delete source.bookmark
    if (source.relativePath) delete source.fileId
    if (typeof source.path !== 'string') continue
    const local = relative(source.path)
    if (local === source.path) continue
    source.relativePath = local
    delete source.path
    delete source.fileId
  }
  for (const name of ['boards/registry.json', 'maps/registry.json', 'artifacts/registry.json'] as const) {
    for (const item of rowsOf(Object.values(parsed.get(name) ?? {}))) {
      if (typeof item.path === 'string') item.path = relative(item.path).replace(/\\/g, '/')
    }
  }
  const session = parsed.get('session.json')
  const appearance = parsed.get('workspace-config.json')?.appearance
  if (typeof appearance?.backgroundImage === 'string') appearance.backgroundImage = relative(appearance.backgroundImage)
  for (const dock of session?.dockWindows ?? []) {
    for (const panel of Object.values<{ filePath?: string; cwd?: string }>(dock.panels ?? {})) {
      if (panel.filePath) panel.filePath = relative(panel.filePath)
      if (panel.cwd) panel.cwd = relative(panel.cwd)
    }
    for (const [id, cwd] of Object.entries<string>(dock.terminalCwds ?? {})) dock.terminalCwds[id] = relative(cwd)
  }
  const layout = parsed.get('workspace.json')
  for (const [id, panel] of Object.entries<{ workingDirectory?: string; worktreeId?: string }>(session?.panels ?? {})) {
    if (typeof panel.workingDirectory !== 'string') continue
    const dir = relative(panel.workingDirectory)
    if (!previous.size && dir === panel.workingDirectory && path.win32.isAbsolute(dir)) unresolved++
    if (!panel.worktreeId && dir !== panel.workingDirectory && layout?.panels?.[id]?.type === 'terminal') layout.panels[id].workingDirectory = dir
    panel.workingDirectory = dir
  }
  for (const panel of Object.values<ProjectPanelRef>(layout?.panels ?? {})) {
    if (typeof panel.filePath === 'string') panel.filePath = relative(panel.filePath)
    if (typeof panel.workingDirectory === 'string') panel.workingDirectory = relative(panel.workingDirectory)
    const results = panel.search?.results
    for (const item of [...(results?.hits ?? []), ...(results?.stats?.failures ?? [])]) {
      if (typeof item.path === 'string') item.path = relative(item.path)
    }
  }
  if (isPlainObject(layout?.mediaTranscripts)) {
    const entries = Object.entries(layout.mediaTranscripts).map(([media, transcript]) =>
      [relative(media), typeof transcript === 'string' ? relative(transcript) : transcript] as const)
    if (new Set(entries.map(([media]) => media)).size !== entries.length) throw new Error(englishT('main:workspaceFormat.invalid'))
    layout.mediaTranscripts = Object.fromEntries(entries)
  }
  for (const tree of session?.worktrees ?? []) if (typeof tree.path === 'string') tree.path = relative(tree.path)
  const changes = new Map<Target, string>()
  for (const [name, data] of parsed) {
    if (JSON.stringify(data) !== JSON.stringify(JSON.parse(originals.get(name)!))) changes.set(name, json(data))
  }
  return { changes, unresolved }
}

// Startup builds a snapshot before workspace registration. Apply the same
// conversion in memory, leaving disk writes to the trusted owning runtime.
export async function previewLegacyLayout(root: string, workspace: ProjectWorkspaceFile, session: import('../shared/types').ProjectSessionFile, chats: string | null, skills: string | null, files: Pick<FormatFiles, 'readFile' | 'canonical'>) {
  const inputs = new Map<Target, string>([['workspace.json', json(workspace)], ['session.json', json(session)]])
  if (chats) inputs.set('chats.json', chats)
  if (skills) inputs.set('skills.json', skills)
  const { changes } = await upgrade(root, inputs, files)
  const layout = changes.get('workspace.json')
  const state = changes.get('session.json')
  return { workspace: layout ? JSON.parse(layout) as ProjectWorkspaceFile : workspace, session: state ? JSON.parse(state) as typeof session : session }
}

/** The format file is the commit point. Only the owning runtime may upgrade. */
export function prepareWorkspaceFormat(files: FormatFiles, root: string, appVersion: string) {
  return locks.run(root, async () => {
    const join = root.startsWith('/') ? path.posix.join : path.win32.join
    const base = join(root, PROJECT_DIR)
    const at = (name: string) => join(base, name)
    const format = at('format.json')
    const originalFormat = await readOptional(files, format)
    const old = checkFormat(originalFormat)
    if (old?.formatVersion === current) return false
    const recovery = at('recovery/v1')
    const pending = join(recovery, 'pending.json')
    const digest = (value: string) => createHash('sha256').update(value).digest('hex')
    async function recover() {
      const interrupted = await readOptional(files, pending)
      if (interrupted === null) return
      const rows = JSON.parse(interrupted)
      if (!Array.isArray(rows)) throw new Error(englishT('main:workspaceFormat.invalid'))
      const restore = new Map<string, string>()
      for (const row of rows) {
        if (!targets.includes(row?.name)) throw new Error(englishT('main:workspaceFormat.invalid'))
        const original = await files.readFile(join(recovery, row.name))
        const present = await files.readFile(at(row.name))
        if (digest(original) !== row.before || (original !== present && digest(present) !== row.after)) {
          throw new Error(englishT('main:workspaceFormat.conflict', { recovery }))
        }
        if (original !== present) restore.set(row.name, original)
      }
      for (const [name, raw] of restore) await replaceText(files, at(name), raw)
      await files.remove(pending)
    }
    await recover()
    const originals = new Map<Target, string>()
    for (const name of targets) {
      const raw = await readOptional(files, at(name))
      if (raw !== null) originals.set(name, raw)
    }
    if (!originals.size && !old) {
      await files.mkdir(base)
      if (await readOptional(files, at('.gitignore')) === null) await replaceText(files, at('.gitignore'), portableIgnore)
      await replaceText(files, format, json(newFormat(appVersion)))
      return false
    }
    const { changes, unresolved } = await upgrade(root, originals, files)
    const backupText = async (name: string, original: string) => {
      const backup = join(recovery, name)
      await files.mkdir((root.startsWith('/') ? path.posix : path.win32).dirname(backup))
      await replaceText(files, backup, original)
      if (await files.readFile(backup) !== original) throw new Error(englishT('main:workspaceFormat.invalid'))
    }
    if (originalFormat !== null) {
      await files.mkdir(recovery)
      await backupText('format.json', originalFormat)
    }
    if (changes.size) {
      await files.mkdir(recovery)
      const rows = []
      for (const [name, data] of changes) {
        const original = originals.get(name)!
        await backupText(name, original)
        rows.push({ name, before: digest(original), after: digest(data) })
      }
      const journal = json(rows)
      await replaceText(files, pending, journal)
      if (await files.readFile(pending) !== journal) throw new Error(englishT('main:workspaceFormat.invalid'))
    }
    try {
      for (const [name, data] of changes) {
        if (await files.readFile(at(name)) !== originals.get(name)) throw new Error(englishT('main:workspaceFormat.conflict', { recovery }))
        await replaceText(files, at(name), data)
      }
      if (await readOptional(files, format) !== originalFormat) throw new Error(englishT('main:workspaceFormat.conflict', { recovery }))
      const step = { from: 1, to: current, appVersion, appliedAt: new Date().toISOString() }
      await replaceText(files, format, json({
        createdWith: null, createdAt: null, ...old, formatVersion: current, lastMigratedWith: appVersion,
        migrations: [...(old?.migrations ?? []), step],
      }))
    } catch (error) {
      if (changes.size) await recover()
      throw error
    }
    if (changes.size) await files.remove(pending).catch(() => {})
    return { version: current, unresolved, recovery: changes.size || originalFormat !== null ? recovery : undefined }
  })
}

export function offerIgnoreUpgrade(files: FormatFiles, root: string, choose: () => Promise<boolean | undefined>) {
  return locks.run(root, async () => {
    const join = root.startsWith('/') ? path.posix.join : path.win32.join
    const rules = join(root, PROJECT_DIR, '.gitignore')
    const decision = join(root, PROJECT_DIR, 'recovery', 'keep-ignore')
    if (await readOptional(files, rules) !== CATE_GITIGNORE_CONTENT || await readOptional(files, decision) !== null) return
    const adopt = await choose()
    if (adopt === undefined || await readOptional(files, rules) !== CATE_GITIGNORE_CONTENT) return
    await files.mkdir(join(root, PROJECT_DIR, 'recovery'))
    if (!adopt) return replaceText(files, decision, '1')
    await replaceText(files, join(root, PROJECT_DIR, 'recovery', 'previous.gitignore'), CATE_GITIGNORE_CONTENT)
    await replaceText(files, rules, portableIgnore)
  })
}
