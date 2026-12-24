import { englishT } from './i18n'
import { FILE_EXCLUSIONS } from './types'
import { AGENT_INTEGRATIONS } from './agents'
import { PROJECT_DIR } from './brandFolders'
import type { AgentHookConfig } from './agentHookModes'
import { isKnownSkillTarget, type WorkspaceSkillsConfig } from './skills'

export interface WorkspaceConfigFile {
  version: 1
  appearance?: { gridStyle?: 'dots' | 'lines' | 'none'; backgroundImage?: string; backgroundImageOpacity?: number }
  skills?: Partial<WorkspaceSkillsConfig>
  externalTools?: { off: string[] }
  files?: { excluded?: string[] }
  voice?: { keepLog?: boolean }
  /** Whether agents may search this workspace's past chats. */
  chats?: { agentSearch?: boolean }
  terminalAgents?: { status?: AgentHookConfig; teachCateCommand?: boolean }
  worktrees?: { links?: string[] }
}
export interface ResolvedWorkspaceConfig {
  version: 1
  appearance: Required<NonNullable<WorkspaceConfigFile['appearance']>>
  skills: WorkspaceSkillsConfig
  externalTools: { off: string[] }
  files: { excluded: string[] }
  voice: { keepLog: boolean }
  chats: { agentSearch: boolean }
  terminalAgents: { status: AgentHookConfig; teachCateCommand: boolean }
  worktrees: { links: string[] }
}
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const strings = (v: unknown): string[] => Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string' && !!s))] : []
export function validExclusion(name: string): boolean {
  return !!name.trim() && name === name.trim() && !/[/\\*?[\]{}()!]/.test(name) && name !== '.' && name !== '..'
}
export function worktreeLinkError(value: string): 'absolute' | 'escape' | 'reserved' | null {
  if (/^[/\\~]|^[a-z]:/i.test(value)) return 'absolute'
  const parts = value.split(/[/\\]/)
  if (parts.includes('..')) return 'escape'
  if (parts[0]?.toLowerCase() === '.git' || parts[0]?.toLowerCase() === PROJECT_DIR.toLowerCase()) return 'reserved'
  return null
}
export type WorktreeLinkProblem = NonNullable<ReturnType<typeof worktreeLinkError>> | 'duplicate'
/** The message the Worktrees screen shows for each refused entry. */
export const WORKTREE_LINK_MESSAGES = {
  absolute: 'workspaceConfig:worktrees.absolute',
  escape: 'workspaceConfig:worktrees.escape',
  reserved: 'workspaceConfig:worktrees.reserved',
  duplicate: 'workspaceConfig:worktrees.duplicate',
} as const satisfies Record<WorktreeLinkProblem, string>
/** Checks a typed worktree link against the current list. A trailing slash is trimmed;
 *  an empty entry returns null and is ignored. */
