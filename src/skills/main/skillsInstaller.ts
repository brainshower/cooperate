import { englishT } from '../../shared/i18n'
import { withFileAccess, type WorkspaceFileAccess } from '../../main/runtime/withFileAccess'
// =============================================================================
// Skill install engine — writes a skill into a workspace's per-target dir via
// the runtime (local AND remote), and tracks installs in <ws>/.cooperate/skills.json.
//
// Shared file/manifest primitives for seeding and worktree mirroring.
// Catalog fetch/cache/update behavior lives in skillsCatalog.ts.
// =============================================================================

import { resolveReference, storeReference } from '../../shared/workspaceReference'
import { parseLocator, formatLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../../main/runtime/runtimeManager'
import { hostJoin } from '../../agent/main/codingDir'
import type { Runtime } from '../../main/runtime/types'
import { skillsRootDir, skillsRootDirs, targetInfo } from './targets'
import { ensureSkillName } from './frontmatter'
import {
  isKnownSkillTarget, slugifySkillName,
  type InstalledSkill, type SkillTargetId,
} from '../../shared/skills'
import { type SkillFile } from './githubCrawl'
import { skillPathSegments } from './skillPath'
import { PROJECT_DIR } from '../../shared/brandFolders'

// ---------------------------------------------------------------------------
// Manifest (<workspace>/.cooperate/skills.json)
// ---------------------------------------------------------------------------

interface SkillsManifest {
  skills: InstalledSkill[]
  /** Auto-seed markers ("<skillId>:<targetId>@<contentHash>"; older manifests
   *  carry hash-less "<skillId>:<targetId>" markers). The hash records WHICH
   *  bundle version was seeded, so a newer app can refresh an unedited copy
   *  while a user uninstall still sticks and a user-edited copy is never
   *  overwritten (see seedCateCliSkill for the policy). */
  seeded?: string[]
}

function manifestPath(runtimeId: string, hostCwd: string): string {
  return hostJoin(runtimeId, hostCwd, PROJECT_DIR, 'skills.json')
}

async function readManifestData(runtime: Runtime, runtimeId: string, hostCwd: string): Promise<SkillsManifest> {
  try {
    const raw = await runtime.file.readFile(manifestPath(runtimeId, hostCwd))
    const parsed = JSON.parse(raw) as SkillsManifest
    return {
      // Rows for targets this Cate no longer supports (e.g. `antigravity`,
      // dropped with its agent) are filtered out on the way in: they would
      // otherwise render as a phantom agent in the skills tree, and reaching
      // targetInfo/skillsRootDir with one THROWS — which used to break
      // installing any skill that had a stale row for the same skillId. The
      // next manifest write persists the pruned list, so this self-heals.
      // Only the tracking row goes; files already on disk are left alone.
      skills: Array.isArray(parsed.skills)
        ? parsed.skills.filter((s) => isKnownSkillTarget(s?.targetId)).map(s => ({
          ...s, path: resolveReference(formatLocator({ runtimeId, path: hostCwd }), s.path) ?? '',
        }))
        : [],
      seeded: Array.isArray(parsed.seeded) ? parsed.seeded.filter((s) => typeof s === 'string') : [],
    }
  } catch {
    return { skills: [], seeded: [] }
  }
}

export async function readManifest(runtime: Runtime, runtimeId: string, hostCwd: string): Promise<InstalledSkill[]> {
  return (await readManifestData(runtime, runtimeId, hostCwd)).skills
}

async function writeManifest(runtime: Runtime, runtimeId: string, hostCwd: string, manifest: SkillsManifest): Promise<void> {
  await runtime.file.mkdir(hostJoin(runtimeId, hostCwd, PROJECT_DIR))
  // Omit an empty seeded list so pre-seeding manifests round-trip unchanged.
  const out: SkillsManifest = manifest.seeded?.length ? manifest : { skills: manifest.skills }
  await runtime.file.writeFile(manifestPath(runtimeId, hostCwd), `${JSON.stringify({
    ...out, skills: out.skills.map(s => ({ ...s, path: storeReference(formatLocator({ runtimeId, path: hostCwd }), s.path) })),
  }, null, 2)}\n`)
}

/** Seed markers for this workspace (see SkillsManifest.seeded). */
export async function readSeededMarkers(runtime: Runtime, runtimeId: string, hostCwd: string): Promise<string[]> {
  return (await readManifestData(runtime, runtimeId, hostCwd)).seeded ?? []
}

/** Record that a bundled skill was seeded for a target in this workspace,
 *  replacing any earlier marker for the same skill+target (the part before the
 *  optional `@<hash>` version suffix). */
export async function setSeededMarker(runtime: Runtime, runtimeId: string, hostCwd: string, marker: string): Promise<void> {
  const base = marker.split('@')[0]
  const manifest = await readManifestData(runtime, runtimeId, hostCwd)
  if (manifest.seeded?.includes(marker)) return
  const seeded = (manifest.seeded ?? []).filter((m) => m !== base && !m.startsWith(`${base}@`))
  await writeManifest(runtime, runtimeId, hostCwd, { ...manifest, seeded: [...seeded, marker] })
}

// ---------------------------------------------------------------------------
// Write a skill into a workspace
// ---------------------------------------------------------------------------

export interface WriteSkillArgs {
  skillId: string
  name: string
  targetId: SkillTargetId
  cwd: string
  files: SkillFile[]
  origin: 'local'
}

export interface WriteSkillResult {
  installed: InstalledSkill
  warnings: string[]
}

/** Create every directory level from the (existing) workspace root down to
 *  `targetDir`. `runtime.file.mkdir` is recursive but its validation requires
 *  the IMMEDIATE parent to already exist, so we walk level by level — e.g. a
 *  fresh `.codex/skills` works even though `.codex` didn't exist yet. */
async function mkdirp(runtime: Runtime, runtimeId: string, hostCwd: string, targetDir: string): Promise<void> {
  if (!targetDir.startsWith(hostCwd)) {
    await runtime.file.mkdir(targetDir)
    return
  }
  const rel = targetDir.slice(hostCwd.length).replace(/^[/\\]+/, '')
  let cur = hostCwd
  for (const part of rel.split(/[/\\]+/).filter(Boolean)) {
    cur = hostJoin(runtimeId, cur, part)
    await runtime.file.mkdir(cur)
  }
}

async function writeFile(runtime: Runtime, hostPath: string, file: SkillFile, slug: string): Promise<void> {
  if (file.text != null) {
    const content = file.relPath === 'SKILL.md' ? ensureSkillName(file.text, slug) : file.text
    await runtime.file.writeFile(hostPath, content)
  } else if (file.base64 != null) {
    await runtime.file.writeBinary(hostPath, Buffer.from(file.base64, 'base64'))
  }
}

export async function writeSkillToWorkspace(args: WriteSkillArgs, access?: WorkspaceFileAccess): Promise<WriteSkillResult> {
  const { skillId, name, targetId, cwd, files, origin } = args
  const { runtimeId, path: hostCwd } = parseLocator(cwd)
  if (!hostCwd) throw new Error(englishT('settings:skillInstallation.workspaceMissing'))
  const runtime = access ? withFileAccess(runtimes.resolve(runtimeId), access) : runtimes.resolve(runtimeId)
  const info = targetInfo(targetId)
  const slug = slugifySkillName(name)
  const roots = skillsRootDirs(targetId, runtimeId, hostCwd)
  const root = roots[0]

  const warnings: string[] = []
  let installedHostPath: string

  if (info.layout === 'folder') {
    // Validate the complete bundle before creating directories or writing files,
    // so a malformed source cannot escape (or partially modify) the skill root.
    const bundle = files.map((file) => ({ file, segments: skillPathSegments(file.relPath) }))
    for (const destinationRoot of roots) {
      const dir = hostJoin(runtimeId, destinationRoot, slug)
      await mkdirp(runtime, runtimeId, hostCwd, dir)
      for (const { file: f, segments: segs } of bundle) {
        const target = hostJoin(runtimeId, dir, ...segs)
        if (segs.length > 1) {
          await mkdirp(runtime, runtimeId, hostCwd, hostJoin(runtimeId, dir, ...segs.slice(0, -1)))
        }
        await writeFile(runtime, target, f, slug)
      }
    }
    installedHostPath = hostJoin(runtimeId, root, slug, 'SKILL.md')
  } else {
    const skillMd = files.find((f) => f.relPath === 'SKILL.md')
    if (!skillMd?.text) throw new Error(englishT('settings:skillInstallation.missingSkillFile'))
    const extras = files.filter((f) => f.relPath !== 'SKILL.md')
    if (extras.length) {
      warnings.push(`${info.label} supports single-file skills only; ${extras.length} bundled file(s) were not installed.`)
    }
    for (const destinationRoot of roots) {
      await mkdirp(runtime, runtimeId, hostCwd, destinationRoot)
      await runtime.file.writeFile(
        hostJoin(runtimeId, destinationRoot, `${slug}.md`),
        ensureSkillName(skillMd.text, slug),
      )
    }
    installedHostPath = hostJoin(runtimeId, root, `${slug}.md`)
  }

  const installed: InstalledSkill = {
    skillId,
    name,
    targetId,
    path: formatLocator({ runtimeId, path: installedHostPath }),
    origin,
  }

  const manifest = await readManifestData(runtime, runtimeId, hostCwd)
  const next = manifest.skills.filter((m) => !(m.skillId === skillId && m.targetId === targetId))
  next.push(installed)
  await writeManifest(runtime, runtimeId, hostCwd, { ...manifest, skills: next })

  return { installed, warnings }
}

// ---------------------------------------------------------------------------
// Read an installed bundle for the seeder's content-hash comparison.
// ---------------------------------------------------------------------------

async function readDirRec(runtime: Runtime, runtimeId: string, dir: string, base = ''): Promise<SkillFile[]> {
  const out: SkillFile[] = []
  let nodes
  try { nodes = await runtime.file.readDir(dir) } catch { return out }
  for (const n of nodes) {
    const child = hostJoin(runtimeId, dir, n.name)
    const rel = base ? `${base}/${n.name}` : n.name
    if (n.isDirectory) {
      out.push(...(await readDirRec(runtime, runtimeId, child, rel)))
    } else {
      try { out.push({ relPath: rel, text: await runtime.file.readFile(child) }) } catch { /* skip */ }
    }
  }
  return out
}

export async function readWorkspaceSkillFiles(
  runtime: Runtime,
  runtimeId: string,
  hostCwd: string,
  targetId: SkillTargetId,
  name: string,
): Promise<SkillFile[]> {
  const info = targetInfo(targetId)
  const slug = slugifySkillName(name)
  const root = skillsRootDir(targetId, runtimeId, hostCwd)
  if (info.layout === 'folder') {
    return readDirRec(runtime, runtimeId, hostJoin(runtimeId, root, slug))
  }
  try {
    return [{ relPath: 'SKILL.md', text: await runtime.file.readFile(hostJoin(runtimeId, root, `${slug}.md`)) }]
  } catch {
    return []
  }
}
