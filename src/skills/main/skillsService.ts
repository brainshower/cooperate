import { MessageError } from '../../shared/i18n/messageError'
import { seedCateCliSkill } from './seedWorkspaceCliSkill'
import { notifySkillsAdded } from './skillsChanges'
import { generatedExclusions, reconcileGenerated } from './skillsGenerated'
import { app } from 'electron'
import path from 'node:path'
import { runtimes } from '../../main/runtime/runtimeManager'
import { withFileAccess } from '../../main/runtime/withFileAccess'
import { parseLocator, formatLocator } from '../../shared/runtimeLocator'
import {
  SKILL_TARGETS,
  type SkillsScope,
  type SkillsMutation,
  type SkillsSnapshot,
  type SkillEntry,
  type CheckedSkill,
  type SkillTargetId,
} from '../../shared/skills'
import {
  skillPath,
  skillKey,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import {
  getSkillsConfig,
  updateSkillsConfig,
  changeSkillsConfig,
} from './skillsConfig'
import { checkSkills } from './skillsCheck'
import { installSkillsSetting } from '../../agent/main/installSkillsSetting'
import { toolDirSegment } from './targets'
import { addCatalogSkill } from './skillsCatalog'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'
import { bundledSkillName } from '../../shared/bundledNames'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'

const snapshots = new Map<string, SkillsSnapshot>()
const queues = new Map<string, Promise<unknown>>()
const keyFor = (scope: SkillsScope): string =>
  scope.scope === 'global' ? `global:${scope.cwd}` : scope.cwd
export function serializeSkills<T>(
  scope: SkillsScope,
  work: () => Promise<T>,
): Promise<T> {
  const key = 'config'
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(work)
  queues.set(key, next)
  void next
    .finally(() => {
      if (queues.get(key) === next) queues.delete(key)
    })
    .catch(() => {})
  return next
}
export async function skillsContext(scope: SkillsScope) {
  const locator =
    scope.scope === 'global'
      ? {
          runtimeId: 'local',
          path: path.join(app.getPath('userData'), 'skills-check'),
        }
      : parseLocator(scope.cwd)
  if (!locator.path) throw new MessageError({ key: 'settings:ai.skills.errors.noFolder' }, 'no-folder')
  const runtime = runtimes.resolve(locator.runtimeId)
  const home =
    process.env.CATE_E2E === '1' &&
    process.env.CATE_E2E_SKILLS_HOME &&
    locator.runtimeId === 'local'
      ? process.env.CATE_E2E_SKILLS_HOME
      : await runtime.file.homeDirectory!()
  const config = getSkillsConfig(scope.cwd)
  const ws = config.workspaces[scope.cwd] ?? workspaceSkillsConfig()
  // Configured folders are an explicit user choice. The grant is only for the
  // skill service's own runtime scope; renderer file access still uses file grants.
  const folders =
    scope.scope === 'global'
      ? [skillPath('.agents/skills', home), ...config.global.folders]
      : [
          locator.path,
          ...ws.folders.map((f) => skillPath(f, locator.path, home)),
          skillPath('.agents/skills', home),
          ...(locator.runtimeId === 'local' ? config.global.folders : []),
        ]
  for (const folder of folders) await runtime.addAllowedRoot(folder, runtime.id)
  if (scope.scope === 'global') {
    await runtime.addAllowedRoot(locator.path, runtime.id)
    await runtime.file.mkdir(locator.path)
  }
  return {
    runtime,
    cwd: locator.path,
    home,
    config,
    remote: locator.runtimeId !== 'local',
  }
}
export async function readSkillsSnapshot(
  scope: SkillsScope,
): Promise<SkillsSnapshot> {
  return (
    snapshots.get(keyFor(scope)) ?? {
      config: getSkillsConfig(scope.cwd),
      result: null,
      home: '',
      agents: [],
    }
  )
}
export async function rescanSkills(
  scope: SkillsScope,
): Promise<SkillsSnapshot> {
  const old = await readSkillsSnapshot(scope)
  try {
    const context = await skillsContext(scope)
    const { runtime, cwd, home, config, remote } = context
    if (scope.scope === 'workspace') await seedCateCliSkill(scope.cwd)
    const generated =
      scope.scope === 'workspace' ? await generatedExclusions(runtime, cwd) : []
    if (scope.scope === 'workspace')
      await installSkillsSetting(runtime, cwd, scope.cwd, config, generated)
    const result = await checkSkills(runtime, {
      config,
      cwd,
      home,
      remote,
      workspace: scope.scope === 'workspace' ? scope.cwd : undefined,
      generated,
    })
    const agents: SkillsSnapshot['agents'] = []
    if (scope.scope === 'workspace')
      for (const target of SKILL_TARGETS) {
        if (target.id === APP_AGENT_TARGET_ID) continue
        try {
          if (
            (await runtime.file.stat(skillPath(toolDirSegment(target.id), cwd)))
              .isDirectory
          )
            agents.push(target.id)
        } catch {
          /* unused */
        }
      }
    if (result.ok && scope.scope === 'workspace') {
      await reconcileGenerated(
        runtime,
        cwd,
        result.skills,
        config.workspaces[scope.cwd] ?? workspaceSkillsConfig(),
        agents,
      )
      await installSkillsSetting(
        runtime,
        cwd,
        scope.cwd,
        config,
        await generatedExclusions(runtime, cwd),
      )
    }
    if (result.ok && scope.scope === 'global' && scope.cwd) {
      const selected = parseLocator(scope.cwd)
      try {
        const source = runtimes.resolve(selected.runtimeId)
        const sourceRuntime = scope.workspaceId ? withFileAccess(source, {scopeId: scope.workspaceId}) : source
        const file = skillPath(
          `${PROJECT_AGENT_DIR}/skills/${bundledSkillName('cli')}/SKILL.md`,
          selected.path,
        )
        const content = await sourceRuntime.file.readFile(file)
        const description = /^description:\s*(.+)$/m.exec(content)?.[1] ?? ''
        result.skills.push({
          name: bundledSkillName('cli'),
          description,
          filePath: file,
          scope: 'required',
          folder: file.slice(0, -9),
          enabled: true,
          loaded: true,
          manualOnly: false,
          fromCatalog: false,
          problems: [],
        })
      } catch {
        /* no seeded copy */
      }
    }
    if (result.ok) {
      const {installedExtensionSkills} = await import('../../main/extensions/extensionSkills')
      result.skills.push(...await installedExtensionSkills())
    }
    const snapshot = { config, result, home, agents }
    if (result.ok) snapshots.set(keyFor(scope), snapshot)
    return snapshot
  } catch (error) {
    return {
      ...old,
      config: getSkillsConfig(scope.cwd),
      result: {
        ok: false,
        reason:
          parseLocator(scope.cwd).runtimeId !== 'local' &&
          scope.scope === 'workspace'
            ? 'unreachable'
            : 'failed',
        message: String(error),
      },
    }
  }
}
export async function checkedSkill(
  scope: SkillsScope,
  filePath: string,
): Promise<CheckedSkill> {
  const snapshot = snapshots.get(keyFor(scope))
  const skill = snapshot?.result?.ok
    ? snapshot.result.skills.find((s) => s.filePath === filePath)
    : undefined
  if (!skill)
    throw new MessageError({ key: 'settings:ai.skills.errors.fileNotChecked' }, 'file-not-checked')
  return skill
}
export async function mutateSkills(
  scope: SkillsScope,
  mutation: SkillsMutation,
): Promise<SkillsSnapshot> {
  const { home } = await skillsContext(scope)
  let globalSkill = false
  if (mutation.type === 'switch' || mutation.type === 'available') {
    const skill = await checkedSkill(scope, mutation.filePath)
    if (skill.scope === 'required' || skill.scope === 'extension')
      throw new MessageError({ key: 'settings:ai.skills.errors.requiredLocked' }, 'required-locked')
    globalSkill = skill.scope === 'global'
    if (
      mutation.type === 'available' &&
      skill.filePath.startsWith(
        skillPath('.agents/skills', parseLocator(scope.cwd).path) + '/',
      ) &&
      !mutation.targets.includes('pi-native') &&
      (await readSkillsSnapshot(scope)).agents.includes('pi-native')
    )
      throw new MessageError({ key: 'settings:ai.skills.availableTo.piDirect' }, 'pi-reads-folder')
    if (
      mutation.type === 'available' &&
      (globalSkill || scope.scope === 'global')
    )
      throw new MessageError({ key: 'main:skills.globalAppOnly' }, 'global-app-only')
    if (
      mutation.type === 'switch' &&
      mutation.enabled &&
      globalSkill &&
      skill.globallyEnabled === false &&
      scope.scope === 'workspace'
    )
      throw new MessageError({ key: 'settings:ai.skills.errors.offGlobally' }, 'off-globally')
  } else if (
    mutation.type === 'add-folder' &&
    parseLocator(scope.cwd).runtimeId !== 'local' &&
    scope.scope === 'workspace' &&
    !mutation.folder.startsWith('/')
  )
    throw new MessageError({ key: 'settings:ai.skills.errors.absolutePath' }, 'absolute-path')
  // Read the detected agents before taking the write queue, so the queued step never waits.
  const agents = mutation.type === 'available' ? (await readSkillsSnapshot(scope)).agents : []
  await updateSkillsConfig(scope, (config) => {
    const next = changeSkillsConfig(config, scope, mutation, home, globalSkill)
    if (
      mutation.type === 'available' &&
      [APP_AGENT_TARGET_ID, ...agents].every((id) => mutation.targets.includes(id as SkillTargetId))
    )
      delete next.workspaces[scope.cwd].availableTo[
        skillKey(mutation.filePath, parseLocator(scope.cwd).path)
      ]
    return next
  })
  const snapshot = await rescanSkills(scope)
  notifySkillsAdded(scope)
  return snapshot
}
export async function catalogSkill(
  scope: SkillsScope,
  entry: SkillEntry,
  update = false,
): Promise<SkillsSnapshot> {
  const { runtime, cwd, home } = await skillsContext(scope)
  await addCatalogSkill(scope, entry, runtime, cwd, home, update)
  const result = await rescanSkills(scope)
  if (!update) notifySkillsAdded(scope)
  return result
}
export async function readCheckedFile(
  scope: SkillsScope,
  filePath: string,
  windowId?: number,
): Promise<{ content: string; locator: string }> {
  const skill = await checkedSkill(scope, filePath)
  if (skill.scope === 'extension') {
    const {readFile} = await import('node:fs/promises')
    return {content:await readFile(skill.filePath,'utf8'),locator:skill.filePath}
  }
  const { runtime } =
    skill.scope === 'required' && scope.scope === 'global'
      ? { runtime: runtimes.resolve(parseLocator(scope.cwd).runtimeId) }
      : await skillsContext(scope)
  if (windowId !== undefined) await runtime.grantFileAccess(filePath, windowId)
  return {
    content: await runtime.file.readFile(filePath),
    locator: formatLocator({ runtimeId: runtime.id, path: filePath }),
  }
}
