// The reference extension that ships inside the cooperate-build-extension skill
// (Extensions REQ-023): its real folder passes every check `extension add`
// makes, and it declares each shape the agent copies from.
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { applyBrandTokens, BRAND } from './brand'
import { ITEM_ACTIONS, checkManifest, parseManifestText, type ExtensionDeclaration, type FieldDeclaration, type ManifestProbe } from './extensionDeclaration'

const folder = path.resolve('resources/skills/cooperate-build-extension/reference')
const inFolder = (relativePath: string): string => path.join(folder, relativePath)

/** The folder as it is on disk. */
const probe: ManifestProbe = {
  fileExists: relativePath => fs.existsSync(inFolder(relativePath)) && fs.statSync(inFolder(relativePath)).isFile(),
  dirExists: relativePath => fs.existsSync(inFolder(relativePath)) && fs.statSync(inFolder(relativePath)).isDirectory(),
  exportsUpgrade: relativePath => /^export\s+function\s+upgrade\s*\(/m.test(fs.readFileSync(inFolder(relativePath), 'utf8')),
}

function checked(): ExtensionDeclaration {
  const parsed = parseManifestText(fs.readFileSync(inFolder('manifest.json'), 'utf8'))
  if ('problem' in parsed) throw new Error(parsed.problem.message)
  const { declaration, problems } = checkManifest(parsed.value, probe)
  expect(problems).toStrictEqual([])
  return declaration!
}

const fieldsOf = (declaration: ExtensionDeclaration): Array<{ recordKind: string; name: string; field: FieldDeclaration }> =>
  Object.entries(declaration.data.recordKinds).flatMap(([recordKind, kind]) => Object.entries(kind.fields).map(([name, field]) => ({ recordKind, name, field })))

/** A record file: its frontmatter and its text. */
function recordFile(file: string): { front: Record<string, unknown>; body: string } {
  const text = fs.readFileSync(file, 'utf8')
  const end = text.indexOf('\n---', 3)
  return { front: parse(text.slice(4, end + 1)) as Record<string, unknown>, body: text.slice(text.indexOf('\n', end + 4) + 1) }
}

describe('the reference extension', () => {
  it('T-U-066 its folder passes every declaration check', () => {
    const declaration = checked()
    expect(declaration.id).toBe('reading-shelf')
    expect(declaration.panels).toHaveLength(1)
    expect(declaration).not.toHaveProperty('guide')
    expect(declaration.actions?.['list-books']).toMatchObject({title:'List books',access:'read'})
    expect(declaration.whenToUse.length).toBeGreaterThan(20)
    expect(declaration.howTo).toBeTruthy()
    expect(declaration.data.sample).toBe('sample')
    // The version is CoOperate's to write.
    expect(JSON.parse(fs.readFileSync(inFolder('manifest.json'), 'utf8'))).not.toHaveProperty('version')
  })

  it('T-U-066 declares two kinds of item with all five actions, each holding records', () => {
    const kinds = Object.entries(checked().data.itemKinds).filter(([, kind]) => !kind.single)
    expect(kinds.length).toBeGreaterThanOrEqual(2)
    for (const [name, kind] of kinds) {
      expect(kind.actions, name).toStrictEqual([...ITEM_ACTIONS])
      expect(kind.records.length, name).toBeGreaterThanOrEqual(1)
    }
  })

  it('T-U-066 declares a link into the other kind of item and a link within the same item', () => {
    const declaration = checked()
    const links = fieldsOf(declaration).filter(({ field }) => field.type === 'link')
    const other = links.find(({ field }) => field.to?.scope === 'other-item')
    expect(other).toBeDefined()
    // The link leaves the kind of item that holds it.
    const holders = Object.entries(declaration.data.itemKinds).filter(([, kind]) => kind.records.includes(other!.recordKind)).map(([name]) => name)
    expect(holders).not.toContain(other!.field.to!.itemKind)
    expect(declaration.data.itemKinds[other!.field.to!.itemKind!]!.records).toContain(other!.field.to!.kind)
    expect(links.some(({ field }) => field.to?.scope === 'same-item')).toBe(true)
  })

  it('T-U-066 declares a single kind with no records, and one attachment field', () => {
    const declaration = checked()
    const singles = Object.values(declaration.data.itemKinds).filter(kind => kind.single)
    expect(singles).toHaveLength(1)
    expect(singles[0]!.actions).toStrictEqual(['open'])
    expect(singles[0]!.records).toStrictEqual([])
    expect(fieldsOf(declaration).filter(({ field }) => field.type === 'file')).toHaveLength(1)
  })

  it('T-U-066 is at format 2 with an upgrade, and keeps data in both formats', () => {
    const declaration = checked()
    expect(declaration.data.formatVersion).toBe(2)
    expect(declaration.data.upgrade).toBe('upgrade.js')
    const upgrade = fs.readFileSync(inFolder('upgrade.js'), 'utf8')
    // A plain function: nothing imported, nothing of the host touched.
    expect(upgrade).not.toMatch(/\bimport\b|\brequire\s*\(|\bfetch\s*\(|setTimeout|process\./)
    expect(parse(fs.readFileSync(inFolder('sample/item.yaml'), 'utf8'))).toMatchObject({ extension: 'reading-shelf', formatVersion: 2 })
    expect(parse(fs.readFileSync(inFolder('sample-format-1/item.yaml'), 'utf8'))).toMatchObject({ extension: 'reading-shelf', formatVersion: 1 })
  })

  it('T-U-066 its sample item holds only what the declaration allows', () => {
    const declaration = checked()
    const item = parse(fs.readFileSync(inFolder('sample/item.yaml'), 'utf8')) as { kind: string; name: string; description: string; settings: unknown }
    const holds = declaration.data.itemKinds[item.kind]!.records
    expect(item.name).toBeTruthy()
    expect(item.settings).toStrictEqual({})
    const files = fs.readdirSync(inFolder('sample/records'))
    expect(files.length).toBeGreaterThan(2)
    const ids = files.map(file => file.replace(/\.md$/, ''))
    for (const file of files) {
      expect(file).toMatch(/^[a-z][a-z0-9]*_[0-9a-f]{6}\.md$/)
      const { front } = recordFile(inFolder(`sample/records/${file}`))
      const kind = declaration.data.recordKinds[String(front.kind)]!
      expect(holds, file).toContain(front.kind)
      expect(front.id, file).toBe(file.replace(/\.md$/, ''))
      expect(String(front.id).startsWith(`${String(front.kind)}_`), file).toBe(true)
      for (const stamp of ['created', 'updated']) expect(typeof front[stamp], `${file} ${stamp}`).toBe('string')
      expect(front.updatedBy, file).toMatchObject({ kind: expect.any(String) })
      for (const [name, value] of Object.entries(front)) {
        if (['kind', 'id', 'created', 'updated', 'updatedBy'].includes(name)) continue
        const field = kind.fields[name]
        expect(field, `${file} ${name}`).toBeDefined()
        if (field!.type === 'choice') expect(field!.allowed, `${file} ${name}`).toContain(value)
        if (field!.type === 'link' && field!.to!.scope === 'same-item') expect(ids, `${file} ${name}`).toContain(value)
        if (field!.type === 'file') expect(fs.existsSync(inFolder(`sample/files/${String(front.id)}/${String(value)}`)), `${file} ${name}`).toBe(true)
      }
      for (const [name, field] of Object.entries(kind.fields)) if (field.required) expect(front[name], `${file} ${name}`).toBeDefined()
    }
  })

  it('T-U-066 its panel uses the kit and the host API only', () => {
    const sources = fs.readdirSync(folder).filter(file => /\.(jsx|js|tsx|ts)$/.test(file) && file !== 'upgrade.js')
    expect(sources).toContain('main.jsx')
    expect(fs.readFileSync(inFolder('index.html'), 'utf8')).toContain('<script type="module" src="./main.jsx"></script>')
    const allowed = /^(react|react-dom\/client|lucide-react|recharts|@\/lib\/utils|@\/components\/(markdown|mermaid)|@\/components\/ui\/[a-z-]+|\.\/[A-Za-z]+\.(jsx|js))$/
    let all = ''
    for (const file of sources) {
      // The code names the host API global by its token, filled when the skill is seeded.
      const source = fs.readFileSync(inFolder(file), 'utf8')
      expect(source.match(/\{\{brand\.[\w.]+\}\}/g) ?? [], file).toStrictEqual((source.match(/\{\{brand\.pinned\.extensionGlobal\}\}/g) ?? []))
      const text = applyBrandTokens(source)
      all += text
      for (const match of text.matchAll(/from\s+"([^"]+)"/g)) expect(match[1], `${file} imports ${match[1]}`).toMatch(allowed)
      // Colours come from the theme; the product and the agent are never named.
      expect(text, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(|prefers-color-scheme/)
      expect(text, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|localStorage/)
      expect(text, file).not.toMatch(/\bPi\b/)
      expect(text, file).not.toContain(BRAND.name)
      expect(text, file).not.toContain('{{brand.')
    }
    for (const call of ['panel.context()', 'panel.ready()', 'panel.onContextChange(', 'panel.onOpenRecord(', 'data.onChange(', 'data.attachmentUrl(', 'extension.open(']) {
      expect(all, call).toContain(`${BRAND.pinned.extensionGlobal}.${call}`)
    }
    expect(all).toMatch(/readOnly/)
  })
})
