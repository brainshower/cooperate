// =============================================================================
// Every string in the namespaces the settings reorganisation rewrote must have a
// reader in the app code. When a row moves or is deleted, its old key has to go
// too; a leftover string with old wording is easy to reattach by mistake.
//
// A key counts as read when app code (tests excluded) names it:
//   - in full, quoted: 'settings:connections.title' (t calls, registry
//     labelKey / descriptionKey / keywordsKey, MessageRef { key: '…' });
//   - relative, quoted, in a file that names the namespace: <Trans ns="settings"
//     i18nKey="connections.bothSearchRich" />;
//   - through a template whose fixed parts match it:
//     `settings:connections.providerNames.${id}` reads every providerNames leaf.
// Plural forms (_one, _other, …) are one key.
// =============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const LOCALE_DIR = 'src/shared/i18n/locales/en'

// settings and workspaceConfig are the two screens' namespaces. agent, main and panels
// had strings moved in or out of them by the reorganisation (provider keys, the CLI
// refusals, the terminal notices).
const CHECKED_NAMESPACES = ['settings', 'workspaceConfig', 'agent', 'main', 'panels']

/** Key families whose names are put together at run time in a way no template shows.
 *  Each entry names the file and the code that builds the key, and the test checks
 *  that the code is still there. */
const BUILT_AT_RUN_TIME = [
  {
    // sectionKey() joins the namespace, 'sections' and the section id.
    prefix: 'settings:sections.',
    file: 'src/renderer/settings/settingsSections.ts',
    code: ":${intro ? 'intros' : 'sections'}.${key}",
  },
  {
    prefix: 'workspaceConfig:sections.',
    file: 'src/renderer/settings/settingsSections.ts',
    code: ":${intro ? 'intros' : 'sections'}.${key}",
  },
] as const

/** Keys read by build files outside src. */
const READ_OUTSIDE_SRC = [
  // The macOS microphone prompt text goes into Info.plist at packaging time.
  { key: 'main:permissions.microphone', file: 'electron-builder.cjs',
    code: 'strings.permissions.microphone' },
  // So does the macOS Local Network prompt text.
  { key: 'main:permissions.localNetwork', file: 'electron-builder.cjs',
    code: 'strings.permissions.localNetwork' },
] as const

const PLURAL_SUFFIX = /(?:_ordinal)?_(?:zero|one|two|few|many|other)$/

type Source = { file: string; text: string }

function leafKeys(value: unknown, trail: string[] = []): string[] {
  if (typeof value === 'string') return [trail.join('.').replace(PLURAL_SUFFIX, '')]
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([name, child]) => leafKeys(child, [...trail, name]))
}

function appSources(dir: string): Source[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return appSources(file)
    if (!/\.(?:ts|tsx|mts|js|mjs)$/.test(entry.name)) return []
    if (/\.(?:test|itest)\./.test(entry.name)) return []
    return [{ file, text: fs.readFileSync(file, 'utf8') }]
  })
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Splits a template body on its ${…} holes, keeping nested braces inside a hole. */
function templateParts(body: string): string[] {
  const parts = ['']
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '$' && body[i + 1] === '{') {
      let depth = 1
      i += 2
      while (i < body.length && depth > 0) {
        if (body[i] === '{') depth++
        if (body[i] === '}') depth--
        i++
      }
      i--
      parts.push('')
    } else {
      parts[parts.length - 1] += body[i]
    }
  }
  return parts
}

/** Patterns for keys a template can produce. A template must fix at least the first
 *  key segment (`settings:connections.${…}`); `settings:${…}` would match everything,
 *  so families like that belong in BUILT_AT_RUN_TIME. */
function templatePattern(parts: string[]): RegExp | null {
  if (parts.length < 2 || !/^[\w-]+\./.test(parts[0])) return null
  return new RegExp(`^${parts.map(escapeRegExp).join('.+')}$`)
}

type Readers = {
  quoted: Set<string>
  relative: Map<string, Set<string>>
  templates: Map<string, RegExp[]>
}

