// =============================================================================
// bundledSkills — read the app's own (first-party) skills straight from the
// bundle: the repo skills/ dir in dev, the extraResources copy when packaged.
//
// Shared by the workspace seeder (seedCateCliSkill) and the catalog installer
// (skillsCatalog), so a first-party skill installed from the Skills modal is the
// same bytes the seeder writes — the version shipped with this app, available
// offline, and present even when the skill exists only in this build (not yet
// on the upstream GitHub repo the registry entry points at).
// =============================================================================

import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { app } from 'electron'
import { applyBrandTokens } from '../../shared/brand'
import type { SkillEntry } from '../../shared/skills'
import type { SkillFile } from './githubCrawl'

/** Source dir of a bundled skill: dev path (repo skills/ on disk) first, then
 *  the packaged extraResources copy — same resolution as installBundledSkill. */
export function bundledSkillDir(skillName: string): string | null {
  if (!skillName || skillName.includes('/') || skillName.includes('\\') || skillName.startsWith('.')) return null
  // `app` is undefined outside Electron (plain-node tests); treat as no bundle.
  const appPath = typeof app?.getAppPath === 'function' ? app.getAppPath() : null
  const candidates = [
    appPath ? path.join(appPath, 'resources', 'skills', skillName) : '',
    process.resourcesPath ? path.join(process.resourcesPath, 'skills', skillName) : '',
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

/** Read a bundled skill's files as SkillFile[]. Skill bundles are text
 *  (SKILL.md + optional companions) — read as UTF-8, with the brand tokens
 *  filled before anything is hashed or written. */
export async function readBundledFiles(dir: string, base = ''): Promise<SkillFile[]> {
  const out: SkillFile[] = []
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await readBundledFiles(abs, rel)))
    } else if (entry.isFile()) {
      out.push({ relPath: rel, text: applyBrandTokens(await fsp.readFile(abs, 'utf8')) })
    }
  }
  return out
}

/** Bundled files for a first-party catalog entry, or null when the entry is not
 *  first-party or this build doesn't ship it (then the caller fetches from the
 *  entry's source repo as usual). The bundle dir is the last segment of the
 *  entry's source path (`skills/cate-research` → `cate-research`). */
export async function bundledFilesForEntry(entry: SkillEntry): Promise<SkillFile[] | null> {
  if (!entry.firstParty) return null
  const dirName = (entry.source.path ?? '').replace(/\/+$/, '').split('/').pop() ?? ''
  const dir = bundledSkillDir(dirName)
  if (!dir) return null
  const files = await readBundledFiles(dir)
  return files.some((f) => f.relPath === 'SKILL.md' && f.text) ? files : null
}
