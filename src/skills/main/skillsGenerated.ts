import { englishText, t, type MessageRef, englishT } from '../../shared/i18n'
import path from 'node:path'
import type { Runtime } from '../../main/runtime/types'
import {
  isKnownSkillTarget,
  slugifySkillName,
  type CheckedSkill,
  type SkillTargetId,
  type WorkspaceSkillsConfig,
} from '../../shared/skills'
import { skillKey } from '../../shared/skillsResolve'
import { hostJoin } from '../../agent/main/codingDir'
import { skillsRootDirs } from './targets'
import {
  readDirectory,
  readInstalledBundle,
  materializeBundle,
  hashBundle,
} from './skillsMirror'
import { readManifest, readSeededMarkers } from './skillsInstaller'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'
import { bundledSkillId, bundledSkillName } from '../../shared/bundledNames'

interface GeneratedCopy {
  targetId: SkillTargetId
  name: string
  canonicalKey: string
  contentHash: string
  rootIndex: number
}
const manifestPath = (runtime: Runtime, cwd: string) =>
  hostJoin(runtime.id, cwd, PROJECT_DIR, 'skills-generated.json')
export async function readGeneratedCopies(
  runtime: Runtime,
  cwd: string,
): Promise<GeneratedCopy[]> {
  try {
    const value = JSON.parse(
      await runtime.file.readFile(manifestPath(runtime, cwd)),
    )
    if (value.version !== 1 || !Array.isArray(value.copies)) return []
    return value.copies.filter(
      (r: GeneratedCopy) =>
        r &&
        isKnownSkillTarget(r.targetId) &&
        r.targetId !== APP_AGENT_TARGET_ID &&
        typeof r.name === 'string' &&
        slugifySkillName(r.name) === r.name &&
        typeof r.canonicalKey === 'string' &&
        typeof r.contentHash === 'string' &&
        Number.isInteger(r.rootIndex) &&
        r.rootIndex >= 0 &&
        r.rootIndex < skillsRootDirs(r.targetId, runtime.id, cwd).length,
    )
  } catch {
    return []
  }
}
export async function generatedExclusions(
  runtime: Runtime,
  cwd: string,
): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readGeneratedCopies(runtime, cwd)) {
    try {
      const current = await readInstalledBundle(
        runtime,
        runtime.id,
        cwd,
        entry,
        skillsRootDirs(entry.targetId, runtime.id, cwd)[entry.rootIndex],
      )
      if (current?.contentHash === entry.contentHash)
        result.push(
          skillKey(
            current.path +
              (current.files.length && current.path.endsWith('.md')
                ? ''
                : '/SKILL.md'),
            cwd,
          ),
        )
    } catch {
      /* unknown ownership never grants write access */
    }
  }
  // Seeding owns these independently. Exclude the seeded terminal copy from
  // Cate discovery even when edited; never alter it here.
  const seeded = await readSeededMarkers(runtime, runtime.id, cwd)
  for (const entry of await readManifest(runtime, runtime.id, cwd))
    if (
      entry.targetId !== APP_AGENT_TARGET_ID &&
      entry.skillId === bundledSkillId('cli') &&
      seeded.some((s) => s.startsWith(`${bundledSkillId('cli')}:${entry.targetId}`))
    ) {
      for (const root of skillsRootDirs(entry.targetId, runtime.id, cwd))
        result.push(
          skillKey(hostJoin(runtime.id, root, bundledSkillName('cli'), 'SKILL.md'), cwd),
        )
    }
  return [...new Set(result)]
}
export async function reconcileGenerated(
  runtime: Runtime,
  cwd: string,
  skills: CheckedSkill[],
  config: WorkspaceSkillsConfig,
  agents: SkillTargetId[],
): Promise<void> {
  const old = await readGeneratedCopies(runtime, cwd)
  const next: GeneratedCopy[] = []
  const desired = new Map<
    string,
    { row: CheckedSkill; entry: GeneratedCopy; root: string }
  >()
  const key = (e: GeneratedCopy) => `${e.targetId}:${e.rootIndex}:${e.name}`
  for (const row of skills) {
    if (
      row.scope !== 'workspace' ||
      !row.enabled ||
      row.problems.some((p) => p.severity === 'error')
    )
      continue
    const canonicalKey = skillKey(row.filePath, cwd)
    for (const targetId of agents) {
      if (
        config.availableTo[canonicalKey] &&
        !config.availableTo[canonicalKey].includes(targetId)
      )
        continue
      for (const [rootIndex, root] of skillsRootDirs(
        targetId,
        runtime.id,
        cwd,
      ).entries()) {
        const name = slugifySkillName(row.name)
        if (
          path.posix.dirname(row.filePath) === hostJoin(runtime.id, root, name)
        )
          continue
        const entry = {
          targetId,
          name,
          canonicalKey,
          contentHash: '',
          rootIndex,
        }
        if (!desired.has(key(entry)))
          desired.set(key(entry), { row, entry, root })
      }
    }
  }
  for (const prior of old) {
    if (desired.has(key(prior))) continue
    try {
      const current = await readInstalledBundle(
        runtime,
        runtime.id,
        cwd,
        prior,
        skillsRootDirs(prior.targetId, runtime.id, cwd)[prior.rootIndex],
      )
      if (current?.contentHash === prior.contentHash)
        await runtime.file.remove(current.path)
    } catch {
      next.push(prior)
    } // retry a failed cleanup at the next check
  }
  for (const { row, entry, root } of desired.values()) {
    const agent = await import('../../shared/skills').then(
      (m) => m.getSkillTarget(entry.targetId).label,
    )
    const prior = old.find((p) => key(p) === key(entry))
    try {
      const current = await readInstalledBundle(
        runtime,
        runtime.id,
        cwd,
        entry,
        root,
      )
      if (current && (!prior || current.contentHash !== prior.contentHash)) {
        row.problems.push({
          kind: 'agent-has-own',
          severity: 'warning',
          text: t('main:skills.agentHasOwn', { agent, skill: row.name }),
        })
        continue
      }
      const files =
        path.posix.basename(row.filePath) === 'SKILL.md'
          ? await readDirectory(
              runtime,
              runtime.id,
              path.posix.dirname(row.filePath),
            )
          : [
              {
                relPath: 'SKILL.md',
                bytes: await runtime.file.readBinary(row.filePath),
              },
            ]
      entry.contentHash = hashBundle(files)
      if (current?.contentHash !== entry.contentHash) {
        const copied = await materializeBundle(
          runtime,
          runtime.id,
          cwd,
          entry,
          files,
          !!current,
          root,
        )
        if (!copied) throw new Error(englishT('settings:generatedSkills.destinationExists'))
      }
      next.push(entry)
    } catch {
      if (prior) next.push(prior)
      const messageRef: MessageRef = { key: 'settings:ai.skills.problems.copyFailed', params: { agent } }
      row.problems.push({
        kind: 'copy-failed',
        severity: 'warning',
        text: englishText(messageRef),
        messageRef,
        action: 'retry',
      })
    }
  }
  await runtime.file.mkdir(hostJoin(runtime.id, cwd, PROJECT_DIR))
  await runtime.file.writeFile(
    manifestPath(runtime, cwd),
    JSON.stringify({ version: 1, copies: next }, null, 2) + '\n',
  )
  // Existing worktree sync continues to own propagation. Only our prefixed
  // manifest rows are changed; installed and seeded rows remain untouched.
  const file = hostJoin(runtime.id, cwd, PROJECT_DIR, 'skills.json')
  let manifest: { skills: unknown[]; [key: string]: unknown } = { skills: [] }
  try {
    manifest = JSON.parse(await runtime.file.readFile(file))
    if (!Array.isArray(manifest.skills)) throw new Error(englishT('settings:generatedSkills.invalidManifest'))
  } catch (error) {
    if (!/ENOENT|not found|no such file/i.test(String(error))) throw error
  }
  const retained = manifest.skills.filter(
    (s) =>
      !(
        typeof s === 'object' &&
        s &&
        'skillId' in s &&
        String(s.skillId).startsWith('generated:')
      ),
  )
  const rows = next
    .filter((e) => e.rootIndex === 0)
    .map((e) => ({
      skillId: `generated:${e.canonicalKey}`,
      name: e.name,
      targetId: e.targetId,
      path: hostJoin(
        runtime.id,
        skillsRootDirs(e.targetId, runtime.id, cwd)[0],
        e.name,
        'SKILL.md',
      ),
      origin: 'local',
    }))
  await runtime.file.writeFile(
    file,
    JSON.stringify({ ...manifest, skills: [...retained, ...rows] }, null, 2) +
      '\n',
  )
}
