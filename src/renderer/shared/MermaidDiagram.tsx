import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ExtraProps } from 'react-markdown'
import { getActiveTheme, subscribeTheme } from '../lib/themeManager'
import { renderMermaid } from './mermaidRenderer'
import { useT } from '../i18n'

/** Inspect the pre's original syntax node rather than a rendered child. This
 * keeps block detection independent of each surface's code component. */
export function mermaidSource(node: ExtraProps['node']): string | undefined {
  const code = node?.children[0]
  if (code?.type !== 'element' || code.tagName !== 'code') return undefined
  const classes = code.properties.className
  if (!Array.isArray(classes) || !classes.includes('language-mermaid')) return undefined
  return code.children.map((child) => child.type === 'text' ? child.value : '').join('')
}

const themeSnapshot = () => getActiveTheme().type

/** Gantt is the only Mermaid 12 type that sizes itself to its container
 * (ganttDiagram draw(): `elem.parentElement.offsetWidth`). Others size to
 * their content, so only gantt needs re-rendering when the space changes.
 * Skips front matter, %% directives/comments and blank lines. */
export function isWidthDriven(source: string): boolean {
  const body = source.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '')
  const first = body.split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('%%'))
  return first !== undefined && /^gantt\b/.test(first)
}

/** Ignore sub-pixel and scrollbar-sized jitter; re-render on real resizes. */
const RESIZE_THRESHOLD = 16
const RESIZE_DEBOUNCE_MS = 150

export function MermaidDiagram({ source }: { source: string }) {
  const t = useT()
  const theme = useSyncExternalStore(subscribeTheme, themeSnapshot)
  const [result, setResult] = useState<{ source: string; theme: string; svg?: string; error?: boolean }>()
  const [showSource, setShowSource] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copyTimer = useRef<ReturnType<typeof setTimeout>>()
  const frame = useRef<HTMLDivElement>(null)
  const renderedWidth = useRef(0)
  const [resizeKey, setResizeKey] = useState(0)
  const widthDriven = isWidthDriven(source)
  const current = result?.source === source && result.theme === theme ? result : undefined

  useEffect(() => {
    let active = true
    setCopyStatus('idle')
    // Render at the space available (minus the 12px side padding) so
    // width-driven diagrams like gantt fill it instead of collapsing.
    const available = (frame.current?.clientWidth ?? 0) - 24
    renderedWidth.current = Math.max(0, available)
    void renderMermaid(source, theme, () => active, available > 0 ? available : undefined).then(
      (svg) => { if (active && svg !== null) setResult({ source, theme, svg }) },
      () => { if (active) setResult({ source, theme, error: true }) },
    )
    return () => { active = false; clearTimeout(copyTimer.current) }
  }, [source, theme, resizeKey])

  // Gantt is drawn for one width, and its SVG is capped at that width. Re-draw
  // it when the panel changes size, or once it is first laid out (a diagram
  // rendered while hidden measures 0 and falls back to the default width).
  // The previous SVG stays on screen until the new one is ready.
  useEffect(() => {
    const element = frame.current
    if (!widthDriven || !element || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const available = element.clientWidth - 24
        if (available > 0 && Math.abs(available - renderedWidth.current) > RESIZE_THRESHOLD) setResizeKey((key) => key + 1)
      }, RESIZE_DEBOUNCE_MS)
    })
    observer.observe(element)
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [widthDriven])

  const copySource = async () => {
    try {
      await navigator.clipboard.writeText(source)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
    clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopyStatus('idle'), 1200)
  }

  return (
    <div ref={frame} data-mermaid-diagram className="my-3 min-w-0 rounded-md border border-subtle bg-surface-3">
      <div className="flex justify-end gap-3 px-3 py-2 text-[12px] text-secondary">
        {!current?.error && <button type="button" aria-expanded={showSource} onClick={() => setShowSource(!showSource)} className="hover:text-primary">
          {showSource ? t('boards:shared.mermaid.hideSource') : t('boards:shared.mermaid.showSource')}
        </button>}
        <button type="button" onClick={() => { void copySource() }} className="hover:text-primary">{copyStatus === 'copied' ? t('boards:shared.mermaid.copied') : copyStatus === 'failed' ? t('boards:shared.mermaid.copyFailed') : t('boards:shared.mermaid.copy')}</button>
      </div>
      {current?.error ? (
        <div role="alert" className="px-3 pb-2 text-[12px] text-secondary">{t('boards:shared.mermaid.error')}</div>
      ) : current?.svg ? (
        <div role="img" aria-label={t('boards:shared.mermaid.label')} className="overflow-x-auto px-3 pb-3 [&>svg]:max-w-full [&>svg]:h-auto [&>svg]:mx-auto"
          dangerouslySetInnerHTML={{ __html: current.svg }} />
      ) : (
        <div role="status" className="px-3 pb-3 text-[12px] text-secondary">{t('boards:shared.mermaid.rendering')}</div>
      )}
      {(showSource || current?.error) && (
        <pre className="border-t border-subtle px-3 py-3 overflow-x-auto text-[12px] leading-snug"><code className="font-mono">{source}</code></pre>
      )}
    </div>
  )
}
