import type {
  CheckedSkill,
  SkillsConfigFile,
  WorkspaceSkillsConfig,
} from './skills'
import { PROJECT_AGENT_DIR } from './brandFolders'
import { APP_AGENT_TARGET_ID } from './agents'
import { bundledSkillName } from './bundledNames'

export const workspaceSkillsConfig = (): WorkspaceSkillsConfig => ({
  folders: [],
  off: [],
  globalOff: [],
  availableTo: {},
  catalog: [],
})
export const emptySkillsConfig = (): SkillsConfigFile => ({
  version: 1,
  global: { folders: [], off: [], catalog: [] },
  workspaces: {},
})

/** Browser-safe host path normalization; remote paths are always POSIX. */
export function skillPath(value: string, base: string, home = ''): string {
  let p = value.replace(/\\/g, '/')
  if (p === '~' || p.startsWith('~/')) p = home.replace(/\\/g, '/') + p.slice(1)
  if (!/^(\/|[A-Za-z]:\/)/.test(p)) p = base.replace(/\\/g, '/') + '/' + p
  const prefix = /^[A-Za-z]:/.exec(p)?.[0] ?? ''
  const parts: string[] = []
  for (const part of p.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return prefix + '/' + parts.join('/')
}
export function skillKey(file: string, root: string): string {
  const full = skillPath(file, root)
  const base = skillPath(root, '')
  return full.startsWith(base + '/') ? full.slice(base.length + 1) : full
}
export interface ResolveSkillsInput {
  config: SkillsConfigFile
  workspace?: string
  checkout?: string
  home: string
  remote?: boolean
  generated?: string[]
}
export function resolveSkills({
  config,
  workspace,
  checkout,
  home,
  remote,
  generated = [],
}: ResolveSkillsInput): string[] {
  const ws = workspace
    ? (config.workspaces[workspace] ?? workspaceSkillsConfig())
    : workspaceSkillsConfig()
  const global = remote ? emptySkillsConfig().global : config.global
  const required = checkout
    ? skillPath(`${PROJECT_AGENT_DIR}/skills/${bundledSkillName('cli')}`, checkout)
    : ''
  const positive = [
    ...(checkout
      ? [
          required,
          skillPath('.agents/skills', checkout),
          skillPath(`${PROJECT_AGENT_DIR}/skills`, checkout),
          ...ws.folders.map((f) => skillPath(f, checkout, home)),
        ]
      : []),
    skillPath('.agents/skills', home),
    ...global.folders.map((f) => skillPath(f, home, home)),
  ]
  const negative = [
    ...(checkout ? ws.off.map((f) => skillPath(f, checkout, home)) : []),
    ...global.off.map((f) => skillPath(f, home, home)),
    ...(checkout ? ws.globalOff.map((f) => skillPath(f, home, home)) : []),
    ...(checkout
      ? Object.entries(ws.availableTo)
          .filter(([, targets]) => !targets.includes(APP_AGENT_TARGET_ID))
          .map(([f]) => skillPath(f, checkout, home))
      : []),
    ...(checkout ? generated.map((f) => skillPath(f, checkout, home)) : []),
  ].filter((f) => !required || (f !== required && f !== required + '/SKILL.md'))
  return [...new Set(positive), ...[...new Set(negative)].map((f) => '-' + f)]
}

/** Reflects precedence immediately while a new pi check is in flight. Input order is loader order. */
export function skillWinners(skills: CheckedSkill[]): CheckedSkill[] {
  const winners = new Map<string, CheckedSkill>()
  return skills.map((skill) => {
    const row: CheckedSkill = { ...skill, overriddenBy: undefined }
    if (
      !row.enabled ||
      (row.availableTo && !row.availableTo.includes(APP_AGENT_TARGET_ID)) ||
      row.problems.some((p) => p.severity === 'error')
    )
      return row
    const winner = winners.get(row.name)
    if (winner)
      row.overriddenBy = { filePath: winner.filePath, scope: winner.scope }
    else winners.set(row.name, row)
    return row
  })
}
