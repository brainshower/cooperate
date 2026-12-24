// =============================================================================
// ChatMarkdown — markdown rendering + small streaming indicators for the agent
// chat. Styles are tuned to match the panel chrome (tight spacing, agent
// accent for links/inline code).
// =============================================================================

import { createContext, memo, useContext, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { useActivityContext } from './activityNavigation'
import { isInAppLink, markdownUrl } from '../../renderer/lib/editor/markdownUrl'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import { MermaidDiagram, mermaidSource } from '../../renderer/shared/MermaidDiagram'
import remarkGfm from 'remark-gfm'
import { useT } from '../../renderer/i18n'

const StreamingContext = createContext(false)
const MemoMarkdown = memo(ReactMarkdown)
const MARKDOWN_PLUGINS = [remarkGfm]

function ChatCodeBlock({ children, node }: ComponentProps<'pre'> & ExtraProps) {
  const streaming = useContext(StreamingContext)
  const source = mermaidSource(node)
  if (!streaming && source !== undefined) return <MermaidDiagram source={source} />
  return (
    <pre className="rounded-md bg-surface-0 border border-strong px-3 py-2 overflow-x-auto text-[11.5px] leading-snug">
      {children}
    </pre>
  )
}

// Stable identities preserve diagrams and text selection as tokens arrive.
const CHAT_MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => <p className="leading-relaxed">{children}</p>,
  h1: ({ children }) => <h1 className="text-[15px] font-semibold text-primary mt-3 mb-1">{children}</h1>,
  h2: ({ children }) => <h2 className="text-[14px] font-semibold text-primary mt-3 mb-1">{children}</h2>,
  h3: ({ children }) => <h3 className="text-[13.5px] font-semibold text-primary mt-2 mb-1">{children}</h3>,
  ul: ({ children }) => <ul className="list-disc pl-5 space-y-0.5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5 space-y-0.5">{children}</ol>,
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  a: function ChatAnchor({ href, children }) {
    const context = useActivityContext()
    if (href && isInAppLink(href)) return (
      <a data-testid="chat-internal-link" href={href} className="text-agent-light underline" onClick={event => {
        event.preventDefault()
        if (context) void import('../../renderer/lib/editor/inAppLink').then(({ openInAppLink }) => openInAppLink(context.workspaceId, href, context.sourcePanelId))
      }}>{children}</a>
    )
    return (
    <a href={href} target="_blank" rel="noreferrer"
       className="text-agent-light underline decoration-agent-light/30 hover:decoration-agent-light">
      {children}
    </a>
    )
  },
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-agent-light/40 pl-3 text-primary/80 italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-strong my-2" />,
  strong: ({ children }) => <strong className="font-semibold text-primary">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  code: ({ className, children, ...props }) => {
    const isBlock = /language-/.test(className ?? '')
    if (isBlock) {
      return (
        <code className={`${className ?? ''} font-mono text-[11.5px] leading-snug`} {...props} data-testid="chat-markdown-code">
          {children}
        </code>
      )
    }
    return (
      <code className="font-mono text-[11.5px] px-1 py-[1px] rounded bg-surface-0 text-agent-light" {...props} data-testid="chat-markdown-code">
        {children}
      </code>
    )
  },
  pre: ChatCodeBlock,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="min-w-full text-[12px] border border-strong rounded-md">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="text-left px-2 py-1 border-b border-strong bg-hover font-medium">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-2 py-1 border-b border-subtle align-top">{children}</td>
  ),
}

export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const [frameText, setFrameText] = useState(text)
  const latestText = useRef(text)
  const frame = useRef<number | null>(null)
  useLayoutEffect(() => {
    latestText.current = text
    if (!streaming) {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      setFrameText(text)
    } else if (frame.current === null && text !== frameText) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        setFrameText(latestText.current)
      })
    }
  }, [text, streaming, frameText])
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }, [])
  // Final/non-streaming text bypasses the frame queue in this render. Stable
  // parser props prevent each incoming chunk from reparsing the previous frame.
  const renderedText = streaming ? frameText : text
  return (
    <StreamingContext.Provider value={streaming}>
      <div className="agent-markdown space-y-2 break-words select-text cursor-text">
        <MemoMarkdown urlTransform={markdownUrl}
          remarkPlugins={MARKDOWN_PLUGINS}
          components={CHAT_MARKDOWN_COMPONENTS}
        >
          {renderedText}
        </MemoMarkdown>
      </div>
    </StreamingContext.Provider>
  )
}

export function CursorBlink() {
  return (
    <span className="inline-block w-[2px] h-[1em] align-middle bg-primary/80 ml-0.5 animate-pulse" />
  )
}

export function LoadingIndicator() {
  const t = useT()
  return (
    <div className="text-[12px] cate-fade-in">
      <span className="cate-notif-pulse">{t('chat:thread.loading')}</span>
    </div>
  )
}
