import { withFileAccess, type WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
// =============================================================================
// seedCateCliSkill — auto-install bundled skills (cate-cli, cate-research) into a workspace
// through the SAME path the skills modal uses (writeSkillToWorkspace), so it is
// per-target, runtime-aware (local AND remote hosts) and tracked in
// <ws>/.cooperate/skills.json like any other install.
//
// Policy, evaluated whenever a workspace and its runtime are both present:
// at workspace open (createWorkspace), when a folder is attached to a workspace
// (updateWorkspace), and when a runtime (re)connects (replayAllowedRoots) — the
// last one is what makes remote workspaces behave like local ones, since their
// runtime connects only after create/attach.
//   - gated by teachCateCommand in Workspace Configuration → Terminal agents;
//   - `cate-agent` is always seeded — it is Cate's own agent and `.cooperate/` is
//     already Cate-managed;
//   - every other target (one per agent CLI that declares `skills` in
//     src/shared/agents.ts — claude-code, codex, cursor, grok, opencode,
//     pi-native) is seeded only when its tool dir (`.claude`, `.agents`, …)
//     already exists in the workspace, so repos don't grow dot-dirs for agents
//     nobody uses there. A tool dir created later is picked up on a subsequent
//     open. The loop is over SKILL_TARGETS, so a newly declared agent target is
//     seeded with no change here.
//   - a `seeded` marker in skills.json carries the CONTENT HASH of the bundle
//     it wrote (`<skillId>:<target>@<hash>`). When a newer app ships a changed
//     bundle, a copy still matching its marker's hash (unedited) is refreshed
//     in place — a stale doc actively misleads every agent that loads it. A
//     copy that no longer matches (user-edited) is never overwritten, and a
//     user uninstall (manifest entry gone, marker kept) sticks across versions.
//     Pre-hash markers can't distinguish an edit from an old bundle; they get
//     one migration refresh, then carry hashes like everything else.
//
// Files come from the app bundle (skills/cate-cli, shipped via extraResources)
// — not GitHub — so seeding works offline and always matches the app version.
// =============================================================================

import { getWorkspaceConfig } from '../../main/workspaceConfigStore'
import crypto from 'crypto'
import log from '../../main/logger'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../../main/runtime/runtimeManager'
import { hostJoin } from '../../agent/main/codingDir'
import type { Runtime } from '../../main/runtime/types'
import { SKILL_TARGETS, slugifySkillName, type SkillTargetId } from '../../shared/skills'
import { MessageError } from '../../shared/i18n/messageError'
import { targetInfo, toolDirSegment } from './targets'
import { ensureSkillName } from './frontmatter'
import { bundledSkillDir, readBundledFiles } from './bundledSkills'
import { readManifest, readSeededMarkers, setSeededMarker, writeSkillToWorkspace, readWorkspaceSkillFiles } from './skillsInstaller'
import type { SkillFile } from './githubCrawl'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'
import { bundledSkillId, bundledSkillName } from '../../shared/bundledNames'
import { SEEDED_SKILL_SLUGS } from './seededSkills'

interface BundledSkill {
  /** The catalog id of this skill (the same id a catalog install records), so a modal install
   *  and a seeded install are the same skill to the manifest. */
  id: string
  name: string
  /** Targets to seed. Omitted = every target (cate-agent always, others once
   *  their tool dir exists). */
  targets?: readonly SkillTargetId[]
}

/** Bundled skills to seed into workspaces.
 *  - cate-cli documents the `cate` CLI, which any agent with a shell can use.
 *  - cate-research calls the built-in agent's own tools (browser_*, board_*,
 *    spawn_agent, workspace_search), which external agent CLIs don't have.
 *  - cate-artifact calls the built-in agent's artifact_* tools, likewise.
 *  - cate-build-extension is the script for building an extension with the
 *    built-in agent's extension_* and data_* tools; its references and the
 *    reference extension (reference/) are seeded with it.
 *  - cate-design and cate-pptx (PPTX Presentations REQ-012) serve the built-in agent too.
 *  The slugs live in seededSkills.ts, which the agent journal also reads. */
const BUNDLED_SKILLS: BundledSkill[] = SEEDED_SKILL_SLUGS.map(slug => ({
  id: bundledSkillId(slug), name: bundledSkillName(slug),
  ...(slug !== 'cli' && { targets: [APP_AGENT_TARGET_ID] }),
}))

// Legacy constants for the reinstall API (Workspace Configuration → Terminal agents → Reinstall skill)
const SKILL_ID = bundledSkillId('cli')
const SKILL_NAME = bundledSkillName('cli')
const inFlightSeeds = new Map<string, Promise<void>>()

async function dirExists(runtime: Runtime, hostPath: string): Promise<boolean> {
  try {
    return (await runtime.file.stat(hostPath)).isDirectory
  } catch {
    return false
  }
}

/** What writeSkillToWorkspace would actually install for a target: single-file
 *  layouts keep only SKILL.md, and SKILL.md gets the same frontmatter-name
 *  normalization — so a hash of this compares byte-equal against a read-back of
 *  an unedited install. */
function expectedInstall(files: SkillFile[], targetId: SkillTargetId, skillName: string): SkillFile[] {
  const slug = slugifySkillName(skillName)
  const withName = (f: SkillFile): SkillFile =>
    f.relPath === 'SKILL.md' && f.text != null ? { relPath: f.relPath, text: ensureSkillName(f.text, slug) } : f
  if (targetInfo(targetId).layout !== 'folder') {
    const md = files.find((f) => f.relPath === 'SKILL.md')
    return md ? [withName(md)] : []
  }
  return files.map(withName)
}

/** Order-independent content hash of a skill install (short — it only has to
 *  distinguish bundle versions, not resist collisions). */
function hashFiles(files: SkillFile[]): string {
  const h = crypto.createHash('sha256')
  for (const f of [...files].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    h.update(f.relPath)
    h.update('\0')
    h.update(f.text ?? f.base64 ?? '')
    h.update('\0')
  }
  return h.digest('hex').slice(0, 12)
}

/** Seed the bundled cate-cli skill into a workspace. Best effort and NEVER
 *  rejects (safe to call fire-and-forget at workspace open) — a failed target
 *  is retried on the next open or runtime connect, since no marker is written
 *  for it. */
export async function seedCateCliSkill(cwd: string, access?: WorkspaceFileAccess): Promise<void> {
  const existing = inFlightSeeds.get(cwd)
  if (existing) return existing
  const pending = (async () => {
    try {
      await seed(cwd, access)
    } catch (err) {
      log.warn('[skills-seed] seeding %s failed for %s: %O', SKILL_NAME, cwd, err)
    }
  })()
  inFlightSeeds.set(cwd, pending)
  void pending.finally(() => {
    if (inFlightSeeds.get(cwd) === pending) inFlightSeeds.delete(cwd)
  })
  return pending
}

/** Explicit settings action: replace Cate-managed copies with the current
 * bundled skill. Unlike automatic seeding, this intentionally overwrites edits. */
export async function reinstallCateCliSkill(cwd: string, access: WorkspaceFileAccess | undefined): Promise<number> {
  const { runtimeId, path: hostCwd } = parseLocator(cwd)
  if (!hostCwd || !access?.scopeId) throw new MessageError({ key: 'workspaceConfig:terminalAgents.errors.noWorkspace' }, 'no-workspace')
  const runtime = withFileAccess(runtimes.resolve(runtimeId), access)
  const srcDir = bundledSkillDir(SKILL_NAME)
  if (!srcDir) throw new MessageError({ key: 'workspaceConfig:terminalAgents.errors.bundleMissing' }, 'bundle-missing')

  const bundled = await readBundledFiles(srcDir)
  const installed = await readManifest(runtime, runtimeId, hostCwd)
  let installedTargets = 0

  for (const target of SKILL_TARGETS) {
    const targetId = target.id
    const existing = installed.some((entry) => entry.skillId === SKILL_ID && entry.targetId === targetId)
    if (
      targetId !== APP_AGENT_TARGET_ID
      && !existing
      && !(await dirExists(runtime, hostJoin(runtimeId, hostCwd, toolDirSegment(targetId))))
    ) {
      continue
    }
    await writeSkillToWorkspace({
      skillId: SKILL_ID,
      name: SKILL_NAME,
      targetId,
      cwd,
      files: bundled,
      origin: 'local',
    }, access)
    const hash = hashFiles(expectedInstall(bundled, targetId, SKILL_NAME))
    await setSeededMarker(runtime, runtimeId, hostCwd, `${SKILL_ID}:${targetId}@${hash}`)
    installedTargets += 1
  }

  return installedTargets
}

async function seed(cwd: string, access?: WorkspaceFileAccess): Promise<void> {
  const { runtimeId, path: hostCwd } = parseLocator(cwd)
  if (!hostCwd) return

  let runtime: Runtime
  try {
    runtime = runtimes.resolve(runtimeId)
    if (access) runtime = withFileAccess(runtime, access)
  } catch {
    return // runtime not registered yet — the runtime-connect replay retries
  }

  const seeded = await readSeededMarkers(runtime, runtimeId, hostCwd)
  const installed = await readManifest(runtime, runtimeId, hostCwd)

  // Seed each bundled skill
  for (const skill of BUNDLED_SKILLS) {
    const srcDir = bundledSkillDir(skill.name)
    if (!srcDir) {
      log.warn('[skills-seed] bundled %s dir not found — skipping', skill.name)
      continue
    }

    const bundled = await readBundledFiles(srcDir)

    for (const target of SKILL_TARGETS) {
      const targetId = target.id
      if (targetId !== APP_AGENT_TARGET_ID && !getWorkspaceConfig(cwd).terminalAgents.teachCateCommand) continue
      if (skill.targets && !skill.targets.includes(targetId)) continue
      const base = `${skill.id}:${targetId}`
      const marker = seeded.find((m) => m === base || m.startsWith(`${base}@`))
      const expectedHash = hashFiles(expectedInstall(bundled, targetId, skill.name))
      const versioned = `${base}@${expectedHash}`
      if (marker === versioned) continue // seeded and current — the common case

      const entry = installed.find((m) => m.skillId === skill.id && m.targetId === targetId)
      const write = async (): Promise<void> => {
        await writeSkillToWorkspace({ skillId: skill.id, name: skill.name, targetId, cwd, files: bundled, origin: 'local' }, access)
        log.info('[skills-seed] seeded %s for %s in %s', skill.name, targetId, hostCwd)
      }

      if (marker !== undefined) {
        // Seeded before, by an older bundle — this pass is only about refreshing.
        if (!entry) {
          // The user uninstalled it; that sticks. Move the marker forward so this
          // (and every later) version stops re-checking.
          await setSeededMarker(runtime, runtimeId, hostCwd, versioned)
          continue
        }
        const installedHash = hashFiles(await readWorkspaceSkillFiles(runtime, runtimeId, hostCwd, targetId, entry.name))
        if (installedHash !== expectedHash) {
          const priorHash = marker.includes('@') ? marker.slice(base.length + 1) : null
          if (priorHash !== null && installedHash !== priorHash) {
            // Edited since the last seed — the user's copy wins. Keep the old
            // marker so the next pass re-checks (a revert to the seeded bytes
            // starts refreshing again).
            continue
          }
          // An unedited copy of an older bundle — or a pre-hash install we can't
          // tell apart from an edit, where refreshing wins: a stale doc actively
          // misleads every agent that loads it.
          await write()
        }
        await setSeededMarker(runtime, runtimeId, hostCwd, versioned)
        continue
      }

      // Never seeded here: cate-agent always, other targets only once their tool
      // dir exists (a dir created later is picked up on a subsequent open).
      if (
        targetId !== APP_AGENT_TARGET_ID &&
        !(await dirExists(runtime, hostJoin(runtimeId, hostCwd, toolDirSegment(targetId))))
      ) {
        continue
      }
      // Already installed (e.g. manually via the modal before seeding existed):
      // don't rewrite over possible user edits — just record the marker.
      if (!entry) await write()
      await setSeededMarker(runtime, runtimeId, hostCwd, versioned)
    }
  }
}
