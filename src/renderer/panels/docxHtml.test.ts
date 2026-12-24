// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import mammoth from 'mammoth'
import { alignParagraph, convertDocxToHtml, docxLinkAction, tagDocxHtml, type Mammoth } from './docxHtml'
import { SAMPLE_LINK_URL, buildFormattingSampleDocx } from './docxFormattingSample'

// Tests run mammoth's Node build, which reads a Buffer; the app's browser build
// reads an ArrayBuffer. Bridge that so the real converter runs here.
const nodeMammoth = {
  transforms: (mammoth as unknown as Mammoth).transforms,
  convertToHtml: (input: { arrayBuffer: ArrayBuffer }, options: unknown) =>
    mammoth.convertToHtml({ buffer: Buffer.from(input.arrayBuffer) }, options as never),
} as unknown as Mammoth

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('tagDocxHtml: lead paragraphs', () => {
  it('marks a paragraph that is entirely bold', () => {
    expect(tagDocxHtml('<p><strong>Scalable Design System:</strong></p><p>Body text.</p>'))
      .toBe('<p class="docx-lead"><strong>Scalable Design System:</strong></p><p>Body text.</p>')
  })

  it('marks bold paragraphs inside table cells', () => {
    const html = '<table><tbody><tr><td><p><strong>Exclusions</strong></p></td></tr></tbody></table>'
    expect(tagDocxHtml(html)).toContain('<p class="docx-lead"><strong>Exclusions</strong></p>')
  })

  it('treats several bold runs and surrounding whitespace as one heading', () => {
    expect(tagDocxHtml('<p> <strong>Digital</strong> <strong>Strategy</strong> </p>'))
      .toContain('class="docx-lead"')
  })

  it('leaves a paragraph alone when bold is only a lead-in to normal text', () => {
    const html = '<p><strong>Client buyers:</strong> senior HR leaders</p>'
    expect(tagDocxHtml(html)).toBe(html)
  })

  it('leaves a bold label followed by a line break and normal text alone', () => {
    const html = '<p><strong>PURPOSE</strong><br>Description of project</p>'
    expect(tagDocxHtml(html)).toBe(html)
  })

  it('leaves paragraphs with links, italics or other inline markup alone', () => {
    const html = '<p><strong>See</strong><a href="https://example.com">this</a></p><p><em>Note</em></p>'
    expect(tagDocxHtml(html)).toBe(html)
  })

  it('ignores empty and whitespace-only bold paragraphs', () => {
    const html = '<p><strong> </strong></p><p></p>'
    expect(tagDocxHtml(html)).toBe(html)
  })

  it('returns empty input unchanged', () => {
    expect(tagDocxHtml('')).toBe('')
  })
})

describe('convertDocxToHtml with the formatting sample', () => {
  let doc: Document

  beforeAll(async () => {
    const html = await convertDocxToHtml(nodeMammoth, arrayBufferOf(await buildFormattingSampleDocx()))
    doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  })

  const text = (selector: string): string | undefined => doc.querySelector(selector)?.textContent ?? undefined

  it('keeps the Title style as a large heading, centered as in Word', () => {
    expect(doc.querySelector('h1.docx-title')?.className).toBe('docx-title docx-center')
    expect(text('h1.docx-title')).toBe('Formatting Sample')
  })

  it('keeps the Subtitle style', () => {
    expect(text('p.docx-subtitle')).toBe('Everything the viewer keeps')
  })

  it('keeps bold, italic, underline, highlight and strikethrough', () => {
    expect(text('strong')).toBe('bold')
    expect(text('em')).toBe('italic')
    expect(text('u')).toBe('underlined')
    expect(text('mark')).toBe('highlighted')
    expect(text('s')).toBe('struck through')
  })

  it('keeps centered and right-aligned paragraphs and headings', () => {
    expect(text('p.docx-center')).toBe('A centered paragraph.')
    expect(text('p.docx-right')).toBe('A right-aligned paragraph.')
    expect(text('h2.docx-center')).toBe('A centered heading')
  })

  it('leaves paragraphs without alignment unclassed', () => {
    const plain = [...doc.querySelectorAll('p')].find((p) => p.textContent === 'Body text under the lead-in.')
    expect(plain?.className).toBe('')
  })

  it('turns the Quote style into a blockquote', () => {
    expect(text('blockquote p')).toBe('Design is how it works.')
  })

  it('marks the bold-only paragraph as a lead-in', () => {
    expect(text('p.docx-lead')).toBe('Lead-in heading made with bold:')
  })

  it('keeps the web link and the footnote with links both ways', () => {
    expect(doc.querySelector(`a[href="${SAMPLE_LINK_URL}"]`)?.textContent).toBe('example brief')
    expect(doc.querySelector('a[href="#footnote-1"]')).not.toBeNull()
    const notes = doc.querySelector('ol.docx-notes')
    expect(notes?.querySelector('li#footnote-1')?.textContent).toContain('The footnote text, shown at the end.')
    expect(notes?.querySelector('a[href="#footnote-ref-1"]')).not.toBeNull()
  })

  it('keeps the table', () => {
    expect([...doc.querySelectorAll('td')].map((td) => td.textContent)).toStrictEqual(['Client', 'Example Co', 'Contact', 'Sam Lee'])
  })

  it('rejects bytes that are not a Word document', async () => {
    await expect(convertDocxToHtml(nodeMammoth, arrayBufferOf(new TextEncoder().encode('not a zip'))))
      .rejects.toThrow()
  })
})

