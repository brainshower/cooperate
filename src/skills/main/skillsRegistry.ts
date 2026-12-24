// =============================================================================
// Skills registry — the searchable catalog the panel queries.
//
// The catalog is hidden (Requirements G1, src/shared/skillsCatalogSwitch.ts):
// there is no curated index any more (the upstream project's was removed and
// is never fetched), so the catalog is the live crawl of user-added source
// repos only. The code stays for a possible catalog of this fork's own.
// =============================================================================

import { applyBrandTokens } from '../../shared/brand'
import log from '../../main/logger'
import { listSkillsInRepo, rawText } from './githubCrawl'
import { listSources, getToken } from './skillSources'
import type { SkillEntry } from '../../shared/skills'
import { bundledFilesForEntry } from './bundledSkills'

const USER_TTL_MS = 10 * 60 * 1000

let userCache: { at: number; entries: SkillEntry[] } | null = null

async function loadUserLive(): Promise<SkillEntry[]> {
  if (userCache && Date.now() - userCache.at < USER_TTL_MS) return userCache.entries
  const sources = listSources()
  const token = getToken()
  const all: SkillEntry[] = []
  for (const src of sources) {
    try {
      all.push(...(await listSkillsInRepo(src, token)))
    } catch (err) {
      log.warn('[skills] live crawl failed for %s: %O', src.repo, err)
    }
  }
  userCache = { at: Date.now(), entries: all }
  return all
}

function dedupeKey(e: SkillEntry): string {
  return `${e.source.repo.toLowerCase()}#${e.source.path}`
}

/** Live user repos, deduped by repo and path. */
export async function getMergedIndex(): Promise<SkillEntry[]> {
  const user = await loadUserLive()
  const seen = new Set<string>()
  const out: SkillEntry[] = []
  for (const e of user) {
    const k = dedupeKey(e)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(e)
  }
  return out
}

export function refresh(): void {
  userCache = null
}

/** Fetch a skill's SKILL.md body for the detail preview (on demand). */
export async function getPreview(entry: SkillEntry): Promise<string> {
  const bundled = (await bundledFilesForEntry(entry))?.find((f) => f.relPath === 'SKILL.md')?.text
  if (bundled) return bundled // already brand-filled
  const ref = entry.source.ref || 'main'
  const path = entry.source.path ? `${entry.source.path.replace(/\/+$/, '')}/SKILL.md` : 'SKILL.md'
  const text = await rawText(entry.source.repo, ref, path, getToken())
  return entry.firstParty ? applyBrandTokens(text) : text
}
