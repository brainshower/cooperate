// Builds a small Word document that uses every piece of formatting the
// Document panel keeps: Title / Subtitle / Heading / Quote styles, bold,
// italic, underline, highlight, strikethrough, centered and right-aligned
// paragraphs, a bold-only lead-in, a web link, a footnote and a table.
// Used by tests, and handy to open in the app when checking the viewer.

import JSZip from 'jszip'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export const SAMPLE_LINK_URL = 'https://example.com/brief'

const text = (value: string): string => `<w:t xml:space="preserve">${value}</w:t>`
const run = (value: string, props = ''): string => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${text(value)}</w:r>`

function paragraph(runs: string, { style, align }: { style?: string; align?: string } = {}): string {
  const props = `${style ? `<w:pStyle w:val="${style}"/>` : ''}${align ? `<w:jc w:val="${align}"/>` : ''}`
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs}</w:p>`
}

const cell = (value: string): string => `<w:tc>${paragraph(run(value))}</w:tc>`

const body = [
  paragraph(run('Formatting Sample'), { style: 'Title', align: 'center' }),
  paragraph(run('Everything the viewer keeps'), { style: 'Subtitle' }),
  paragraph(run('Inline formatting'), { style: 'Heading1' }),
  paragraph([
    run('Plain, '),
    run('bold', '<w:b/>'),
    run(', '),
    run('italic', '<w:i/>'),
    run(', '),
    run('underlined', '<w:u w:val="single"/>'),
    run(', '),
    run('highlighted', '<w:highlight w:val="yellow"/>'),
    run(', '),
    run('struck through', '<w:strike/>'),
    run(' and a footnote.'),
    '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>',
  ].join('')),
  paragraph(`${run('A web link: ')}<w:hyperlink r:id="rIdLink">${run('example brief', '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`),
  paragraph(run('Alignment'), { style: 'Heading1' }),
  paragraph(run('A centered paragraph.'), { align: 'center' }),
  paragraph(run('A right-aligned paragraph.'), { align: 'right' }),
  paragraph(run('A centered heading'), { style: 'Heading2', align: 'center' }),
  paragraph(run('Quotes and lead-ins'), { style: 'Heading1' }),
  paragraph(run('Design is how it works.'), { style: 'Quote' }),
  paragraph(run('Lead-in heading made with bold:', '<w:b/>')),
  paragraph(run('Body text under the lead-in.')),
  `<w:tbl><w:tr>${cell('Client')}${cell('Example Co')}</w:tr><w:tr>${cell('Contact')}${cell('Sam Lee')}</w:tr></w:tbl>`,
  '<w:sectPr/>',
].join('')

const style = (id: string, name: string, type = 'paragraph'): string =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`

const FILES: Record<string, string> = {
  '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
</Types>`,
  '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>
<Relationship Id="rIdNotes" Type="${R}/footnotes" Target="footnotes.xml"/>
<Relationship Id="rIdLink" Type="${R}/hyperlink" Target="${SAMPLE_LINK_URL}" TargetMode="External"/>
</Relationships>`,
  'word/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">
${style('Normal', 'Normal')}${style('Title', 'Title')}${style('Subtitle', 'Subtitle')}
${style('Heading1', 'heading 1')}${style('Heading2', 'heading 2')}${style('Quote', 'Quote')}
${style('Hyperlink', 'Hyperlink', 'character')}${style('FootnoteReference', 'footnote reference', 'character')}
</w:styles>`,
  'word/footnotes.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="${W}">
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
<w:footnote w:id="1">${paragraph(run('The footnote text, shown at the end.'))}</w:footnote>
</w:footnotes>`,
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`,
}

export async function buildFormattingSampleDocx(): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(FILES)) zip.file(name, content)
  return zip.generateAsync({ type: 'uint8array' })
}
