import { t } from '../../shared/i18n'
import type { MermaidConfig } from 'mermaid'

let mermaidPromise: Promise<typeof import('mermaid')['default']> | undefined
let queue: Promise<unknown> = Promise.resolve()
let nextId = 0

/** Configuration and rendering share a queue: Mermaid's configuration is
 * global, so a theme change must not overwrite an in-flight diagram's config. */
export function renderMermaid(
  source: string,
  theme: 'dark' | 'light',
  isCurrent: () => boolean,
  width = 800,
): Promise<string | null> {
  const render = async () => {
    if (!isCurrent()) return null
    if (source.length > 50_000) throw new Error(t('panels:mermaidPreview.sourceTooLarge'))
    mermaidPromise ??= import('mermaid').then((module) => module.default)
    const mermaid = await mermaidPromise
    if (!isCurrent()) return null

    const config: MermaidConfig = {
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      maxTextSize: 50_000,
      maxEdges: 500,
      htmlLabels: false,
      theme: theme === 'dark' ? 'dark' : 'default',
      darkMode: theme === 'dark',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'htmlLabels'],
    }
    const container = document.createElement('div')
    container.dataset.mermaidRenderContainer = ''
    // Mermaid measures text in the live DOM. display:none would break layout.
    // Width-driven diagrams (gantt) size themselves to this container's
    // offsetWidth. Without an explicit width it shrinks to ~0 and the chart is
    // squeezed, so render at the width the diagram will be shown at.
    const renderWidth = Math.max(320, Math.round(width))
    container.style.cssText = `position:fixed;left:-100000px;top:0;width:${renderWidth}px;visibility:hidden;pointer-events:none;`
    container.setAttribute('aria-hidden', 'true')
    document.body.appendChild(container)
    try {
      mermaid.initialize(config)
      const { svg } = await mermaid.render(`cate-mermaid-${++nextId}`, source, container)
      if (!isCurrent()) return null
      // Strict mode blocks callback bindings but Mermaid can still emit SVG
      // hyperlinks. Cate's diagrams are static: preserve labels, remove links.
      container.innerHTML = svg
      for (const link of container.querySelectorAll('a')) link.replaceWith(...link.childNodes)
      return container.innerHTML
    } finally {
      container.remove()
    }
  }
  const result = queue.then(render, render)
  queue = result.catch(() => {})
  return result
}
