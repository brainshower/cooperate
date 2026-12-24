// Turns a Word document into HTML for the Document panel, using mammoth.
//
// Mammoth keeps structure (headings, lists, tables, links, footnotes) and drops
// most formatting. On top of its defaults this keeps: underline, highlight,
// the Title / Subtitle / Quote styles, and centered or right-aligned
// paragraphs. After conversion it tags wholly bold paragraphs (headings made by
// bolding) and the footnote list, so the viewer's CSS can space them.

import type mammothModule from 'mammoth'

// The parts of mammoth used here. Its type definitions omit `transforms`.
export interface Mammoth {
  convertToHtml: typeof mammothModule.convertToHtml
  transforms: { paragraph: <P>(transform: (paragraph: P) => P) => (element: unknown) => unknown }
}
type Alignment = 'center' | 'right'

export const DOCX_LEAD_CLASS = 'docx-lead'
export const DOCX_NOTES_CLASS = 'docx-notes'

// Word styles that keep their own mapping when centered or right-aligned.
// Other styles (lists, custom styles) keep mammoth's handling and lose alignment.
const ALIGNABLE_STYLES: Record<string, string> = {
  normal: 'p',
  'body text': 'p',
  title: 'h1.docx-title',
  subtitle: 'p.docx-subtitle',
  'heading 1': 'h1',
  'heading 2': 'h2',
  'heading 3': 'h3',
  'heading 4': 'h4',
  'heading 5': 'h5',
  'heading 6': 'h6',
}

/** Style name the alignment transform gives an aligned paragraph. */
function alignedStyleName(style: string, alignment: Alignment): string {
  // eslint-disable-next-line brand/no-hardcoded-brand -- style name written into the user's .docx files: a stored name
  return `${style} (cate ${alignment})`
}

export const DOCX_STYLE_MAP: string[] = [
  ...Object.entries(ALIGNABLE_STYLES).flatMap(([style, element]) =>
    (['center', 'right'] as const).map(
      (alignment) => `p[style-name='${alignedStyleName(style, alignment)}'] => ${element}.docx-${alignment}:fresh`,
    ),
  ),
  "p[style-name='Title'] => h1.docx-title:fresh",
  "p[style-name='Subtitle'] => p.docx-subtitle:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  'u => u',
  'highlight => mark',
]

function alignmentOf(value: string | null | undefined): Alignment | null {
  if (value === 'center') return 'center'
  if (value === 'right' || value === 'end') return 'right'
  return null
}

interface ParagraphLike {
  styleName?: string | null
  alignment?: string | null
  numbering?: unknown
}

/** Rename an aligned paragraph's style so DOCX_STYLE_MAP can keep its alignment. */
export function alignParagraph<P extends ParagraphLike>(paragraph: P): P {
  const alignment = alignmentOf(paragraph.alignment)
  if (!alignment || paragraph.numbering) return paragraph
  const style = (paragraph.styleName ?? 'Normal').toLowerCase()
  if (!(style in ALIGNABLE_STYLES)) return paragraph
  return { ...paragraph, styleName: alignedStyleName(style, alignment) }
}

export async function convertDocxToHtml(mammoth: Mammoth, arrayBuffer: ArrayBuffer): Promise<string> {
  const result = await mammoth.convertToHtml(
    { arrayBuffer },
    {
      styleMap: DOCX_STYLE_MAP,
      transformDocument: mammoth.transforms.paragraph(alignParagraph),
    },
  )
  return tagDocxHtml(result.value)
}

/** Tag wholly bold paragraphs and the footnote list for the viewer's CSS. */
export function tagDocxHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  for (const p of doc.body.querySelectorAll('p')) {
    if (isWhollyBold(p)) p.classList.add(DOCX_LEAD_CLASS)
  }
  for (const list of doc.body.querySelectorAll('ol')) {
    const items = [...list.children]
    if (items.length && items.every((li) => /^(footnote|endnote)-/.test(li.id))) {
      list.classList.add(DOCX_NOTES_CLASS)
    }
  }
  return doc.body.innerHTML
}

function isWhollyBold(p: Element): boolean {
  let bold = false
  for (const node of p.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent?.trim()) return false
    } else if (node instanceof Element && node.tagName === 'STRONG') {
      if (node.textContent?.trim()) bold = true
    } else if (!(node instanceof Element && node.tagName === 'BR')) {
      return false
    }
  }
  return bold
}

export type DocxLinkAction =
  | { kind: 'anchor'; id: string }
  | { kind: 'external'; url: string }
  | { kind: 'none' }

/** What a click on a link in a Word document should do. The app window can't
 *  navigate, so web links open in the system browser and footnote links
 *  scroll within the panel. */
export function docxLinkAction(href: string | null): DocxLinkAction {
  if (!href) return { kind: 'none' }
  if (href.startsWith('#') && href.length > 1) {
    try {
      return { kind: 'anchor', id: decodeURIComponent(href.slice(1)) }
    } catch {
      return { kind: 'anchor', id: href.slice(1) }
    }
  }
  if (/^https?:\/\//i.test(href)) return { kind: 'external', url: href }
  return { kind: 'none' }
}
