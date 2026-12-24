// `@/components/markdown` — Markdown (GFM) in the frame theme, with ```mermaid
// fences drawn as diagrams.
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ComponentProps } from 'react'
import { Mermaid } from './mermaid'

type CodeProps = ComponentProps<'code'> & { node?: unknown }

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={['artifact-markdown space-y-3 text-sm leading-6 text-foreground', className].filter(Boolean).join(' ')}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: props => <h1 className="text-2xl font-semibold" {...props} />,
          h2: props => <h2 className="text-xl font-semibold" {...props} />,
          h3: props => <h3 className="text-lg font-semibold" {...props} />,
          a: props => <a className="text-primary underline underline-offset-4" {...props} />,
          ul: props => <ul className="list-disc pl-6" {...props} />,
          ol: props => <ol className="list-decimal pl-6" {...props} />,
          blockquote: props => <blockquote className="border-l-2 border-border pl-4 text-muted-foreground" {...props} />,
          table: props => <table className="w-full border-collapse text-sm" {...props} />,
          th: props => <th className="border border-border px-2 py-1 text-left font-medium" {...props} />,
          td: props => <td className="border border-border px-2 py-1" {...props} />,
          pre: ({ children: content }) => <>{content}</>,
          code: ({ className: language, children: content, node: _node, ...rest }: CodeProps) => {
            const text = String(content ?? '').replace(/\n$/, '')
            if (language?.includes('language-mermaid')) return <Mermaid chart={text} />
            if (!language) return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]" {...rest}>{content}</code>
            return <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs"><code className={language} {...rest}>{text}</code></pre>
          },
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}

export default Markdown
