import { englishT } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import { randomUUID } from 'node:crypto'
import type { Runtime } from '../../main/runtime/types'
import type { SkillEntry, SkillsScope } from '../../shared/skills'
import { slugifySkillName } from '../../shared/skills'
import { workspaceSkillsConfig } from '../../shared/skillsResolve'
import { getSkillsConfig, updateSkillsConfig } from './skillsConfig'
import { fetchSkillFiles } from './githubCrawl'
import { bundledFilesForEntry } from './bundledSkills'
import { getToken } from './skillSources'
import * as skillStore from './skillStore'
import { skillPathSegments } from './skillPath'
import { formatLocator } from '../../shared/runtimeLocator'
import { ensureSkillName } from './frontmatter'
import { hostJoin } from '../../agent/main/codingDir'
import { PROJECT_DIR, AGENT_DIR, PROJECT_AGENT_DIR } from '../../shared/brandFolders'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'

export async function addCatalogSkill(
  scope: SkillsScope,
  entry: SkillEntry,
  runtime: Runtime,
  cwd: string,
  home: string,
  update = false,
): Promise<void> {
  const config = getSkillsConfig(scope.cwd)
  const current =
    scope.scope === 'global'
      ? config.global
      : (config.workspaces[scope.cwd] ?? workspaceSkillsConfig())
  const slug = slugifySkillName(entry.name)
  const root =
    scope.scope === 'global'
      ? hostJoin(runtime.id, home, '.agents', 'skills')
      : hostJoin(runtime.id, cwd, PROJECT_DIR, AGENT_DIR, 'skills')
  const destination = hostJoin(runtime.id, root, slug)
  const prior = current.catalog.find(
    (r) => r.skillId === entry.id && slugifySkillName(r.name) === slug,
  )
  let exists = false
  try {
    await runtime.file.stat(destination)
    exists = true
  } catch (error) {
    if (!/ENOENT|not found|no such file/i.test(String(error))) throw error
  }
  if (exists && !prior)
    throw new MessageError({ key: 'main:skills.folderExists', params: { destination } }, 'folder-exists')
  if (update && !prior)
    throw new MessageError({ key: 'settings:ai.skills.errors.notFromCatalog' }, 'not-from-catalog')
  let files
  try {
    // First-party skills install from the app bundle (this build's version,
    // offline-safe, and present even before the skill exists upstream).
    files = (await bundledFilesForEntry(entry)) ?? (await fetchSkillFiles(entry.source, getToken()))
    if (!files.length) throw new Error(englishT('settings:skillCatalog.emptySource'))
  } catch (error) {
    if (update) throw error
    files = await skillStore.read(entry.id)
    if (!files?.length) throw error
  }
  for (const file of files) skillPathSegments(file.relPath)
  if (!files.some((f) => f.relPath === 'SKILL.md' && f.text))
    throw new Error(englishT('settings:skillCatalog.missingSkillFile'))
  await skillStore.cache(entry.id, files)
  await runtime.file.mkdir(root)
  // Stage the whole download before replacing a prior catalog copy.
  const stage = hostJoin(runtime.id, root, `.stage-${randomUUID()}`)
  const backup = hostJoin(runtime.id, root, `.backup-${randomUUID()}`)
  const manifestPath = hostJoin(runtime.id, cwd, PROJECT_DIR, 'skills.json')
  let manifestBefore: string | undefined
  if (scope.scope === 'workspace') {
    try {
      manifestBefore = await runtime.file.readFile(manifestPath)
    } catch (error) {
      if (!/ENOENT|not found|no such file/i.test(String(error))) throw error
    }
  }
  const manifest = manifestBefore ? JSON.parse(manifestBefore) : { skills: [] }
  if (!Array.isArray(manifest.skills)) throw new Error(englishT('settings:skillCatalog.invalidManifest'))
  let backedUp = false
  let installed = false
  let manifestChanged = false
  let committed = false
  try {
    await runtime.file.mkdir(stage)
    for (const file of files) {
      const segments = skillPathSegments(file.relPath)
      let dir = stage
      for (const part of segments.slice(0, -1)) {
        dir = hostJoin(runtime.id, dir, part)
        await runtime.file.mkdir(dir)
      }
      const dest = hostJoin(runtime.id, stage, ...segments)
      if (file.text != null)
        await runtime.file.writeFile(
          dest,
          file.relPath === 'SKILL.md'
            ? ensureSkillName(file.text, slug)
            : file.text,
        )
      else if (file.base64 != null)
        await runtime.file.writeBinary(dest, Buffer.from(file.base64, 'base64'))
    }
    if (exists) {
      await runtime.file.rename(destination, backup)
      backedUp = true
    }
    await runtime.file.rename(stage, destination)
    installed = true
    if (scope.scope === 'workspace') {
      manifest.skills = manifest.skills.filter(
        (row: { skillId: string; targetId: string }) =>
          !(row.skillId === entry.id && row.targetId === APP_AGENT_TARGET_ID),
      )
      manifest.skills.push({
        skillId: entry.id,
        name: entry.name,
        targetId: APP_AGENT_TARGET_ID,
        path: formatLocator({
          runtimeId: runtime.id,
          path: hostJoin(runtime.id, destination, 'SKILL.md'),
        }),
        origin: 'local',
      })
      manifestChanged = true
      await runtime.file.writeFile(
        manifestPath,
        JSON.stringify(manifest, null, 2) + '\n',
      )
    }
    const key =
      scope.scope === 'global'
        ? hostJoin(runtime.id, destination, 'SKILL.md')
        : `${PROJECT_AGENT_DIR}/skills/${slug}/SKILL.md`
    // Re-read the settings inside the write queue: the download above can take a while,
    // and another Skills change made meanwhile must not be lost.
    await updateSkillsConfig(scope, (fresh) => {
      const settings =
        scope.scope === 'global'
          ? fresh.global
          : (fresh.workspaces[scope.cwd] ??= workspaceSkillsConfig())
      settings.catalog = settings.catalog.filter((r) => r.skillId !== entry.id)
      settings.catalog.push({ skillId: entry.id, name: entry.name, source: entry.source })
      if (!update) {
        settings.off = settings.off.filter((f) => f !== key)
        if (scope.scope === 'workspace') delete fresh.workspaces[scope.cwd].availableTo[key]
      }
      return fresh
    })
    committed = true
  } catch (error) {
    if (installed) await runtime.file.remove(destination)
    if (backedUp) {
      await runtime.file.rename(backup, destination)
      backedUp = false
    }
    if (manifestChanged) {
      if (manifestBefore !== undefined)
        await runtime.file.writeFile(manifestPath, manifestBefore)
      else await runtime.file.remove(manifestPath)
    }
    throw error
  } finally {
    await runtime.file.remove(stage).catch(() => {})
    if (backedUp && committed) await runtime.file.remove(backup).catch(() => {})
  }
}
