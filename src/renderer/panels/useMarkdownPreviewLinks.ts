// Link clicks in an editor's Markdown preview, and jump requests (heading or
// line) sent to this editor by a link in another file. A jump can arrive
// before the file or the preview has loaded, so it retries briefly.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { parseDocumentHeadings, type HeadingTextModel } from '../lib/editor/parseDocumentHeadings'
import { findPreviewHeading } from '../lib/editor/previewHeadingNavigation'
import { isInAppLink } from '../lib/editor/markdownUrl'
import { headingForSlug, markdownLinkAction, type PanelJump } from '../lib/editor/markdownLinks'
import { openMarkdownLinkTarget } from '../lib/editor/openMarkdownLink'
import { subscribePanelJump } from '../lib/editor/panelJump'

const RETRY_MS = 100
const GIVE_UP_MS = 4000
const NOTICE_MS = 4000

export interface JumpEditor {
  getModel(): (HeadingTextModel & { isDisposed(): boolean }) | null
  revealLineInCenter(lineNumber: number): void
  setPosition(position: { lineNumber: number; column: number }): void
}

interface Options {
  panelId: string
  workspaceId: string
  filePath?: string
  rootPath?: string
  editorRef: RefObject<JumpEditor | null>
  previewContainerRef: RefObject<HTMLElement | null>
  /** Read at jump time: whether the preview (not the source) is showing. */
  isPreviewShowing: () => boolean
  /** A long document's preview is still filling in: the scroll below then waits for the heading itself. */
  isPreviewFilling?: () => boolean
  scrollPreviewToHeading: (text: string, occurrence: number) => void
}

export function useMarkdownPreviewLinks({
  panelId, workspaceId, filePath, rootPath, editorRef, previewContainerRef, isPreviewShowing, isPreviewFilling, scrollPreviewToHeading,
}: Options): { onLinkClick: (href: string | null) => void; notice: string | null } {
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef({ isPreviewShowing, isPreviewFilling, scrollPreviewToHeading })
  latest.current = { isPreviewShowing, isPreviewFilling, scrollPreviewToHeading }

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS)
  }, [])

  /** One attempt; false means "not loaded yet, try again". */
  const tryJump = useCallback((jump: PanelJump): boolean => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || model.isDisposed()) return false
    let line: number
    let heading: { text: string; occurrence: number } | null = null
    if ('heading' in jump) {
      const match = headingForSlug(parseDocumentHeadings(model, 6), jump.heading)
      if (!match) return false
      line = match.heading.line
      heading = { text: match.heading.text, occurrence: match.occurrence }
    } else {
      line = Math.min(Math.max(1, jump.line), model.getLineCount())
    }
    if (latest.current.isPreviewShowing() && heading) {
      if (!latest.current.isPreviewFilling?.() && !findPreviewHeading(previewContainerRef.current, heading.text, heading.occurrence)) return false
      latest.current.scrollPreviewToHeading(heading.text, heading.occurrence)
      return true
    }
    editor.setPosition({ lineNumber: line, column: 1 })
    editor.revealLineInCenter(line)
    return true
  }, [editorRef, previewContainerRef])

  const jumpTo = useCallback((jump: PanelJump) => {
    if (jumpTimer.current) clearTimeout(jumpTimer.current)
    const started = Date.now()
    const attempt = () => {
      jumpTimer.current = null
      if (tryJump(jump) || Date.now() - started >= GIVE_UP_MS) return
      jumpTimer.current = setTimeout(attempt, RETRY_MS)
    }
    attempt()
  }, [tryJump])

  useEffect(() => subscribePanelJump(panelId, jumpTo), [panelId, jumpTo])

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    if (jumpTimer.current) clearTimeout(jumpTimer.current)
  }, [])

  const onLinkClick = useCallback((href: string | null) => {
    if (!filePath) return
    if (href && isInAppLink(href)) {
      void import('../lib/editor/inAppLink').then(({ openInAppLink }) => openInAppLink(workspaceId, href, panelId, showNotice))
      return
    }
    const action = markdownLinkAction(href, filePath, rootPath)
    if (action.kind === 'external') window.electronAPI?.openExternalUrl(action.url)
    else if (action.kind === 'heading') jumpTo({ heading: action.slug })
    else if (action.kind === 'file') {
      void openMarkdownLinkTarget(workspaceId, action.candidates, action.jump, undefined, panelId).then((result) => {
        if (result === 'missing') showNotice((href ?? '').split('#')[0])
      })
    }
  }, [filePath, rootPath, workspaceId, panelId, jumpTo, showNotice])

  return { onLinkClick, notice }
}
