import { DOMParser, type Node } from '@xmldom/xmldom'
import { SourceError } from '../../fileSafety'
import type JSZip from 'jszip'
import { attr, decodeXml } from './xmlText'
import { parseRef } from './references'

const resolvePart = (from: string, t: string) => {
  if (t.startsWith('/')) return t.slice(1)
  const parts = from.split('/').slice(0, -1)
  for (const seg of t.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg) }
  return parts.join('/')
}
const relsPathOf = (p: string) => p.replace(/([^/]+)$/, '_rels/$1.rels')
export const relsIn = (xml: string | null, from: string) => [...(xml ?? '').matchAll(/<Relationship\b[^>]*\/?>/g)].map(m => ({ id: attr(m[0], 'Id'), type: attr(m[0], 'Type') ?? '', target: attr(m[0], 'TargetMode') === 'External' ? null : resolvePart(from, decodeXml(attr(m[0], 'Target') ?? '')), raw: m[0] }))
// A part's relationships as written: the file's own text, with only the relationships the
// library added (a new link) put at its end and those it dropped (a cleared link) taken out. The
// library writes the whole part again in its own way, so it is taken only where the file had none,
// or the two disagree about a relationship they both have.
const relationshipTags = (xml: string) => [...xml.matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0])
const relationshipKey = (tag: string) => ['Id', 'Type', 'Target', 'TargetMode'].map(name => attr(tag, name) ?? '').join('\u0000')
export function keptRelationships(original: string | null, output: string | null): string | null {
  if (original === null || output === null) return output
  if (/<\/Relationship>/.test(original) || !original.includes('</Relationships>')) return output
  const was = relationshipTags(original), now = relationshipTags(output)
  const wasKeys = new Set(was.map(relationshipKey)), nowKeys = new Set(now.map(relationshipKey))
  const nowIds = new Map(now.map(tag => [attr(tag, 'Id'), relationshipKey(tag)]))
  if (was.some(tag => nowIds.has(attr(tag, 'Id')) && nowIds.get(attr(tag, 'Id')) !== relationshipKey(tag))) return output
  let text = original
  for (const tag of was) if (!nowKeys.has(relationshipKey(tag))) text = text.replace(tag, '')
  const added = now.filter(tag => !wasKeys.has(relationshipKey(tag)))
  return added.length ? text.replace('</Relationships>', () => added.join('') + '</Relationships>') : text
}
export const textOf = async (zip: JSZip, p: string) => zip.file(p)?.async('string') ?? null
export async function requiredXml(zip: JSZip, part: string) {
  const xml = await textOf(zip, part)
  if (xml === null) throw new SourceError('contract', { key: 'officeFiles:spreadsheet.contract.partMissing', params: { part } })
  return xml
}
export async function bookOf(zip: JSZip) {
  const wbXml = await textOf(zip, 'xl/workbook.xml') ?? ''
  const rels = relsIn(await textOf(zip, 'xl/_rels/workbook.xml.rels'), 'xl/workbook.xml')
  const sheets: Record<string, {index: number; path: string; rels: string}> = Object.create(null)
  ;[...wbXml.matchAll(/<sheet\b[^>]*\/?>/g)].forEach((m, index) => {
    const rel = rels.find(r => r.id === attr(m[0], 'r:id'))
    const name = attr(m[0], 'name')
    if (rel?.target && name) sheets[decodeXml(name)] = { index, path: rel.target, rels: relsPathOf(rel.target) }
  })
  return { wbXml, rels, sheets, date1904: /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(wbXml) }
}
export async function tablesOf(zip: JSZip, sheetRels: ReturnType<typeof relsIn>) {
  const out = []
  for (const r of sheetRels) {
    if (!r.target || !r.type.endsWith('/table')) continue
    const xml = await textOf(zip, r.target); if (!xml) continue
    const head = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
    out.push({ path: r.target, name: attr(head, 'name'), displayName: attr(head, 'displayName'), ref: parseRef(attr(head, 'ref') ?? ''), totals: +(attr(head, 'totalsRowCount') ?? 0) > 0 ? 1 : 0, headerRows: +(attr(head, 'headerRowCount') ?? 1) })
  }
  return out
}

// The serializer may omit the optional count on these indexed style lists.
// Only a count that accurately describes the list may be ignored. Comparing
// the ordered child elements also compares every style ID, definition, and extension. Line
// breaks and indents between elements, as a producer pretty-printing its XML writes, are no text.
const countedStyleLists = new Set<string | null>(['numFmts','fonts','fills','borders','cellStyleXfs','cellXfs','cellStyles','dxfs','tableStyles'])
export function sameStyleDefinitions(original: string, generated: string): boolean {
  if (original === generated) return true
  function definitions(xml: string) {
    const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement!
    const layout = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3 && !/\S/.test(child.nodeValue ?? '')) node.removeChild(child)
        else layout(child)
      }
    }
    layout(root)
    for (const list of Array.from(root.children)) {
      if (list.namespaceURI === root.namespaceURI && countedStyleLists.has(list.localName)
        && list.getAttribute('count') === String(list.children.length)) list.removeAttribute('count')
    }
    return root
  }
  return definitions(original).isEqualNode(definitions(generated))
}
