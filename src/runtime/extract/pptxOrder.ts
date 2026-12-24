import { strFromU8 } from 'fflate'
import { posix } from 'node:path'
import type { OfficeContentNode } from 'officeparser'
import { transformOfficeXml } from './docxSeparators'

const attr = (xml: string, name: string): string | undefined =>
  new RegExp(`\\b${name}=["']([^"']*)["']`).exec(xml)?.[1]

// Part filenames are identifiers, not presentation positions. Office can leave
// gaps/reorder slides and omit notes for some slides when saving the archive.
export function orderPptxContent(bytes: Buffer, content: OfficeContentNode[]): OfficeContentNode[] {
  const order: number[] = []
  const owners = new Map<number, number>()
  transformOfficeXml(bytes, files => {
    const xml = (name: string) => files[name] ? strFromU8(files[name]) : ''
    const presentationRels = new Map<string, string>()
    for (const match of xml('ppt/_rels/presentation.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(match[0], 'TargetMode') === 'External') continue
      presentationRels.set(attr(match[0], 'Id') ?? '', attr(match[0], 'Target') ?? '')
    }
    for (const match of xml('ppt/presentation.xml').matchAll(/<p:sldId\b[^>]*>/g)) {
      const target = presentationRels.get(attr(match[0], 'r:id') ?? '')
      const number = target?.match(/(?:^|\/)slide(\d+)\.xml$/)?.[1]
      if (number) order.push(Number(number))
    }
    for (const name of Object.keys(files)) {
      const slide = /^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/.exec(name)?.[1]
      if (!slide) continue
      for (const match of xml(name).matchAll(/<Relationship\b[^>]*>/g)) {
        if (!attr(match[0], 'Type')?.endsWith('/notesSlide') || attr(match[0], 'TargetMode') === 'External') continue
        const target = attr(match[0], 'Target') ?? ''
        const resolved = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('ppt/slides', target))
        const note = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/.exec(resolved)?.[1]
        if (note && files[resolved]) owners.set(Number(note), Number(slide))
      }
    }
    return false
  })
  const slides = new Map(content.filter(node => node.type === 'slide').map(node => [node.metadata?.slideNumber, node]))
  const reassigned: { owner: number; note: OfficeContentNode }[] = []
  for (const slide of slides.values()) {
    slide.notes = slide.notes?.filter(note => {
      const number = note.metadata && 'slideNumber' in note.metadata ? note.metadata.slideNumber : undefined
      const owner = owners.get(number ?? -1)
      if (owner === undefined) return true
      reassigned.push({ owner, note })
      return false
    })
  }
  for (const { owner, note } of reassigned) {
    const slide = slides.get(owner)
    if (slide) (slide.notes ??= []).push(note)
  }
  if (!order.length) return content
  const ordered = [...new Set([...order, ...slides.keys()])].flatMap(number => {
    const slide = slides.get(number)
    return slide ? [slide] : []
  })
  ordered.forEach((slide, index) => { slide.metadata = { ...slide.metadata, slideNumber: index + 1 } })
  return [...ordered, ...content.filter(node => node.type !== 'slide')]
}
