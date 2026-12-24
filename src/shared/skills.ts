import { englishT } from './i18n'
import type { MessageRef } from './i18n'
// =============================================================================
// Cross-agent skills — shared types + the target table.
//
// Cate installs skills (the open Agent Skills standard: a `SKILL.md` folder with
// `name`/`description` frontmatter + optional scripts/references/assets) into
// several coding agents that share a project. Everything Cate writes lands in the
// opened workspace, Cate's userData cache, or ~/.agents/skills for an explicit
// Global catalog add. Terminal copies stay inside the workspace.
//
// This table is DERIVED from the canonical agent integration registry
// (src/shared/agents.ts): external CLIs and Cate's embedded agent each declare
// their skills dir + layout, and SKILL_TARGETS projects them.
//
// Skills are discovered from configured workspace and Global folders. Catalog
// adds write canonical files into the selected scope; generated terminal copies
// are tracked separately. Legacy Saved records/cache remain untouched on disk.
// =============================================================================

import { AGENT_INTEGRATIONS } from './agents'
import type { AGENT_DIR } from './brandFolders'

/** Stable, PERSISTED target ids (recorded per install in a workspace's
 *  `.cooperate/skills.json`) — renaming one orphans existing installs.
 *
 *  Every id belongs to an external or embedded agent integration declared in
 *  src/shared/agents.ts. A new target is added there; the only manual change
 *  here is widening this persisted union. The app's own agent's id is its
 *  folder name from the brand registry (APP_AGENT_TARGET_ID, REQ-003). */
export type SkillTargetId =
  | 'claude-code'
  | typeof AGENT_DIR
  | 'pi-native'
  | 'opencode'
  | 'codex'
  | 'cursor'
  | 'grok'

/** Where a skill lives in a source repo: the directory that contains its
 *  `SKILL.md` (path === '' means the repo root is the skill dir). */
export interface SkillSourceRef {
  /** "owner/name". */
  repo: string
  /** Branch / tag / sha. */
  ref: string
  /** Dir within the repo holding SKILL.md ('' = repo root). */
  path: string
}

/** One searchable catalog entry (from the curated index or a live user crawl). */
export interface SkillEntry {
  /** Stable id: `${sourceId}/${slug}`. */
  id: string
  name: string
  description: string
  tags: string[]
  format: 'skill-md'
  source: SkillSourceRef
  stars?: number
  updatedAt?: string
  provenance: 'curated' | 'user'
  sourceId: string
  /** True for Cate's own skills (from a `firstParty` source) — pinned to the top
   *  of the skills catalog. Absent for third-party entries. */
  firstParty?: boolean
}

/** A user-added repo to live-crawl (in addition to the curated index). */
export interface SkillSource {
  id: string
  /** "owner/name". */
  repo: string
  ref?: string
  path?: string
}

/** An install recorded in a workspace's `.cooperate/skills.json`. */
export interface InstalledSkill {
  skillId: string
  name: string
  targetId: SkillTargetId
  /** Locator path to the installed SKILL.md (or flat .md) — for display / open. */
  path: string
  /** Always `local` now — every workspace install is user-driven. */
  origin: 'local'
}

/** Presentation + layout metadata for one install target. For agent CLIs this
 *  is projected from AgentDef.skills (see SKILL_TARGETS). */
export interface SkillTargetInfo {
  id: SkillTargetId
  label: string
  /** `folder` = `<base>/<name>/SKILL.md` (+ bundled files); `flat` = `<base>/<name>.md`. */
  layout: 'folder' | 'flat'
  bundledResources: boolean
  /** The standard requires the frontmatter `name` to equal the dir name. We always
   *  satisfy this (dir = name = slug), so it's informational. */
  nameMatchesDir: boolean
  /** Path not yet fully verified against the tool's current docs. */
  beta?: boolean
}

/** Static target metadata, shared by main (path/write logic) and renderer (the
 *  install matrix). DERIVED from the agent integration registry — to add a
 *  target, declare `skills` on the integration in src/shared/agents.ts.
 *  Workspace-relative base dirs live in `src/skills/main/targets.ts`. */
