import { DOMParser, type Element } from '@xmldom/xmldom'
import { strFromU8 } from 'fflate'
import { resolveRelativePartName } from 'pptx-ts/read'
import { sameBytes, type PackageFiles } from './changedSlides'

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006'

export interface ValidationFinding {
  code: string
  part: string
  slide: number | null
  shapeName: string | null
  message: string
}

export type DeckWarning = string | ValidationFinding
type Report = (code: string, message: string, element?: Element, blocking?: boolean) => void

const fill = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']
const effects = ['effectLst', 'effectDag']
const shapeOrder = ['xfrm', ['custGeom', 'prstGeom'], fill, 'ln', effects, 'scene3d', 'sp3d', 'extLst']
const runOrder = [
  'ln', fill, effects, 'highlight', ['uLnTx', 'uLn'], ['uFillTx', 'uFill'], 'latin', 'ea', 'cs', 'sym',
  'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst',
]
const paragraphOrder = [
  'lnSpc', 'spcBef', 'spcAft', ['buClrTx', 'buClr'], ['buSzTx', 'buSzPct', 'buSzPts'], ['buFontTx', 'buFont'],
  ['buNone', 'buAutoNum', 'buChar', 'buBlip'], 'tabLst', 'defRPr', 'extLst',
]

function is(element: Element | undefined | null, ns: string, name: string): boolean {
  return element?.namespaceURI === ns && element.localName === name
}

function children(element: Element | undefined): Element[] {
  if (!element) return []
  const result: Element[] = []
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) result.push(node as Element)
  }
  return result
}

// AlternateContent may describe the same shape/id twice. Inspect the primary presentation branch.
function effectiveChildren(element: Element | undefined): Element[] {
  return children(element).flatMap(child => {
    if (!is(child, MC, 'AlternateContent')) return [child]
    const branches = children(child)
    return effectiveChildren(branches.find(branch => is(branch, MC, 'Choice')) ?? branches.find(branch => is(branch, MC, 'Fallback')))
  })
}

function child(element: Element | undefined, ns: string, name: string): Element | undefined {
  return effectiveChildren(element).find(element => is(element, ns, name))
}

function* walk(element: Element): Generator<Element> {
  yield element
  for (const item of effectiveChildren(element)) yield* walk(item)
}

function shapeName(element: Element): string | null {
  for (let node: Element | null = element; node; node = node.parentNode?.nodeType === 1 ? node.parentNode as Element : null) {
    if (is(node, P, 'cNvPr')) return node.getAttribute('name')
    for (const nv of children(node)) {
      if (nv.namespaceURI !== P || !nv.localName?.startsWith('nv')) continue
      const name = child(nv, P, 'cNvPr')?.getAttribute('name')
      if (name) return name
    }
  }
  return null
}

function checkOrder(element: Element, order: ReadonlyArray<string | string[]>, report: Report) {
  let previous = -1
  for (const item of effectiveChildren(element)) {
    const name = item.localName
    if (item.namespaceURI !== A || !name) continue
    const rank = order.findIndex(step => typeof step === 'string' ? step === name : step.includes(name))
    if (rank < 0) continue
    if (rank <= previous) {
      report('pptx/xml-child-order', `a:${item.localName} is out of order or repeated in ${element.tagName}.`, element)
      return
    }
    previous = rank
  }
}