export function checkWorktreeLinkEntry(
  draft: string,
  existing: readonly string[],
): { name: string; problem: WorktreeLinkProblem | null } | null {
  const name = draft.trim().replace(/[/\\]+$/, '')
  if (!name) return null
  return { name, problem: worktreeLinkError(name) ?? (existing.includes(name) ? 'duplicate' : null) }
}
/** Deliberately selects known fields: a project's file cannot grant permissions. */
export function normalizeWorkspaceConfig(value: unknown): WorkspaceConfigFile {
  const raw = object(value)
  if (raw.version !== 1) throw new Error(englishT('workspaceConfig:configFormat.unsupportedVersion'))
  const result: WorkspaceConfigFile = { version: 1 }
  const a = object(raw.appearance)
  if (raw.appearance) {
    result.appearance = {}
    if (a.gridStyle === 'dots' || a.gridStyle === 'lines' || a.gridStyle === 'none') result.appearance.gridStyle = a.gridStyle
    if (typeof a.backgroundImage === 'string') result.appearance.backgroundImage = a.backgroundImage
    if (
      typeof a.backgroundImageOpacity === 'number' && Number.isFinite(a.backgroundImageOpacity)
      && a.backgroundImageOpacity >= 0 && a.backgroundImageOpacity <= 1
    ) {
      result.appearance.backgroundImageOpacity = a.backgroundImageOpacity
    }
  }
  if (raw.files) {
    const f = object(raw.files)
    result.files = Array.isArray(f.excluded) ? { excluded: strings(f.excluded).filter(validExclusion) } : {}
  }
  const v = object(raw.voice)
  if (typeof v.keepLog === 'boolean') result.voice = { keepLog: v.keepLog }
  const c = object(raw.chats)
  if (typeof c.agentSearch === 'boolean') result.chats = { agentSearch: c.agentSearch }
  const t = object(raw.terminalAgents)
  if (raw.terminalAgents) {
    const status: AgentHookConfig = {}
    const source = object(t.status)
    for (const agent of AGENT_INTEGRATIONS) {
      const mode = source[agent.id]
      if ('command' in agent && (mode === 'auto' || mode === 'on' || mode === 'off')) status[agent.id] = mode
    }
    result.terminalAgents = { status, ...(typeof t.teachCateCommand === 'boolean' ? { teachCateCommand: t.teachCateCommand } : {}) }
  }
  if (raw.worktrees) {
    const w = object(raw.worktrees)
    result.worktrees = Array.isArray(w.links) ? { links: strings(w.links).map(s => s.replace(/[/\\]+$/, '')).filter(s => !!s && !worktreeLinkError(s)) } : {}
  }
  if (raw.externalTools) {
    result.externalTools = { off: strings(object(raw.externalTools).off) }
  }
  if (raw.skills) {
    const s = object(raw.skills)
    result.skills = {
      folders: strings(s.folders), off: strings(s.off), globalOff: strings(s.globalOff),
      catalog: Array.isArray(s.catalog) ? s.catalog.flatMap(record => {
        const r = object(record), source = object(r.source)
        return typeof r.skillId === 'string' && typeof r.name === 'string' && typeof source.repo === 'string' && typeof source.ref === 'string' && typeof source.path === 'string'
          ? [{ skillId: r.skillId, name: r.name, source: { repo: source.repo, ref: source.ref, path: source.path } }] : []
      }) : [],
      availableTo: Object.fromEntries(Object.entries(object(s.availableTo)).flatMap(([key, targets]) => {
        const valid = strings(targets).filter(isKnownSkillTarget)
        return valid.length ? [[key, valid]] : []
      })),
    }
  }
  return result
}
export function resolveWorkspaceConfig(file: WorkspaceConfigFile): ResolvedWorkspaceConfig {
  const config = normalizeWorkspaceConfig(file)
  return {
    version: 1,
    appearance: { gridStyle: 'lines', backgroundImage: '', backgroundImageOpacity: 0.4, ...config.appearance },
    skills: { folders: [], off: [], globalOff: [], catalog: [], availableTo: {}, ...config.skills },
    externalTools: { off: [], ...config.externalTools },
    files: { excluded: [...FILE_EXCLUSIONS], ...config.files },
    voice: { keepLog: true, ...config.voice },
    chats: { agentSearch: true, ...config.chats },
    terminalAgents: { status: {}, teachCateCommand: true, ...config.terminalAgents },
    worktrees: { links: [], ...config.worktrees },
  }
}
export type WorkspaceConfigChange = {
  [K in Exclude<keyof ResolvedWorkspaceConfig, 'version'>]: { section: K; value: Partial<ResolvedWorkspaceConfig[K]> }
}[Exclude<keyof ResolvedWorkspaceConfig, 'version'>]
export interface WorkspaceConfigSnapshot {
  config: ResolvedWorkspaceConfig
  editable: boolean
  reason?: 'disconnected' | 'missing-folder' | 'no-folder'
  corruptBackup?: string
  corruptKeepingValues?: boolean
}

export interface WorkspaceAboutSnapshot { text: string; also: string[]; override?: string; home?: string }