describe(alignParagraph, () => {
  it('renames a centered or right-aligned paragraph so the style map can keep its alignment', () => {
    expect(alignParagraph({ styleName: null, alignment: 'center' }).styleName).toBe('normal (cate center)')
    expect(alignParagraph({ styleName: 'Heading 2', alignment: 'right' }).styleName).toBe('heading 2 (cate right)')
    expect(alignParagraph({ styleName: 'Title', alignment: 'end' }).styleName).toBe('title (cate right)')
  })

  it('leaves left, justified and unaligned paragraphs alone', () => {
    for (const alignment of ['left', 'start', 'both', null, undefined]) {
      const paragraph = { styleName: 'Normal', alignment }
      expect(alignParagraph(paragraph)).toBe(paragraph)
    }
  })

  it('leaves list items alone so they stay in their list', () => {
    const paragraph = { styleName: 'Normal', alignment: 'center', numbering: { level: '0' } }
    expect(alignParagraph(paragraph)).toBe(paragraph)
  })

  it('leaves custom and list styles alone', () => {
    for (const styleName of ['List Paragraph', 'Client Name Field', 'Quote']) {
      const paragraph = { styleName, alignment: 'center' }
      expect(alignParagraph(paragraph)).toBe(paragraph)
    }
  })
})

describe('tagDocxHtml: footnotes', () => {
  it('marks a list made only of footnotes or endnotes', () => {
    expect(tagDocxHtml('<ol><li id="footnote-1"></li><li id="endnote-2"></li></ol>')).toContain('<ol class="docx-notes">')
  })

  it('leaves ordinary numbered lists alone', () => {
    const html = '<ol><li>One</li><li id="footnote-1">Two</li></ol><ol></ol>'
    expect(tagDocxHtml(html)).toBe(html)
  })
})

describe(docxLinkAction, () => {
  it('opens web links in the system browser', () => {
    expect(docxLinkAction('https://example.com/a?b=1')).toStrictEqual({ kind: 'external', url: 'https://example.com/a?b=1' })
    expect(docxLinkAction('HTTP://example.com')).toStrictEqual({ kind: 'external', url: 'HTTP://example.com' })
  })

  it('scrolls to an anchor inside the document', () => {
    expect(docxLinkAction('#footnote-1')).toStrictEqual({ kind: 'anchor', id: 'footnote-1' })
    expect(docxLinkAction('#Section%202')).toStrictEqual({ kind: 'anchor', id: 'Section 2' })
    expect(docxLinkAction('#bad%E0%A4')).toStrictEqual({ kind: 'anchor', id: 'bad%E0%A4' })
  })

  it('does nothing for other links', () => {
    for (const href of [null, '', '#', 'mailto:sam@example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'brief.docx']) {
      expect(docxLinkAction(href)).toStrictEqual({ kind: 'none' })
    }
  })
})
