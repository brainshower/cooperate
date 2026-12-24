import type { Element, Root, RootContent } from 'hast'

const isElement = (node: RootContent): node is Element => node.type === 'element'

/** Footnotes of one piece of a document (markdownPieces). With numbers: each reference shows its number in the whole
 *  document, and the piece lists none. Without: this is the list, and the references that make it are left out. */
export function markdownNotes(numbers: Record<string, number> | null) {
  return (tree: Root): void => {
    const isList = (node: RootContent) => isElement(node) && node.tagName === 'section' && node.properties.dataFootnotes !== undefined
    if (!numbers) { tree.children = tree.children.filter(isList); return }
    if (!Object.keys(numbers).length) return
    tree.children = tree.children.filter(node => !isList(node))
    const walk = (nodes: RootContent[]) => {
      for (const node of nodes) {
        if (!isElement(node)) continue
        if (node.tagName === 'a' && node.properties.dataFootnoteRef !== undefined) {
          const label = decodeURIComponent(String(node.properties.href ?? '').replace(/^#(?:user-content-)?fn-/, '')).toLowerCase()
          if (numbers[label] !== undefined) node.children = [{ type: 'text', value: String(numbers[label]) }]
        } else walk(node.children as RootContent[])
      }
    }
    walk(tree.children)
  }
}
