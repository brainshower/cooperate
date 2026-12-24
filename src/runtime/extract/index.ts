import { orderPptxContent } from './pptxOrder'
import { preserveXlsxDates } from './xlsxDates'
import { recoverPdfColumns } from './pdfColumns'
import { preserveDocxSeparators } from './docxSeparators'
import { chapterStem, readEpubChapters, type EpubChapter } from './epubChapters'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import {
  OfficeParser,
  type OfficeContentNode,
  type SupportedFileType,
} from 'officeparser'
import { classifyDocument, failureReason, type FailureReason } from './classify'
import {
  buildSections,
  type DocumentSection,
  type SectionInput,
} from './handles'
export type { DocumentSection, SectionKind } from './handles'
export type { FailureReason } from './classify'
export type ExtractionResult =
  | {
      state: 'indexed'
      format: string
      text: string
      sections: DocumentSection[]
    }
  | { state: 'failed'; reason: FailureReason }
  | { state: 'skipped' }
// Ancestor text aggregates descendants and can omit nested cell blocks. Render
// children when present, and collect attached notes independently of inline runs.
function nodeText(root: OfficeContentNode): string {
  const notes: OfficeContentNode[] = []
  const seenNotes = new Set<OfficeContentNode>()
  const inline = new Set(['text', 'image', 'drawing', 'embed', 'break'])
  function render(node: OfficeContentNode): string {
    for (const note of node.notes || []) {
      if (!seenNotes.has(note)) {
        seenNotes.add(note)
        notes.push(note)
      }
    }
    if (node.type === 'break') return '\n'
    if (!node.children?.length) return node.text || ''
    if (node.type === 'row') return node.children.map(render).join('\t')
    let text = ''
    let previous: OfficeContentNode | undefined
    for (const child of node.children) {
      const body = render(child)
      if (previous && (!inline.has(previous.type) || !inline.has(child.type))) {
        if (!text.endsWith('\n') && !body.startsWith('\n')) text += '\n'
      }
      text += body
      previous = child
    }
    if (node.type === 'list') {
      const level = Math.min(20, Math.max(0, node.metadata?.indentation ?? 0))
      const marker = node.metadata?.listType === 'ordered' ? `${(node.metadata?.itemIndex ?? 0) + 1}.` : '•'
      return `${'  '.repeat(level)}${marker} ${text}`
    }
    return text
  }
  let text = render(root)
  // Rendering a note can discover notes inside its descendants. Iterate the
  // growing queue so each attached object is emitted once in this section.
  for (let index = 0; index < notes.length; index++) text += '\n' + render(notes[index])
  return text
}
// HTML-derived headings (html, markdown, epub) carry their title in child
// nodes rather than `text`; without this every such section is "Document".
const headingName = (node: OfficeContentNode): string =>
  (node.text || nodeText(node)).replace(/\s+/g, ' ').trim()
const numberOnly = /^[\d\s.:\-–—]*$/u
// One section per spine document (GAP-036). The name comes from the navigation
// document, else the first non-numeric heading (chapter numbers are often their
// own heading), else the file stem. Chapters with no text are dropped, and a
// heading-only chapter (a part divider, a title page) is carried forward into
// the chapter it introduces so the outline lists one entry per chapter and no
// section is empty. Front matter never absorbs a chapter: each chapter with a
// body keeps its own name and handle.
async function epubSections(chapters: EpubChapter[]): Promise<SectionInput[]> {
  const inputs: SectionInput[] = []
  let carried = ''
  for (const chapter of chapters) {
    const ast = await OfficeParser.parseOffice(Buffer.from(chapter.html, 'utf8'), {
      fileType: 'html',
      ocr: false,
      extractAttachments: false,
      ignoreNotes: false,
    })
    const blocks = ast.content.map(node => ({ node, text: nodeText(node).trim() })).filter(block => block.text)
    if (!blocks.length) continue
    const body = blocks.map(block => block.text).join('\n')
    const headings = blocks.filter(block => block.node.type === 'heading').map(block => headingName(block.node))
    if (blocks.every(block => block.node.type === 'heading')) {
      carried += (carried ? '\n' : '') + body
      continue
    }
    const name = chapter.navTitle || headings.find(heading => !numberOnly.test(heading)) || chapterStem(chapter.path)
    inputs.push({ kind: 'heading', name, text: carried ? carried + '\n' + body : body })
    carried = ''
  }
  if (carried) {
    const last = inputs.at(-1)
    if (last) last.text += '\n' + carried
    else inputs.push({ kind: 'heading', name: carried.split('\n')[0], text: carried })
  }
  return inputs
}
export async function extractDocument(
  path: string,
  source?: Buffer
): Promise<ExtractionResult> {
  try {
    const bytes = source ?? (await readFile(path))
    const classification = classifyDocument(path, bytes)
    if (classification === 'binary') return { state: 'skipped' }
    if (classification === 'unsupported')
      return { state: 'failed', reason: 'unsupported-format' }
    if (classification === 'text')
      return {
        state: 'indexed',
        format: 'text',
        ...buildSections([{ kind: 'document', text: bytes.toString('utf8') }]),
      }
    const extension = extname(path).slice(1).toLowerCase()
    if (extension === 'epub') {
      const chapters = readEpubChapters(bytes)
      if (chapters) {
        const inputs = await epubSections(chapters)
        return { state: 'indexed', format: 'epub', ...buildSections(inputs.length ? inputs : [{ kind: 'document', text: '' }]) }
      }
    }
    const ast = await OfficeParser.parseOffice(extension === 'docx' ? preserveDocxSeparators(bytes) : extension === 'xlsx' ? preserveXlsxDates(bytes) : bytes, {
      fileType: (extension === 'htm' ? 'html' : extension) as SupportedFileType,
      ocr: false,
      extractAttachments: false,
      ignoreNotes: false,
    })
    const pdfColumns = extension === 'pdf' ? await recoverPdfColumns(bytes, new Map(ast.content.filter(node => node.type === 'page').map((node, index) => [node.metadata?.pageNumber ?? index + 1, nodeText(node)]))) : new Map<number, string>()
    const inputs: SectionInput[] = []
    for (const node of extension === 'pptx' ? orderPptxContent(bytes, ast.content) : ast.content) {
      if (node.type === 'page' || node.type === 'slide')
        inputs.push({
          kind: node.type,
          number:
            node.type === 'page'
              ? node.metadata?.pageNumber
              : node.metadata?.slideNumber,
          text: node.type === 'page' ? pdfColumns.get(node.metadata?.pageNumber ?? inputs.length + 1) ?? nodeText(node) : nodeText(node),
        })
      else if (node.type === 'sheet')
        inputs.push({
          kind: 'sheet',
          name: node.metadata?.sheetName,
          text: nodeText(node),
        })
      else if (node.type === 'heading')
        inputs.push({ kind: 'heading', name: headingName(node), text: nodeText(node) })
      else {
        const last = inputs.at(-1)
        if (last) last.text += '\n' + nodeText(node)
        else inputs.push({ kind: 'document', text: nodeText(node) })
      }
    }
    const output = buildSections(
      inputs.length ? inputs : [{ kind: 'document', text: '' }]
    )
    if (ast.type === 'pdf' && !output.text.trim())
      return { state: 'failed', reason: 'no-text-layer' }
    return { state: 'indexed', format: ast.type, ...output }
  } catch (error) {
    return { state: 'failed', reason: failureReason(error) }
  }
}