export const SKILL_TARGETS: readonly SkillTargetInfo[] = [
  ...AGENT_INTEGRATIONS.flatMap((a) =>
    a.skills
      ? [{
          id: a.skills.targetId,
          label: a.skills.label ?? a.displayName,
          layout: a.skills.layout,
          bundledResources: a.skills.bundledResources,
          nameMatchesDir: a.skills.nameMatchesDir,
          ...(a.skills.beta ? { beta: true as const } : {}),
        }]
      : [],
  ),
]

const SKILL_TARGET_IDS: ReadonlySet<string> = new Set(SKILL_TARGETS.map((t) => t.id))

/** Whether a target id is still supported. Persisted data (a workspace's
 *  `.cooperate/skills.json`) can name a target from an older Cate — `antigravity`
 *  was a target until agent support for it was dropped — so anything read back
 *  from disk must be checked before it reaches code that assumes a live target
 *  (getSkillTarget throws, and skillsRootDir has no dir for it). */
export function isKnownSkillTarget(id: string): id is SkillTargetId {
  return SKILL_TARGET_IDS.has(id)
}

export function getSkillTarget(id: SkillTargetId): SkillTargetInfo {
  const t = SKILL_TARGETS.find((x) => x.id === id)
  if (!t) throw new Error(englishT('settings:skillsTarget.unknownTarget', { target: String(id) }))
  return t
}

/** Lowercase, hyphenated, regex-safe across every target (OpenCode is strictest:
 *  `^[a-z0-9]+(-[a-z0-9]+)*$`). Doubles as the dir name and the frontmatter name. */
export function slugifySkillName(name: string): string {
  const s = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
  return s || 'skill'
}

export interface CatalogRecord { skillId: string; name: string; source: SkillSourceRef }
export interface GlobalSkillsConfig { folders: string[]; off: string[]; catalog: CatalogRecord[] }
export interface WorkspaceSkillsConfig extends GlobalSkillsConfig {
  globalOff: string[]
  availableTo: Record<string, SkillTargetId[]>
}
export interface SkillsConfigFile {
  version: 1
  global: GlobalSkillsConfig
  workspaces: Record<string, WorkspaceSkillsConfig>
}
export interface SkillProblem {
  kind: 'no-description' | 'header-not-closed' | 'invalid-header' | 'unreadable' | 'name-invalid' | 'description-too-long' | 'agent-has-own' | 'copy-failed' | 'other'
  severity: 'error' | 'warning'
  text: string
  /** Set when the sentence is ours: the row shows this; `text` is its English. */
  messageRef?: MessageRef
  action?: 'edit' | 'retry'
}
export interface SkillDiagnostic {
  type: string
  message: string
  path?: string
  collision?: { winnerPath: string; loserPath: string; name: string; resourceType: string }
}
export interface CheckedSkill {
  name: string
  description: string
  filePath: string
  scope: 'workspace' | 'global' | 'required' | 'extension'
  extension?: {id:string;name:string;version:number}
  folder: string
  enabled: boolean
  loaded: boolean
  manualOnly: boolean
  overriddenBy?: { filePath: string; scope: CheckedSkill['scope'] }
  fromCatalog: boolean
  problems: SkillProblem[]
  /** Kept separately from a workspace override for From Global filtering. */
  globallyEnabled?: boolean
  /** A skill can remain available to terminal agents when Cate is unticked. */
  availableTo?: SkillTargetId[]
}
export type SkillsCheckResult =
  | { ok: true; skills: CheckedSkill[]; missingFolders: string[]; diagnostics?: SkillDiagnostic[] }
  | { ok: false; reason: 'unreachable' | 'failed'; message: string }
export interface SkillsScope { scope: 'workspace' | 'global'; cwd: string; workspaceId?: string }
export interface SkillsSnapshot {
  config: SkillsConfigFile
  result: SkillsCheckResult | null
  home: string
  agents: SkillTargetId[]
}
export type SkillsMutation =
  | { type: 'add-folder' | 'remove-folder'; folder: string }
  | { type: 'switch'; filePath: string; enabled: boolean }
  | { type: 'available'; filePath: string; targets: SkillTargetId[] }
export type SkillsReply<T = Record<string, never>> = { ok: true; value: T } | { ok: false; error: string; messageRef?: MessageRef }
