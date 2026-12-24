// A same-origin child window this window draws into (React portal): the
// Navigator and the PDF page window. It gets this document's stylesheets and
// theme attributes, kept in step while it is open. This is how VS Code's
// floating windows work: one renderer, several windows.

export interface OpenedChildWindow {
  win: Window
  /** Where to render: a full-size element in the child's body. */
  root: HTMLElement
  /** Stop mirroring and close the window (if it is still open). */
  dispose: () => void
}

export interface ChildWindowBounds { x?: number; y?: number; width?: number; height?: number }

const STYLE_NODES = 'link[rel="stylesheet"], style'

/** window.open's features for a size and an optional position. */
export function childWindowFeatures(bounds: ChildWindowBounds | undefined, fallback: { width: number; height: number }): string {
  const parts = [`width=${Math.round(bounds?.width ?? fallback.width)}`, `height=${Math.round(bounds?.height ?? fallback.height)}`]
  if (bounds?.x !== undefined) parts.push(`left=${Math.round(bounds.x)}`)
  if (bounds?.y !== undefined) parts.push(`top=${Math.round(bounds.y)}`)
  return parts.join(',')
}

function copyAttributes(from: Element, to: Element): void {
  for (const attr of [...to.attributes]) if (!from.hasAttribute(attr.name)) to.removeAttribute(attr.name)
  for (const attr of [...from.attributes]) if (to.getAttribute(attr.name) !== attr.value) to.setAttribute(attr.name, attr.value)
}

/** Copy this document's styles and theme into `child`, and keep them in step.
 *  Returns the function that stops syncing. */
export function mirrorDocument(source: Document, child: Document): () => void {
  const clones = new Map<Node, Node>()
  const addClone = (node: Node) => {
    if (clones.has(node)) return
    const clone = child.importNode(node, true)
    clones.set(node, clone)
    child.head.appendChild(clone)
  }
  source.head.querySelectorAll(STYLE_NODES).forEach(addClone)
  copyAttributes(source.documentElement, child.documentElement)
  copyAttributes(source.body, child.body)

  const headObserver = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') {
        record.addedNodes.forEach(node => { if (node instanceof Element && node.matches(STYLE_NODES)) addClone(node) })
        record.removedNodes.forEach(node => { const clone = clones.get(node); if (clone) { clone.parentNode?.removeChild(clone); clones.delete(node) } })
      }
      // A <style> whose text changed (theme switches rewrite their CSS).
      const owner = record.type === 'characterData' ? record.target.parentNode : record.target
      const style = owner instanceof Element && owner.matches('style') ? owner : null
      const clone = style ? clones.get(style) : null
      if (style && clone) clone.textContent = style.textContent
    }
  })
  headObserver.observe(source.head, { childList: true, subtree: true, characterData: true })
  const attrObserver = new MutationObserver(() => {
    copyAttributes(source.documentElement, child.documentElement)
    copyAttributes(source.body, child.body)
  })
  attrObserver.observe(source.documentElement, { attributes: true })
  attrObserver.observe(source.body, { attributes: true })
  return () => { headObserver.disconnect(); attrObserver.disconnect() }
}

/**
 * Open (or reuse) the child window named `frameName` and prepare a root to render into.
 * Null if the window couldn't open. `rootAttribute` marks the root element.
 */
export function openChildWindow(frameName: string, features: string, title: string, rootAttribute: string): OpenedChildWindow | null {
  // An empty URL reuses the named child without scheduling a navigation that
  // would erase the portal after the opener reloads. New children are still about:blank.
  const win = window.open('', frameName, features)
  if (!win) return null
  const doc = win.document
  doc.title = title
  doc.body.replaceChildren()
  const root = doc.createElement('div')
  root.setAttribute(rootAttribute, '')
  root.style.cssText = 'position:fixed;inset:0;display:flex;'
  doc.body.appendChild(root)
  const stopMirror = mirrorDocument(document, doc)
  return {
    win,
    root,
    dispose: () => {
      stopMirror()
      if (!win.closed) win.close()
    },
  }
}
