// =============================================================================
// Renamed-name matcher, shared by the brand lint rule (scripts/eslint-rules/
// no-hardcoded-brand.mjs) and the residue check (scripts/brand-residue-check.mjs).
//
// Builds one pattern per spelled-out renamed name (Requirements §7.1), from the
// registry's current values plus every old and new value in
// scripts/brand-renamed-values.json. A value counts as spelled out when it
// stands as a whole token, case-sensitive:
//   - not joined to a letter, digit, '_' or '-' on either side
//     ('cateAgent', 'catenate', 'cate-direct:' are other names);
//   - not followed by '.<word>' or ':<word>' (CLI↔app method names like
//     'cate.browser.open' and DOM event names like 'cate:drop' are internal
//     code names, Requirements §3.2), except a scheme's '://'.
// Prefix names are matched as the names they build: each bundled skill and
// add-on folder's slug behind every skill/add-on prefix, every env variable
// behind the env prefix, and the extension URL parameters.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs'

const REPO = new URL('../', import.meta.url)
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const PREFIX_KEYS = new Set(['skillPrefix', 'addonPrefix', 'envPrefix', 'extensionParamPrefix'])

export function readRenamedValues() {
  return JSON.parse(readFileSync(new URL('scripts/brand-renamed-values.json', REPO), 'utf8'))
}

export function readPinned() {
  return JSON.parse(readFileSync(new URL('resources/brand/brand.json', REPO), 'utf8')).pinned
}

function folderNames(relative) {
  try {
    return readdirSync(new URL(relative, REPO), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch { return [] }
}

/** Slugs of the bundled skills and add-ons, whatever prefix their folders carry now. */
export function bundledSlugs(prefixes) {
  const strip = (name) => {
    const prefix = [...prefixes].sort((a, b) => b.length - a.length).find((candidate) => name.startsWith(candidate))
    return prefix ? name.slice(prefix.length) : null
  }
  const slugs = new Set()
  for (const name of [...folderNames('resources/skills/'), ...folderNames('src/agent/extensions/')]) {
    const slug = strip(name)
    if (slug) slugs.add(slug)
  }
  return [...slugs].sort()
}

const tokenPattern = (body) => new RegExp(`(?<![\\w-])${body}(?![\\w-]|[.:](?!//)\\w)`, 'g')

/**
 * Every renamed name as `{ word, key, pattern }` (pattern has the g flag).
 * `pinnedSets`: registry `pinned` objects to draw values from (defaults to the
 * current registry plus the old and new columns).
 */
export function renamedNamePatterns(pinnedSets, excludeValues = []) {
  const renamed = readRenamedValues()
  const sets = pinnedSets ?? [readPinned(), renamed.old, renamed.new]
  const plain = new Set([...(renamed.plainWords ?? []), ...excludeValues])
  const byWord = new Map()
  const add = (word, key, pattern) => { if (!byWord.has(word)) byWord.set(word, { word, key, pattern }) }
  const prefixes = new Set(sets.flatMap((pinned) => [pinned.skillPrefix, pinned.addonPrefix]).filter(Boolean))
  const slugs = bundledSlugs(prefixes)
  for (const pinned of sets) {
    for (const [key, value] of Object.entries(pinned)) {
      if (typeof value !== 'string' || !value || plain.has(value)) continue
      // The theme suffix is always followed by '.json', which the token rule would read as a method name.
      if (key === 'themeFileSuffix') add(`${value}.json`, key, tokenPattern(escape(`${value}.json`)))
      if (!PREFIX_KEYS.has(key)) { add(value, key, tokenPattern(escape(value))); continue }
      if (key === 'envPrefix') add(`${value}*`, key, new RegExp(`(?<![\\w])${escape(value)}(?=[A-Z0-9])`, 'g'))
      else if (key === 'extensionParamPrefix') {
        for (const suffix of ['Ext', 'Ws', 'Panel']) add(`${value}${suffix}`, key, tokenPattern(escape(`${value}${suffix}`)))
      } else for (const slug of slugs) add(`${value}${slug}`, key, tokenPattern(escape(`${value}${slug}`)))
    }
  }
  return [...byWord.values()]
}

/** The first renamed name spelled out in `text`, after removing allowed spans. */
export function findRenamedName(text, patterns, allow = []) {
  const remaining = allow.reduce((value, pattern) => value.replace(pattern, ''), text)
  for (const entry of patterns) {
    entry.pattern.lastIndex = 0
    if (entry.pattern.test(remaining)) return entry
  }
  return null
}
