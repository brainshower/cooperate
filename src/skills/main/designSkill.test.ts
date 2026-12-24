// The bundled cooperate-design skill (Extension Sources REQ-052): one skill for
// extension panels and artifacts. What applies to both is in SKILL.md, what is
// only for one is in its own reference file (the component catalog, charts and
// dense data, which both use, in references/components.md), and
// cooperate-build-extension, cooperate-artifact and the artifact tools' prompt
// text carry no design guidance of their own: they point here.
// Every file of the three skills is read from skills/; the tokens, components
// and files the skill cites are checked against the app's own source, so a
// rename fails here. The guidance's wording is judged at the gate (T-M-010), not
// pinned here.
// Test Plan: extension-sources §4.11.4
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import * as lucide from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { SHADCN_COMPONENTS } from '../../artifact-frame/modules'
import { KIT_BASE_STYLE, tailwindThemeBlock } from '../../extension-kit/kitHead'
import { artifactFrameTheme, FRAME_THEME_VARIABLES } from '../../shared/artifactTheme'
import { applyBrandTokens, BRAND } from '../../shared/brand'
import { APP_COLOR_KEYS, type Theme } from '../../shared/theme'
import { BUILT_IN_BY_ID } from '../../shared/themes'
import { ARTIFACT_SECTION } from '../../agent/extensions/cooperate-artifact/index'

const filesOf = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const full = path.join(dir, name)
  return statSync(full).isDirectory() ? filesOf(full) : [full]
})
const read = (file: string): string => applyBrandTokens(readFileSync(file, 'utf8'))
/** Markdown without its fenced code: the guidance an agent reads as instructions. */
const prose = (markdown: string): string => markdown.replace(/^```[\s\S]*?^```/gm, '')
/** The `##` sections of a Markdown file, by heading. */
const sections = (markdown: string): Map<string, string> => new Map(markdown.split(/^## /m).slice(1)
  .map(part => [part.slice(0, part.indexOf('\n')).trim(), part.slice(part.indexOf('\n') + 1)]))
/** The data rows of every Markdown table in `text`, as cells. */
const tableRows = (text: string): string[][] => text.split('\n')
  .filter(line => /^\|.*\|$/.test(line) && !/^\|[\s|:-]+\|$/.test(line))
  .map(line => line.slice(1, -1).split('|').map(cell => cell.trim()))
const ticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1]!)
const isComponent = (name: string): boolean => (SHADCN_COMPONENTS as readonly string[]).includes(name)
/** A component's export (`DropdownMenu`, `CommandItem`), from a file the frame bundles. */
const isComponentExport = (name: string): boolean => {
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
  return SHADCN_COMPONENTS.some(component => kebab === component || kebab.startsWith(`${component}-`))
}

const design = path.resolve('resources/skills/cooperate-design')
const shared = read(path.join(design, 'SKILL.md'))
const extensions = read(path.join(design, 'references/extensions.md'))
const artifacts = read(path.join(design, 'references/artifacts.md'))
const components = read(path.join(design, 'references/components.md'))
const designFiles = filesOf(design)
const sharedParts = sections(shared)
const frameBlock = tailwindThemeBlock(readFileSync(path.resolve('src/artifact-frame/index.html'), 'utf8'))

/** The two skills that must not carry design guidance, every file of each. */
const pointing = [
  { skill: 'cooperate-build-extension', reference: 'references/extensions.md', other: 'references/artifacts.md', screenshot: 'extension_screenshot',
    points: { sketch: 'The proposal and the sketch', build: 'Build', check: 'Check before the user sees it' } },
  { skill: 'cooperate-artifact', reference: 'references/artifacts.md', other: 'references/extensions.md', screenshot: 'artifact_screenshot',
    points: { sketch: 'How to write one', build: 'How to write one', check: 'Check it before the user sees it' } },
].map(entry => {
  const dir = path.resolve('resources', 'skills', entry.skill)
  return { ...entry, dir, files: filesOf(dir), entry: read(path.join(dir, 'SKILL.md')) }
})

