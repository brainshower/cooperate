import React, { memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { markdownUrl } from '../lib/editor/markdownUrl'
import ReactMarkdown, { type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useSettingsStore } from '../stores/settingsStore'
import { useT } from '../i18n'
import { MARKDOWN_COMPONENTS } from './markdownPreviewComponents'
import { markdownNotes } from './markdownNotes'
import { frontmatterEnd } from '../lib/editor/parseDocumentHeadings'
import { pieceKeys, splitMarkdown, type MarkdownPiece } from '../lib/editor/markdownPieces'
import { MarkdownFrontMatter } from './MarkdownFrontMatter'

/** A long document appears from the top, a piece at a time. */
export interface PreviewFill {
  /** Whether there is more to come. */
  filling: () => boolean
  /** Fill without pausing until `found` says so, then call `then`. Not called if it never is. */
  until: (found: () => boolean, then: () => void) => void
}

interface Props {
  content: string
  containerRef?: React.RefObject<HTMLDivElement>
  fillRef?: React.Ref<PreviewFill>
  /** Every link click lands here; the app window itself can't follow links. */
  onLinkClick?: (href: string | null) => void
  /** A link target that couldn't be found, shown briefly. */
  missingLink?: string | null
}

/** How much that isn't on screen yet is rendered in one go. */
const STEP = 24_000
const REMARK: Options['remarkPlugins'] = [remarkGfm]

const Piece = memo(function Piece({ source, plain, notes }: { source: string; plain: boolean; notes: string | undefined }) {
  const rehype = useMemo((): Options['rehypePlugins'] => notes === undefined ? undefined : [[markdownNotes, JSON.parse(notes)]], [notes])
  if (plain) return <div data-markdown-plain className="whitespace-pre-wrap break-words my-2">{source}</div>
  return <ReactMarkdown urlTransform={markdownUrl} remarkPlugins={REMARK} rehypePlugins={rehype} components={MARKDOWN_COMPONENTS}>{source}</ReactMarkdown>
})

interface Keyed extends MarkdownPiece { key: number }

/** How many of the pieces may be on screen now: those up to a step's worth that isn't yet. */
function admitted(pieces: readonly Keyed[], onScreen: ReadonlyMap<number, string>): number {
  let fresh = 0
  for (let index = 0; index < pieces.length; index++) {
    if (onScreen.get(pieces[index].key) === pieces[index].source) continue
    if (fresh > 0 && fresh + pieces[index].source.length > STEP) return index
    fresh += pieces[index].source.length
  }
  return pieces.length
}

/** Null for a document rendered whole. */
function usePieces(body: string): { shown: Keyed[] | null; filling: boolean; fill: PreviewFill; minHeight: number | undefined; contentRef: React.RefObject<HTMLDivElement> } {
  const before = useRef<Keyed[]>([])
  const lastKey = useRef(0)
  /** What is on screen, by piece. */
  const onScreen = useRef(new Map<number, string>())
  const contentRef = useRef<HTMLDivElement>(null)
  const fullHeight = useRef<number>()
  const goal = useRef<{ found: () => boolean; then: () => void } | null>(null)
  const [, step] = useState(0)

  const pieces = useMemo(() => {
    const split = splitMarkdown(body)
    if (!split) return null
    const keys = pieceKeys(before.current, split.map(piece => piece.source), () => ++lastKey.current)
    return split.map((piece, index) => ({ ...piece, key: keys[index] }))
  }, [body])
  const count = pieces ? admitted(pieces, onScreen.current) : 0
  const filling = !!pieces && count < pieces.length

  useEffect(() => {
    before.current = pieces ?? []
    onScreen.current = new Map((pieces ?? []).slice(0, count).map(piece => [piece.key, piece.source]))
    if (!filling) fullHeight.current = pieces ? contentRef.current?.offsetHeight : undefined
    const wanted = goal.current
    if (wanted && (wanted.found() || !filling)) {
      goal.current = null
      if (wanted.found()) wanted.then()
    }
    if (!filling) return
    const next = () => step(value => value + 1)
    if (goal.current || typeof requestIdleCallback !== 'function') {
      const timer = setTimeout(next, 0)
      return () => clearTimeout(timer)
    }
    const idle = requestIdleCallback(next, { timeout: 200 })
    return () => cancelIdleCallback(idle)
  })

  const fillingRef = useRef(filling)
  fillingRef.current = filling
  const fill = useMemo((): PreviewFill => ({
    filling: () => fillingRef.current,
    until: (found, then) => {
      if (found()) { goal.current = null; then(); return }
      if (!fillingRef.current) return
      goal.current = { found, then }
      step(value => value + 1)
    },
  }), [])
  // A document that changed throughout fills again from the top: what is being read stays where it is meanwhile.
  return { shown: pieces && pieces.slice(0, count), filling, fill, minHeight: filling ? fullHeight.current : undefined, contentRef }
}

export function MarkdownPreview({ content, containerRef, fillRef, onLinkClick, missingLink }: Props) {
  const t = useT()
  const fontSize = useSettingsStore(state => state.markdownPreviewFontSize)
  const { frontmatter, body } = useMemo(() => {
    const lines = content.split('\n')
    const end = frontmatterEnd(lines)
    return {
      frontmatter: end >= 0 ? lines.slice(1, end).join('\n').replace(/\r/g, '') : null,
      body: end >= 0 ? lines.slice(end + 1).join('\n') : content,
    }
  }, [content])
  const { shown, filling, fill, minHeight, contentRef } = usePieces(body)
  useImperativeHandle(fillRef, () => fill, [fill])

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const link = (event.target as Element).closest('a')
    if (!link || !event.currentTarget.contains(link)) return
    event.preventDefault()
    onLinkClick?.(link.getAttribute('href'))
  }

  return (
    <div ref={containerRef} data-markdown-preview data-editor-wheel-surface data-markdown-filling={filling || undefined} style={{ fontSize }} onClick={handleClick} className="absolute inset-0 overflow-auto px-6 py-4 select-text cursor-text" data-testid="markdown-preview">
      <div ref={contentRef} style={{ minHeight }} className="max-w-3xl mx-auto prose-markdown space-y-3 text-primary leading-relaxed">
        {frontmatter !== null && <MarkdownFrontMatter yaml={frontmatter} />}
        {shown
          ? shown.map(({ key, source, plain, notes }) => <Piece key={key} source={source} plain={plain} notes={JSON.stringify(notes)} />)
          : <Piece key="whole" source={body} plain={false} notes={undefined} />}
      </div>
      {missingLink && (
        <div role="status" className="sticky bottom-2 mx-auto mt-4 w-fit max-w-full truncate rounded-md border border-subtle bg-surface-3 px-3 py-1.5 text-[12px] text-secondary shadow-lg">
          {t('panels:editor.preview.linkMissing', { path: missingLink })}
        </div>
      )}
    </div>
  )
}
