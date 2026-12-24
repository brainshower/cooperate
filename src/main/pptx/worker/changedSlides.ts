// PPTX Presentations REQ-007 AC7: which slides a run changed, by comparing the
// saved package with the one it was loaded from.
import { strFromU8 } from 'fflate'

export type PackageFiles = Record<string, Uint8Array>

/** Slide part names in deck order, read from presentation.xml and its rels. */
export function slideOrder(files: PackageFiles): string[] {
  const presentation = files['ppt/presentation.xml']
  const rels = files['ppt/_rels/presentation.xml.rels']
  if (!presentation || !rels) return []
  const relText = strFromU8(rels)
  const targets = new Map<string, string>()
  for (const match of relText.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = match[0]
    const id = /\bId="([^"]+)"/.exec(tag)?.[1]
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1]
    if (id && target) targets.set(id, target.replace(/^\/?ppt\//, '').replace(/^\//, ''))
  }
  const order: string[] = []
  const list = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(strFromU8(presentation))?.[1] ?? ''
  for (const match of list.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const target = targets.get(match[1]!)
    if (target) order.push(`ppt/${target}`)
  }
  return order
}

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * 1-based numbers (in the new deck) of slides added, moved, or whose slide
 * part bytes differ; plus how many slides were removed.
 */
export function changedSlides(oldFiles: PackageFiles | null, newFiles: PackageFiles): { changedSlides: number[]; removedSlides: number } {
  const newOrder = slideOrder(newFiles)
  if (!oldFiles) return { changedSlides: newOrder.map((_p, i) => i + 1), removedSlides: 0 }
  const oldOrder = slideOrder(oldFiles)
  const oldIndex = new Map(oldOrder.map((part, i) => [part, i]))
  const changed: number[] = []
  newOrder.forEach((part, i) => {
    const was = oldIndex.get(part)
    if (was === undefined || was !== i || !sameBytes(oldFiles[part], newFiles[part])) changed.push(i + 1)
  })
  const kept = new Set(newOrder)
  const removedSlides = oldOrder.filter(part => !kept.has(part)).length
  return { changedSlides: changed, removedSlides }
}

/**
 * REQ-007: whether a save changed anything at all, slide or not (notes, layouts,
 * masters, theme, media). Compares every part's content, not the zip's bytes.
 */
export function packageChanged(oldFiles: PackageFiles, newFiles: PackageFiles): boolean {
  const names = Object.keys(newFiles)
  if (names.length !== Object.keys(oldFiles).length) return true
  return names.some(name => !sameBytes(oldFiles[name], newFiles[name]))
}