const SYSTEM = `6. ${BRAND.name}'s design system`

describe('cooperate-design SKILL.md: what it points to exists', () => {
  it('T-U-134 every component it names for disclosure and for each pattern is one the frame bundles', () => {
    const disclosure = ticked(sharedParts.get('2. Keep the load low')!)
    const patterns = tableRows(sharedParts.get('3. Use patterns people know')!).slice(1).flatMap(row => ticked(row[1]!))
    const named = [...disclosure, ...patterns].filter(name => /^[a-z-]+$/.test(name))
    expect(named.length).toBeGreaterThanOrEqual(8)
    for (const name of named) expect(isComponent(name), name).toBe(true)
  })

  it('T-U-134 says which reference to read next, and both exist', () => {
    const next = sharedParts.get('Read next')!
    expect(next).toMatch(/\*\*both\*\*[^\n]*`references\/components\.md`/)
    expect(next).toMatch(/\*\*extension\*\*[^\n]*`references\/extensions\.md`/)
    expect(next).toMatch(/\*\*artifact\*\*[^\n]*`references\/artifacts\.md`/)
    expect(designFiles.map(file => path.relative(design, file)).sort()).toStrictEqual(['SKILL.md', 'references/artifacts.md', 'references/components.md', 'references/extensions.md'])
    const frontmatter = shared.match(/^---\n([\s\S]*?)\n---/)![1]!
    expect(frontmatter).toMatch(/^name: cooperate-design$/m)
    expect(frontmatter).toContain('references/components.md')
    expect(frontmatter).toContain('references/extensions.md')
    expect(frontmatter).toContain('references/artifacts.md')
  })

  it('T-U-134 keeps the Impeccable attribution, its licence and notice', () => {
    expect(shared.trim().split('\n\n').at(-1)).toMatch(/Design Sense, derived from Impeccable by Paul Bakaus[\s\S]*Apache-2\.0[\s\S]*licenses\/impeccable\.txt[\s\S]*licenses\/impeccable-notice\.md/)
    expect(readFileSync(path.resolve('resources/licenses/impeccable.txt'), 'utf8')).toContain('Apache License')
    const notice = readFileSync(path.resolve('resources/licenses/impeccable-notice.md'), 'utf8')
    expect(notice).toContain('Paul Bakaus')
    expect(notice).toContain('resources/skills/cooperate-design/')
  })
})