const QUOTED_KEY = /(['"`])([A-Za-z][\w.:-]*)\1/g
const TEMPLATE = /`([^`]*\$\{[^`]*)`/g

function collectReaders(sources: Source[], namespaces: string[]): Readers {
  const readers: Readers = { quoted: new Set(), relative: new Map(), templates: new Map() }
  for (const ns of namespaces) {
    readers.relative.set(ns, new Set())
    readers.templates.set(ns, [])
  }
  for (const { text } of sources) {
    const quoted = [...text.matchAll(QUOTED_KEY)].map((match) => match[2])
    quoted.forEach((token) => readers.quoted.add(token))
    const namedHere = namespaces.filter(
      (ns) => text.includes(`'${ns}'`) || text.includes(`"${ns}"`),
    )
    for (const ns of namedHere) quoted.forEach((token) => readers.relative.get(ns)!.add(token))
    for (const [, body] of text.matchAll(TEMPLATE)) {
      const parts = templateParts(body)
      const ns = namespaces.find((name) => parts[0].startsWith(`${name}:`))
      if (ns) {
        parts[0] = parts[0].slice(ns.length + 1)
        const pattern = templatePattern(parts)
        if (pattern) readers.templates.get(ns)!.push(pattern)
      } else {
        const pattern = templatePattern(parts)
        if (pattern) for (const name of namedHere) readers.templates.get(name)!.push(pattern)
      }
    }
  }
  return readers
}

/** Keys of `ns` that nothing reads. */
function unreadKeys(
  ns: string,
  resource: unknown,
  readers: Readers,
  runTimePrefixes: readonly string[] = [],
): string[] {
  return [...new Set(leafKeys(resource))].filter((key) => {
    const full = `${ns}:${key}`
    if (readers.quoted.has(full) || readers.relative.get(ns)?.has(key)) return false
    if (readers.templates.get(ns)?.some((pattern) => pattern.test(key))) return false
    return !runTimePrefixes.some((prefix) => full.startsWith(prefix))
  })
}

const readResource = (ns: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, `${ns}.json`), 'utf8'))

describe('locale keys have readers', () => {
  const readers = collectReaders(appSources('src'), CHECKED_NAMESPACES)
  const runTimePrefixes = [
    ...BUILT_AT_RUN_TIME.map((entry) => entry.prefix),
    ...READ_OUTSIDE_SRC.map((entry) => entry.key),
  ]

  it.each(CHECKED_NAMESPACES)(
    'every %s string is read by app code, so no old key is left behind',
    (ns) => {
      expect(unreadKeys(ns, readResource(ns), readers, runTimePrefixes)).toStrictEqual([])
    },
  )

  it('keeps the run-time and outside-src lists true to the code', () => {
    for (const entry of [...BUILT_AT_RUN_TIME, ...READ_OUTSIDE_SRC]) {
      expect(fs.readFileSync(entry.file, 'utf8'), entry.file).toContain(entry.code)
    }
    for (const { prefix } of BUILT_AT_RUN_TIME) {
      const [ns, rest] = prefix.split(':')
      expect(leafKeys(readResource(ns)).some((key) => key.startsWith(rest)), prefix).toBe(true)
    }
    for (const { key } of READ_OUTSIDE_SRC) {
      const [ns, rest] = key.split(':')
      expect(leafKeys(readResource(ns)), key).toContain(rest)
    }
  })

  it('flags a planted orphan and accepts each kind of reader', () => {
    const planted = {
      orphan: { never: 'Nobody reads this' },
      literal: { label: 'Read in full' },
      relative: { rich: 'Read through Trans' },
      family: { alpha: 'A', beta: 'B' },
      family2: { x: { title: 'Read through an inner hole' } },
      counted_one: '{{count}} item',
      counted_other: '{{count}} items',
      lonely_one: '{{count}} lonely',
      lonely_other: '{{count}} lonely ones',
    }
    const sources: Source[] = [
      { file: 'a.ts', text: "t('demo:literal.label'); t('demo:counted', { count })" },
      { file: 'b.tsx', text: '<Trans ns="demo" i18nKey="relative.rich" />' },
      { file: 'c.ts', text: 't(`demo:family.${id}`); t(`demo:family2.${kind}.title`)' },
      // A relative key in a file that never names the namespace is not a reader.
      { file: 'd.tsx', text: '<Trans i18nKey="orphan.never" />' },
    ]
    const plantedReaders = collectReaders(sources, ['demo'])
    expect(unreadKeys('demo', planted, plantedReaders)).toStrictEqual(['orphan.never', 'lonely'])
    expect(unreadKeys('demo', planted, plantedReaders, ['demo:orphan.'])).toStrictEqual(['lonely'])
  })

  it('does not let a template that fixes no key segment read a whole namespace', () => {
    const sources: Source[] = [{ file: 'e.ts', text: 't(`demo:${anything}`)' }]
    const readers = collectReaders(sources, ['demo'])
    expect(unreadKeys('demo', { a: { b: 'x' } }, readers)).toStrictEqual(['a.b'])
  })
})
