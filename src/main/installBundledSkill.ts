// =============================================================================
// installBundledSkill — copy a first-party skill bundled at skills/<name>/ into
// ~/.claude/skills/<name>/ on first launch, where Claude Code discovers it.
// <name> is the registry's skill prefix followed by the skill's slug.
//
// Source lives in our tree at skills/<name>/ (committed) and is packaged into
// resources via electron-builder.cjs `extraResources`, so we resolve the dev
// path (app.getAppPath()) first and fall back to process.resourcesPath.
//
// Copy-if-missing never overwrites a user's edited copy — existing files are
// silently skipped, new ones are added. The bundled text names the product with
// brand tokens ({{brand.name}}), filled as each file is copied out.
// =============================================================================

import fs from 'fs'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import log from './logger'
import { applyBrandTokens } from '../shared/brand'
import { bundledSkillName } from '../shared/bundledNames'

/** Source dir of the bundled skill. Dev path (src/ on disk) first, then the
 *  production extraResources copy. */
function sourceDir(skillName: string): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'resources', 'skills', skillName),
    path.join(process.resourcesPath ?? '', 'skills', skillName),
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

/** Copy a skill folder, filling brand tokens, without touching existing files.
 *  Skill bundles are text (SKILL.md + optional companions). */
async function copyMissing(src: string, dest: string): Promise<void> {
  await fsp.mkdir(dest, { recursive: true })
  for (const entry of await fsp.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyMissing(from, to)
    } else if (entry.isFile()) {
      try {
        await fsp.writeFile(to, applyBrandTokens(await fsp.readFile(from, 'utf8')), { flag: 'wx' })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
  }
}

const installed = new Set<string>()

/** Idempotent per skill. Call once at app-ready with the skill's slug (`theme`). */
export async function installBundledSkill(slug: string): Promise<void> {
  const skillName = bundledSkillName(slug)
  if (installed.has(skillName)) return
  installed.add(skillName)
  try {
    const src = sourceDir(skillName)
    if (!src) {
      log.warn('[installBundledSkill] source dir not found — %s skill not installed', skillName)
      return
    }
    const dest = path.join(os.homedir(), '.claude', 'skills', skillName)
    await copyMissing(src, dest)
    log.info('[installBundledSkill] installed %s', dest)
  } catch (err) {
    log.warn('[installBundledSkill] install of %s failed: %O', skillName, err)
  }
}