describe('cooperate-design: the tokens it cites are the theme\'s', () => {
  const colourTable = tableRows(sharedParts.get(SYSTEM)!).filter(row => /^`--/.test(row[1] ?? ''))
    .map(([cls, variable, token]) => ({ cls: ticked(cls!)[0]!, variable: ticked(variable!)[0]!, token: ticked(token!)[0]! }))

  it('T-U-134 every class, variable and source token in the colour table exists, and each class is that variable', () => {
    expect(colourTable.length).toBeGreaterThanOrEqual(15)
    for (const { cls, variable, token } of colourTable) {
      expect(FRAME_THEME_VARIABLES as readonly string[], variable).toContain(variable)
      expect(APP_COLOR_KEYS as readonly string[], token).toContain(token)
      expect(frameBlock, cls).toContain(`--color-${cls.replace(/^(bg|text|border|ring)-/, '')}: var(${variable});`)
    }
    // Every colour variable the frame receives is in the table, apart from the series and the radius.
    const colours = FRAME_THEME_VARIABLES.filter(variable => !/^--(chart-\d|radius)$/.test(variable))
    expect(new Set(colourTable.map(row => row.variable))).toStrictEqual(new Set(colours))
  })

  it('T-U-134 each variable comes from the token the table names, as the frame maps it', () => {
    // A theme whose every app colour is different, so each variable shows where it came from.
    const app: Record<string, string> = Object.fromEntries(APP_COLOR_KEYS.map((key, index) => [key, '#' + (0x101010 + index * 0x020305).toString(16).padStart(6, '0')]))
    app['text-inverse'] = '#ffffff'
    app.link = '#0b2f5c'
    const vars = artifactFrameTheme({ ...BUILT_IN_BY_ID['cooperate-dark']!, id: 'distinct', app } as Theme).vars as Record<string, string>
    for (const { variable, token } of colourTable) expect(vars[variable], `${variable} ← ${token}`).toBe(app[token])
    expect(shared.match(/`--radius`\s+\(([^;]+);/)?.[1]).toBe(vars['--radius'])
  })

  it('T-U-134 every --token named anywhere in the skill is set in the frame or is the app\'s own', () => {
    const cited = new Set(designFiles.flatMap(file => [...read(file).matchAll(/--[a-z][a-z0-9-]*\*?/g)].map(match => match[0])))
    expect(cited.size).toBeGreaterThan(20)
    for (const token of cited) {
      if (token.startsWith('--color-')) continue // the chart config's own per-series variable
      if (token.endsWith('*')) expect(APP_COLOR_KEYS.some(key => key.startsWith(token.slice(2, -1))), token).toBe(true)
      else expect([...FRAME_THEME_VARIABLES, ...APP_COLOR_KEYS.map(key => `--${key}`)], token).toContain(token)
    }
  })

  it('T-U-134 the face and the marks it names are the ones shipped', () => {
    const face = sharedParts.get(SYSTEM)!.match(/The system sans \(`([^`]+)`\)/)?.[1]
    expect(face).toBeDefined()
    expect(KIT_BASE_STYLE).toContain(face)
    const where = [sections(sharedParts.get(SYSTEM)!.replace(/^### /gm, '## ')).get('Marks and icons')!, extensions, sections(components).get('Dense data: tables, comparisons, dashboards')!]
    const marks = where.flatMap(ticked).filter(name => /^[A-Z][A-Za-z0-9]+$/.test(name) && !isComponentExport(name))
    expect(marks.length).toBeGreaterThanOrEqual(10)
    for (const name of marks) expect(lucide, name).toHaveProperty(name)
  })
})

describe('cooperate-design: colour only from the theme', () => {
  const palette = /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d+)?\b/g

  it('T-U-135 names no colour itself: no hex value, and a palette class only as what never to use', () => {
    for (const file of designFiles) {
      const text = read(file)
      expect(text.match(/#[0-9a-fA-F]{3,8}\b/g), file).toBeNull()
      // A palette class appears only as the example of what never to use.
      for (const match of text.matchAll(palette)) expect(text.slice(Math.max(0, match.index! - 60), match.index), match[0]).toMatch(/never/i)
    }
  })

  it('T-U-135 the code in all three skills follows it: no hex, no palette classes, no dark: variants', () => {
    const code = [design, ...pointing.map(entry => entry.dir)].flatMap(filesOf).flatMap(file => {
      if (/\.(jsx|tsx|js|mjs|html)$/.test(file)) return [{ where: file, text: read(file) }]
      if (file.endsWith('.md')) return [...read(file).matchAll(/^```\w*\n([\s\S]*?)^```/gm)].map((block, index) => ({ where: `${file} block ${index + 1}`, text: block[1]! }))
      return []
    })
    expect(code.length).toBeGreaterThan(15)
    for (const { where, text } of code) {
      expect(text.match(/["'`\s(]#[0-9a-fA-F]{3,8}\b/g), where).toBeNull()
      expect(text.match(palette), where).toBeNull()
      expect(text.match(/\bdark:/g), where).toBeNull()
    }
  })
})

describe('cooperate-design: what is only for one medium', () => {
  it('T-U-147 the controls and marks the extensions file names are the kit\'s components and Lucide\'s icons', () => {
    const named = ticked(sections(extensions).get('The shipped controls and marks')!).map(name => name.split(' ')[0]!).filter(name => /^[A-Z][A-Za-z0-9]+$/.test(name))
    expect(named.length).toBeGreaterThanOrEqual(2)
    for (const name of named) expect(isComponentExport(name) || name in lucide, name).toBe(true)
  })

  it('T-U-147 every theme class the artifacts file names is one the frame\'s Tailwind theme defines', () => {
    const theme = sections(artifacts).get('The viewer and its frame')!.split(/^- \*\*/m).find(part => part.startsWith('Theme colours only'))!
    const classes = ticked(theme).filter(name => /^(bg|text)-/.test(name))
    expect(classes.length).toBeGreaterThanOrEqual(7)
    for (const cls of classes) expect(frameBlock, cls).toContain(`--color-${cls.replace(/^(bg|text)-/, '')}:`)
    for (const series of ['var(--chart-1)', 'var(--chart-5)']) expect(theme).toContain(series)
  })

  it('T-U-147 the component catalog in components.md is the frame\'s, and both media are sent to it', () => {
    const listed = [...sections(components).get('Components')!.matchAll(/^ {6}- `([a-z-]+)`: /gm)].map(match => match[1])
    expect(listed.sort()).toStrictEqual([...SHADCN_COMPONENTS].sort())
    // The catalog is only here: neither medium's own file keeps a copy of it.
    for (const [name, text] of [['artifacts.md', artifacts], ['extensions.md', extensions], ['SKILL.md', shared]] as const) expect(text, name).not.toMatch(/^ {6}- `[a-z-]+`: /m)
    expect(extensions).toContain('`references/components.md`')
    for (const { skill, files } of pointing) expect(files.some(file => read(file).includes('references/components.md')), skill).toBe(true)
  })

  it('T-U-148 neither medium\'s file holds what is only the other\'s', () => {
    // What only a panel has, and what only an artifact has, where it can be told apart by name.
    const panelOnly = [/extension_[a-z]+/, /host\.(?:actions|data)/, new RegExp(`\\b${BRAND.pinned.extensionGlobal}\\.`), /600 × 400/, /\bRefresh\b/, /data source/i, /Reload, Rename/]
    const artifactOnly = [/artifact_[a-z]+/, /data block/i, /\b360\b/, /the viewer/i, /HTML artifacts?/]
    const artifactText = prose(artifacts)
    const extensionText = prose(extensions)
    for (const only of panelOnly) expect(artifactText, String(only)).not.toMatch(only)
    for (const only of artifactOnly) expect(extensionText, String(only)).not.toMatch(only)
    // Each marker does find its own medium's file, so it would find it in the other.
    for (const only of panelOnly) expect(extensionText, String(only)).toMatch(only)
    for (const only of artifactOnly) expect(artifactText, String(only)).toMatch(only)
  })

  it('T-U-148 nothing in SKILL.md is only for extensions or only for artifacts', () => {
    const text = prose(shared)
    for (const only of [/\b(artifact|extension)_[a-z]+/, /host\.actions/, new RegExp(`\\b${BRAND.pinned.extensionGlobal}\\.`), /window\./, /data block/i,
      /useArtifactData/, /600 × 400/, /\b360\b/, /^ {6}- `[a-z-]+`: /m, /Reload, Rename/]) expect(text, String(only)).not.toMatch(only)
    // A line that names one medium names the other too, or is the pointer to that medium's file.
    for (const line of text.split('\n')) {
      const extension = /\bextensions?\b/i.test(line.replace('references/extensions.md', ''))
      const artifact = /\bartifacts?\b/i.test(line.replace('references/artifacts.md', ''))
      if (extension !== artifact) expect(line, line).toMatch(extension ? /references\/extensions\.md/ : /references\/artifacts\.md/)
    }
  })
})

describe('cooperate-build-extension and cooperate-artifact: no design guidance of their own', () => {
  /** What design guidance looks like. Each is shown to find guidance in the design skill itself. */
  const MARKERS: Record<string, RegExp> = {
    'a theme class': /\b(?:bg|text|border|ring|fill|stroke)-(?:background|foreground|card|popover|primary|secondary|accent|muted|destructive|border|input|ring|chart-\d)\b/,
    'a theme variable': /--(?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring|radius|chart-\d)\b|--(?:surface|text|status)-/,
    'a colour rule': /hard-?cod(?:ed|e)\s+colou?rs?|hex value|named colou?r|colou?r (?:comes )?only|theme colou?rs|dark[- ]mode|palette colou?r/i,
    'a styling rule': /\brestyle\b|visual world/i,
    'a layout rule': /\bone column\b|cut off|scrolls? sideways|use the room|\bmax-w-|(?<![\w/])(?:sm|md|lg):/,
    'a type or spacing rule': /\btext-(?:xs|sm|base|lg|\d?xl)\b|\bfont-(?:medium|semibold|bold)\b|tabular-nums|\bgap-\d|\bp[xy]?-\d/,
    'a copy rule': /\bcaptions?\b|helper text|superfluous/i,
    'a state design': /\bskeletons?\b|illustration/i,
    'a cognitive load rule': /needs at that moment|progressive disclosure|(?:a|one) (?:click|action) away/i,
    'a frame rule': /never draw|title bar/i,
    'a motion rule': /reduced[- ]motion|animation|\bpulses?\b|\bglow\b/i,
  }

  it('T-U-148 each marker finds guidance in cooperate-design, so it would find it elsewhere', () => {
    const all = designFiles.map(read).map(prose).join('\n')
    for (const [name, marker] of Object.entries(MARKERS)) expect(all, name).toMatch(marker)
  })

  for (const { skill, files } of pointing) {
    it(`T-U-148 no file of ${skill} carries design guidance`, () => {
      const docs = files.filter(file => file.endsWith('.md'))
      expect(docs.length).toBeGreaterThan(0)
      for (const file of docs) {
        const text = prose(read(file))
        for (const [name, marker] of Object.entries(MARKERS)) {
          const found = marker.exec(text)
          expect(found && text.slice(Math.max(0, found.index - 50), found.index + 50), `${path.relative(process.cwd(), file)}: ${name}`).toBeNull()
        }
      }
    })
  }

  for (const { skill, reference, other, screenshot, points, entry } of pointing) {
    it(`T-U-147 ${skill} points to cooperate-design and ${reference} at the three points of use`, () => {
      const parts = sections(entry)
      const pointer = new RegExp(`\`cooperate-design\`[^\\n]*\`${reference.replace('.', '\\.')}\``)
      for (const [point, heading] of Object.entries(points)) {
        const part = parts.get(heading)
        expect(part, `${point}: ${heading}`).toBeDefined()
        expect(part, `${point}: ${heading}`).toMatch(pointer)
        expect(part, `${point}: ${heading}`).not.toContain(other)
      }
      expect(entry).toMatch(/`cooperate-design`[^\n]*before the first sketch/i)
      expect(entry).toMatch(/while building/i)
      const check = parts.get(points.check)!
      expect(check).toMatch(new RegExp(`\`cooperate-design\`[^\\n]*\`${reference.replace('.', '\\.')}\`[^\\n]*\`${screenshot}\``))
      expect(check).toContain('own screens in light and dark')
    })
  }

  it('T-U-148 the artifact tools\' prompt text carries no design guidance, and points to cooperate-design', () => {
    const text = applyBrandTokens(ARTIFACT_SECTION)
    for (const [name, marker] of Object.entries(MARKERS)) {
      const found = marker.exec(text)
      expect(found && text.slice(Math.max(0, found.index - 50), found.index + 50), `ARTIFACT_SECTION: ${name}`).toBeNull()
    }
    expect(text).toMatch(/`cooperate-design`[^\n]*`references\/artifacts\.md`/)
    expect(text).not.toContain('references/extensions.md')
  })

  it('T-U-148 cooperate-artifact never sends the agent to the extensions file', () => {
    const artifact = pointing.find(entry => entry.skill === 'cooperate-artifact')!
    for (const file of artifact.files) expect(read(file), file).not.toContain('references/extensions.md')
  })
})