function checkTransform(element: Element, report: Report) {
  const off = child(element, A, 'off')
  const ext = child(element, A, 'ext')
  const group = is(element.parentNode as Element, P, 'grpSpPr') || is(element.parentNode as Element, A, 'grpSpPr')
  const childOff = group ? child(element, A, 'chOff') : undefined
  const childExt = group ? child(element, A, 'chExt') : undefined
  const offsets = [off, childOff].filter(item => item !== undefined)
  const extents = [ext, childExt].filter(item => item !== undefined)
  const missing = [
    ...offsets.flatMap(item => ['x', 'y'].filter(axis => !item.getAttribute(axis)).map(axis => `${item.tagName}/@${axis}`)),
    ...extents.flatMap(item => ['cx', 'cy'].filter(axis => !item.getAttribute(axis)).map(axis => `${item.tagName}/@${axis}`)),
  ]
  if (missing.length) {
    report('pptx/xfrm-incomplete', `The transform is missing ${missing.join(', ')}.`, element)
  } else if (Boolean(off) !== Boolean(ext) || Boolean(childOff) !== Boolean(childExt)) {
    report('pptx/xfrm-incomplete', 'Only part of the transform is specified. Check its position and size in PowerPoint.', element, false)
  }
  if (extents.some(item => ['cx', 'cy'].some(axis => Number(item.getAttribute(axis)) < 0))) {
    report('pptx/xfrm-negative-extent', 'Transform extents must be non-negative.', element)
  }
  checkOrder(element, ['off', 'ext', 'chOff', 'chExt'], report)
}

function xml(bytes: Uint8Array): Element {
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message) } })
    .parseFromString(strFromU8(bytes), 'application/xml').documentElement!
}

function relationshipOwner(path: string): string | undefined {
  if (path === '_rels/.rels') return ''
  const match = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(path)
  return match ? (match[1] ?? '') + match[2] : undefined
}

interface Relation { type: string; target: string; external: boolean; part?: string }

