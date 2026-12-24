// =============================================================================
// Markdown preview renderers.
//
// These live at module scope, in their own module, for a reason that is easy to
// undo by accident: ReactMarkdown reconciles by component identity. Declaring
// this map (or the functions inside it) inline in a render meant every
// EditorPanel state change handed ReactMarkdown fresh identities, so React
// REPLACED the rendered <p>/<h1>-<h6> nodes instead of updating them — and any
// DOM selection inside a replaced node died with it. That silently cleared the
// user's preview selection when the context readout was dismissed (GAP-033) and
// put the Outline's own preview capture at the same risk (GAP-034,
// Requirements REQ-019 AC2).
//
// Keep MARKDOWN_COMPONENTS and every renderer in it at module scope. Do not
// rebuild the object per render, and do not move it back inside a component.
// =============================================================================

import { useRef, useState, type ReactNode } from 'react'
import { Check, Copy } from '@phosphor-icons/react'
import type { Components } from 'react-markdown'
import { Tooltip } from '../ui/Tooltip'
import { MermaidDiagram, mermaidSource } from '../shared/MermaidDiagram'
import { useT } from '../i18n'

/** Fenced code block with a hover copy button, matching the agent chat's
 *  "Copy code" affordance (#373). */
function MarkdownCodeBlock({ children }: { children: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  const t = useT()
  return (
    <div className="relative group my-3">
      <pre
        ref={preRef}
        className="rounded-md bg-surface-3 border border-subtle px-4 py-3 overflow-x-auto text-[0.92308em] leading-snug [&_code]:text-[1em]"
      >
        {children}
      </pre>
      <Tooltip label={t('panels:editor.preview.copyCode')}>
        <button
          onClick={() => {
            void navigator.clipboard.writeText(preRef.current?.textContent ?? '')
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1200)
          }}
          aria-label={t('panels:editor.preview.copyCode')}
          className={`absolute top-1.5 right-1.5 p-1 rounded-[10px] bg-surface-3 text-muted transition-opacity hover:text-primary hover:bg-hover-strong ${
            copied ? 'opacity-100 text-primary' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </Tooltip>
    </div>
  )
}

export const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <p className="leading-relaxed my-2">{children}</p>,
  h1: ({ children }) => <h1 className="text-[1.53846em] font-bold text-primary mt-6 mb-2 pb-1 border-b border-strong">{children}</h1>,
  h2: ({ children }) => <h2 className="text-[1.38462em] font-semibold text-primary mt-5 mb-2 pb-1 border-b border-strong">{children}</h2>,
  h3: ({ children }) => <h3 className="text-[1.15385em] font-semibold text-primary mt-4 mb-1">{children}</h3>,
  h4: ({ children }) => <h4 className="text-[1.07692em] font-semibold text-primary mt-3 mb-1">{children}</h4>,
  h5: ({ children }) => <h5 className="text-[1.00000em] font-semibold text-primary mt-3 mb-1">{children}</h5>,
  h6: ({ children }) => <h6 className="text-[0.92308em] font-semibold text-primary mt-3 mb-1">{children}</h6>,
  ul: ({ children }) => <ul className="list-disc pl-5 space-y-1">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5 space-y-1">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer"
       className="text-agent underline decoration-agent/30 hover:decoration-agent">
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-3 border-strong pl-3 text-secondary italic my-2">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-subtle my-4" />,
  strong: ({ children }) => <strong className="font-semibold text-primary">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  code: ({ className, children, ...props }) => {
    const isBlock = /language-/.test(className ?? '')
    if (isBlock) {
      return (
        <code className={`${className ?? ''} font-mono text-[1em] leading-snug`} {...props}>
          {children}
        </code>
      )
    }
    return (
      <code className="font-mono text-[0.92308em] px-1 py-[1px] rounded bg-hover-strong text-primary" {...props}>
        {children}
      </code>
    )
  },
  pre: ({ children, node }) => {
    const source = mermaidSource(node)
    return source === undefined ? <MarkdownCodeBlock>{children}</MarkdownCodeBlock> : <MermaidDiagram source={source} />
  },
  table: ({ children }) => (
    <div className="overflow-x-auto my-3">
      <table className="min-w-full text-[0.92308em] border border-subtle rounded-md [&_code]:text-[1em]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="text-left px-3 py-1.5 border-b border-subtle bg-surface-3 text-primary font-medium">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-1.5 border-b border-subtle align-top">{children}</td>
  ),
  img: ({ src, alt }) => (
    <img src={src} alt={alt ?? ''} className="max-w-full rounded-md my-2" />
  ),
}
