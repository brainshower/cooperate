import { broadcastToAll } from '../../main/windowRegistry'
import { SKILLS_CONFIG_CHANGED } from '../../shared/ipc-channels'
import { notifySkillsAdded } from './skillsChanges'
import {
  getWorkspaceConfig,
  saveWorkspaceConfig,
  serializeWorkspaceConfig,
  subscribeWorkspaceConfig,
} from '../../main/workspaceConfigStore'
import { MessageError } from '../../shared/i18n/messageError'
import { createJsonStateFile } from '../../main/jsonStateFile'
import {
  isKnownSkillTarget,
  type CatalogRecord,
  type SkillsConfigFile,
  type SkillsMutation,
  type SkillsScope,
} from '../../shared/skills'
import {
  emptySkillsConfig,
  skillKey,
  skillPath,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import { parseLocator } from '../../shared/runtimeLocator'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.filter((s): s is string => typeof s === 'string' && !!s),
        ),
      ]
    : []
function catalog(value: unknown): CatalogRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (r): r is CatalogRecord =>
          !!r &&
          typeof r.skillId === 'string' &&
          typeof r.name === 'string' &&
          typeof r.source?.repo === 'string' &&
          typeof r.source?.ref === 'string' &&
          typeof r.source?.path === 'string',
      )
    : []
}
export function normalizeSkillsConfig(value: unknown): SkillsConfigFile {
  const result = emptySkillsConfig()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  const raw = value as Partial<SkillsConfigFile>
  if (raw.version !== 1) return result
  result.global = {
    folders: strings(raw.global?.folders),
    off: strings(raw.global?.off),
    catalog: catalog(raw.global?.catalog),
  }
  return result
}
type GlobalFile = Pick<SkillsConfigFile, 'version' | 'global'>
const store = createJsonStateFile<GlobalFile>({
  filename: 'skills-config.json',
  defaults: { version: 1, global: emptySkillsConfig().global },
  normalize: value => { const normalized = normalizeSkillsConfig(value); return { version: 1, global: normalized.global } },
})
let initialized = false
/** Start external-edit notifications explicitly with the skills service. */
export function initializeSkillsConfig(): void {
  if (initialized) return
  initialized = true
  store.startWatching(() => {
    broadcastToAll(SKILLS_CONFIG_CHANGED)
    notifySkillsAdded({ scope: 'global', cwd: '' })
  })
  const previousSkills = new Map<string, string>()
  const defaultSkills = JSON.stringify(resolveWorkspaceConfig({ version: 1 }).skills)
  subscribeWorkspaceConfig((root, config) => {
    const next = JSON.stringify(config.skills)
    const previous = previousSkills.get(root) ?? defaultSkills
    previousSkills.set(root, next)
    if (previous !== next) notifySkillsAdded({ scope: 'workspace', cwd: root })
  })
}
export function getSkillsConfig(root?: string): SkillsConfigFile {
  const config: SkillsConfigFile = { ...structuredClone(store.get()), workspaces: {} }
  if (root) config.workspaces[root] = getWorkspaceConfig(root).skills
  return config
}
/** Writes one workspace's Skills section over a fresh read of its other sections.
 *  Callers must already hold that workspace's write queue. */
function writeWorkspaceSkills(root: string, skills: SkillsConfigFile['workspaces'][string]) {
  return saveWorkspaceConfig(root, { ...getWorkspaceConfig(root), skills })
}
function writeGlobalSkills(global: SkillsConfigFile['global']): void {
  if (JSON.stringify(store.get().global) === JSON.stringify(global)) return
  store.setSync({ version: 1, global })
  broadcastToAll(SKILLS_CONFIG_CHANGED)
}
export async function saveSkillsConfig(config: SkillsConfigFile): Promise<void> {
  for (const [root, skills] of Object.entries(config.workspaces)) {
    await serializeWorkspaceConfig(root, () => writeWorkspaceSkills(root, skills))
  }
  writeGlobalSkills(config.global)
}
/** Global Skills edits share one queue; each workspace's edits use that workspace's queue. */
const GLOBAL_SKILLS_QUEUE = 'skills-config:global'
/**
 * Reads, changes and writes one scope's Skills settings as a single queued step, so two
 * changes sent at once can't both start from the same old value and drop one of them.
 * A workspace change writes only that workspace's Skills section; a global change writes
 * only the global file.
 */
export function updateSkillsConfig(
  scope: SkillsScope,
  change: (config: SkillsConfigFile) => SkillsConfigFile,
): Promise<SkillsConfigFile> {
  const workspace = scope.scope === 'workspace' ? scope.cwd : undefined
  return serializeWorkspaceConfig(workspace ?? GLOBAL_SKILLS_QUEUE, async () => {
    const next = change(structuredClone(getSkillsConfig(scope.cwd)))
    if (workspace) {
      const skills = next.workspaces[workspace]
      if (skills) await writeWorkspaceSkills(workspace, skills)
    } else writeGlobalSkills(next.global)
    return next
  })
}

export function changeSkillsConfig(
  config: SkillsConfigFile,
  scope: SkillsScope,
  mutation: SkillsMutation,
  home: string,
  globalSkill = false,
): SkillsConfigFile {
  const next = structuredClone(config)
  const root = parseLocator(scope.cwd).path
  const target =
    scope.scope === 'global'
      ? next.global
      : (next.workspaces[scope.cwd] ??= workspaceSkillsConfig())
  if (mutation.type === 'add-folder' || mutation.type === 'remove-folder') {
    const absolute = skillPath(mutation.folder, root || home, home)
    const builtins =
      scope.scope === 'global'
        ? [skillPath('.agents/skills', home)]
        : [
            skillPath('.agents/skills', root),
            skillPath(`${PROJECT_AGENT_DIR}/skills`, root),
          ]
    const key = scope.scope === 'global' ? absolute : skillKey(absolute, root)
    if (mutation.type === 'remove-folder')
      target.folders = target.folders.filter((f) => f !== key)
    else if (!builtins.includes(absolute) && !target.folders.includes(key))
      target.folders.push(key)
  } else if (mutation.type === 'switch') {
    const key =
      scope.scope === 'global' || globalSkill
        ? mutation.filePath
        : skillKey(mutation.filePath, root)
    const off =
      globalSkill && scope.scope === 'workspace'
        ? next.workspaces[scope.cwd].globalOff
        : target.off
    if (mutation.enabled)
      off.splice(0, off.length, ...off.filter((f) => f !== key))
    else if (!off.includes(key)) off.push(key)
  } else if (mutation.type === 'available' && scope.scope === 'workspace') {
    const valid = [...new Set(mutation.targets)].filter(isKnownSkillTarget)
    if (!valid.length)
      throw new MessageError({ key: 'settings:ai.skills.errors.lastAgent' }, 'last-agent')
    next.workspaces[scope.cwd].availableTo[skillKey(mutation.filePath, root)] =
      valid
  }
  return next
}