export function validateDeck(files: PackageFiles, before?: PackageFiles): {
  valid: boolean
  warnings: ValidationFinding[]
  slideCount: number
} {
  const warnings: ValidationFinding[] = []
  let valid = true
  const touched = (part: string) => !before || (files[part] !== before[part] && !sameBytes(files[part], before[part]))
  const documents = new Map<string, Element>()
  const relationships = new Map<string, Map<string, Relation>>()
  const affected = new Set<string>()
  const xmlErrors = new Map<string, string>()

  function parse(part: string): Element | undefined {
    if (!files[part]) return undefined
    try {
      return xml(files[part])
    } catch (error) {
      xmlErrors.set(part, error instanceof Error ? error.message : String(error))
      return undefined
    }
  }

  for (const part of Object.keys(files)) {
    const owner = relationshipOwner(part)
    if (owner === undefined) continue
    if (touched(part)) affected.add(owner)
    const root = parse(part)
    const rels = new Map<string, Relation>()
    relationships.set(owner, rels)
    for (const entry of children(root)) {
      if (!is(entry, RELS, 'Relationship')) continue
      const id = entry.getAttribute('Id')
      const type = entry.getAttribute('Type') ?? ''
      const target = entry.getAttribute('Target') ?? ''
      const external = entry.getAttribute('TargetMode') === 'External'
      if (!id || !type || !target || rels.has(id)) {
        xmlErrors.set(part, 'The relationship list contains an incomplete or duplicate relationship.')
        continue
      }
      let dest: string | undefined
      if (!external) {
        const name = target.split('#')[0]!
        try { dest = name ? resolveRelativePartName('/' + owner, name).slice(1) : owner } catch { /* Report invalid targets below. */ }
      }
      rels.set(id, { type, target, external, part: dest })
    }
  }
  if (before) {
    for (const part of Object.keys(before)) {
      if (files[part]) continue
      const owner = relationshipOwner(part)
      if (owner !== undefined) affected.add(owner)
    }
  }

  const presentation = [...(relationships.get('')?.values() ?? [])].find(rel => rel.type === R + '/officeDocument')?.part
  const presentationRoot = presentation ? parse(presentation) : undefined
  if (presentation && presentationRoot) documents.set(presentation, presentationRoot)
  const slideEntries = effectiveChildren(child(presentationRoot, P, 'sldIdLst')).filter(entry => is(entry, P, 'sldId'))
  const slideNumbers = new Map<string, number>()
  for (const [index, entry] of slideEntries.entries()) {
    const slide = presentation && relationships.get(presentation)?.get(entry.getAttributeNS(R, 'id') ?? '')?.part
    if (slide && !slideNumbers.has(slide)) slideNumbers.set(slide, index + 1)
  }

  function reporter(part: string, slide = slideNumbers.get(part) ?? null): Report {
    return (code, message, element, blocking = true) => {
      if (blocking) valid = false
      warnings.push({ code, part: '/' + part, slide, shapeName: element ? shapeName(element) : null, message })
    }
  }

  for (const [owner, rels] of relationships) {
    const report = reporter(owner)
    for (const [id, rel] of rels) {
      if (rel.external || (rel.part && files[rel.part])) continue
      // Include inbound links to a deleted part even when their .rels bytes are identical.
      if (touched(owner) || affected.has(owner) || (rel.part && before?.[rel.part])) {
        report('pptx/relationship-target-missing', `Relationship ${id} targets a missing part (${rel.target}).`)
      }
    }
  }

  for (const part of Object.keys(files)) {
    if (!/\.(xml|vml)$/i.test(part) || (!touched(part) && !affected.has(part))) continue
    const root = documents.get(part) ?? parse(part)
    if (!root) continue
    const report = reporter(part)
    const ids = new Set<number>()
    const rels = relationships.get(part)
    const slide = is(root, P, 'sld')
    const seenSlideIds = new Set<number>()
    for (const [index, entry] of (part === presentation ? slideEntries : []).entries()) {
      const id = Number(entry.getAttribute('id'))
      const rel = rels?.get(entry.getAttributeNS(R, 'id') ?? '')
      const reportEntry = reporter(part, index + 1)
      if (!rel || rel.external || rel.type !== R + '/slide') {
        reportEntry('pptx/slide-relationship-invalid', 'The slide list entry does not reference an internal slide relationship.')
      }
      if (seenSlideIds.has(id)) reportEntry('pptx/slide-id-duplicate', `Slide id ${id} occurs more than once in the presentation.`)
      seenSlideIds.add(id)
    }
    const mainSlideEntries = part === presentation ? new Set(slideEntries) : undefined
    for (const element of walk(root)) {
      if (is(element, A, 'xfrm') || is(element, P, 'xfrm')) checkTransform(element, report)
      if (is(element, A, 'pPr')) checkOrder(element, paragraphOrder, report)
      if (is(element, P, 'spPr')) checkOrder(element, shapeOrder, report)
      if (element.namespaceURI === A && ['rPr', 'defRPr', 'endParaRPr'].includes(element.localName ?? '')) {
        checkOrder(element, runOrder, report)
      }
      if ((is(element, P, 'txBody') || is(element, A, 'txBody')) && !child(element, A, 'p')) {
        report('pptx/text-body-empty', 'The text body has no paragraph.', element)
      }
      if (slide && is(element, P, 'cNvPr') && element.hasAttribute('id')) {
        const id = Number(element.getAttribute('id'))
        if (ids.has(id)) report('pptx/shape-id-duplicate', `Shape id ${id} occurs more than once on the slide.`, element)
        ids.add(id)
      }
      if (mainSlideEntries?.has(element)) continue
      for (const attribute of ['id', 'embed', 'link']) {
        const id = element.getAttributeNS(R, attribute)
        // An empty hyperlink id can be used for an action without a relationship.
        if (id === null || (id === '' && element.hasAttribute('action'))) continue
        if (!rels?.has(id)) report('pptx/relationship-unresolved', `r:${attribute} does not resolve to a relationship (${id}).`, element)
      }
    }
  }
  for (const [part, message] of xmlErrors) {
    const owner = relationshipOwner(part)
    if (touched(part) || (owner !== undefined && touched(owner))) reporter(part)('pptx/xml-invalid', message)
  }
  return { valid, warnings, slideCount: slideEntries.length }
}
