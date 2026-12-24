import { readFile } from 'node:fs/promises'
import { OfficeParser } from 'officeparser'
import { expect, vi, test } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { extractDocument } from './index'
function zip(files: Record<string, string>): Buffer {
  return Buffer.from(
    zipSync(
      Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))
    )
  )
}
const contentTypes =
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'
test('T-I-001/002: extracts DOCX headings deterministically without network', async () => {
  const data = zip({
    '[Content_Types].xml': contentTypes,
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p><w:p><w:r><w:t>Negotiation alpha</w:t></w:r></w:p></w:body></w:document>',
  })
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('network forbidden')
  })
  const result = await extractDocument('a.docx', data)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.text).toContain('Negotiation alpha')
    expect(result.sections[0].section).toBe('h:plan')
  }
  await expect(extractDocument('a.docx', data)).resolves.toStrictEqual(result)
  expect(fetch).not.toHaveBeenCalled()
})
test('T-I-003 indexes captions, skips binary, and contains corrupt/legacy failures', async () => {
  await expect(extractDocument('a.srt', Buffer.from('caption'))).resolves.toMatchObject({
    state: 'indexed',
    text: 'caption',
  })
  await expect(extractDocument('a.zip', Buffer.from([80, 0]))).resolves.toStrictEqual({
    state: 'skipped',
  })
  await expect(extractDocument('a.doc', Buffer.from('legacy'))).resolves.toStrictEqual({
    state: 'failed',
    reason: 'unsupported-format',
  })
  await expect(extractDocument('a.docx', Buffer.from('broken'))).resolves.toStrictEqual({
    state: 'failed',
    reason: 'corrupt',
  })
})
test('T-I-001 PPTX speaker notes belong to their slide', async () => {
  const shape = (text: string) =>
    `<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>`
  const namespaces =
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'ppt/presentation.xml': `<p:presentation ${namespaces}/>`,
    'ppt/slides/slide1.xml': `<p:sld ${namespaces}>${shape('Visible alpha')}</p:sld>`,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes ${namespaces}>${shape('Speaker secret')}</p:notes>`,
  })
  const result = await extractDocument('a.pptx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.sections[0].section).toBe('slide-1')
    expect(result.sections[0].text).toContain('Speaker secret')
    expect(result.text).toContain('Visible alpha')
  }
})
test('T-I-001 XLSX indexes every named sheet and cell', async () => {
  const sheet = (text: string) =>
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Forecast" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/><Relationship Id="rId2" Target="worksheets/sheet2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet('Budget alpha'),
    'xl/worksheets/sheet2.xml': sheet('Forecast beta'),
  })
  const result = await extractDocument('a.xlsx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.sections.map((section) => section.section)).toStrictEqual([
      'sheet:Budget',
      'sheet:Forecast',
    ])
    expect(result.text).toContain('Budget alpha')
    expect(result.text).toContain('Forecast beta')
  }
})
function pdf(text?: string, rawStream?: string): Buffer {
  const stream = rawStream ?? (text ? `BT /F1 12 Tf 40 100 Td (${text}) Tj ET` : '')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]
  return pdfObjects(objects)
}
function pdfObjects(objects: string[]): Buffer {
  let data = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(data))
    data += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(data)
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(data)
}
test('T-I-001/T-I-003: PDF page extraction and no-text failure without OCR', async () => {
  const result = await extractDocument('a.pdf', pdf('PDF negotiation'))
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.sections[0].section).toBe('p1')
    expect(result.text).toContain('PDF negotiation')
  }
  await expect(extractDocument('scan.pdf', pdf())).resolves.toStrictEqual({
    state: 'failed',
    reason: 'no-text-layer',
  })
})
test('T-I-001/002: preserves inline text, descendant footnotes, and nested table cells once with stable offsets', async () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
  const data = zip({
    '[Content_Types].xml': contentTypes,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p><w:p><w:r><w:t>nego</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>ti</w:t><w:footnoteReference w:id="1"/></w:r><w:r><w:t>ation</w:t></w:r></w:p><w:tbl><w:tr><w:tc>${paragraph('First cell paragraph')}${paragraph('Second cell paragraph')}<w:tbl><w:tr><w:tc>${paragraph('Nested unique token')}</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl></w:body></w:document>`,
    'word/footnotes.xml': `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1">${paragraph('Footnote unique token')}</w:footnote></w:footnotes>`,
  })
  const result = await extractDocument('nested.docx', data)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.text).toContain('negotiation')
    expect(result.text).toContain('First cell paragraph\nSecond cell paragraph\nNested unique token')
    expect(result.text.match(/Footnote unique token/g)).toHaveLength(1)
    for (const section of result.sections) expect(result.text.split('\n').slice(section.startLine - 1, section.endLine).join('\n')).toBe(section.text)
  }
  await expect(extractDocument('nested.docx', data)).resolves.toStrictEqual(result)
})

test('T-I-003 actual encrypted PDF reports password-required and has valid decryptable content', async () => {
  const fixture = new URL('./fixtures/password-required.pdf', import.meta.url)
  const bytes = await readFile(fixture)
  await expect(extractDocument(fixture.pathname)).resolves.toStrictEqual({ state: 'failed', reason: 'password-protected' })
  const ast = await OfficeParser.parseOffice(bytes, { fileType: 'pdf', password: 'reader-secret', ocr: false, extractAttachments: false })
  expect((await ast.to('text')).value).toContain('Encrypted negotiation')
})


test('T-I-001 DOCX soft breaks, carriage returns and tabs retain separators without splitting formatted words', async () => {
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>alphaword</w:t><w:br/><w:t>betaword</w:t><w:tab/><w:t>gammaword</w:t><w:cr/><w:t>deltaword</w:t></w:r><w:r><w:t> nego</w:t></w:r><w:r><w:t>ti</w:t></w:r><w:r><w:t>ation</w:t></w:r></w:p></w:body></w:document>',
  })
  const original = Buffer.from(bytes)
  const result = await extractDocument('breaks.docx', bytes)
  expect(result).toMatchObject({ state: 'indexed', text: 'alphaword\nbetaword\tgammaword\ndeltaword negotiation' })
  expect(bytes).toStrictEqual(original)
  await expect(extractDocument('breaks.docx', bytes)).resolves.toStrictEqual(result)
})


test('T-I-003 DOCX separator normalization does not repair a truncated archive into an indexed document', async () => {
  const bytes = zip({ '[Content_Types].xml': contentTypes, 'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>alpha</w:t><w:br/><w:t>beta</w:t></w:r></w:p></w:body></w:document>' })
  await expect(extractDocument('truncated.docx', bytes.subarray(0, bytes.length - 22))).resolves.toStrictEqual({ state: 'failed', reason: 'corrupt' })
})

// Authored drawing order is column-major, with a 12pt gutter.
// Independent generated text only; no business-corpus content is embedded.
test('narrow PDF gutters preserve column-major prose without merged words', async () => {
  const left = ['Left column first sentence ends here.', 'Left column second sentence is here.', 'Left column third sentence ends now.']
  const right = ['Right column first sentence starts.', 'Right column second sentence stays.', 'Right column third sentence closes.']
  const stream = [left, right].flatMap((lines, column) => lines.map((line, row) =>
    `BT /F1 10 Tf 1 0 0 1 ${40 + column * 228} ${700 - row * 14} Tm (${line}) Tj ET`)).join('\n')
  const bytes = Buffer.from(pdf(undefined, stream).toString().replace('/BaseFont /Helvetica', '/BaseFont /Courier  '))
  const result = await extractDocument('narrow-columns.pdf', bytes)
  expect(result.state).toBe('indexed')
  if (result.state !== 'indexed') return
  const text = result.text.replace(/\s+/g, ' ').trim()
  expect(text).toBe([...left, ...right].join(' '))
  expect(result.sections[0].section).toBe('p1')
})

test('XLSX styled numeric dates retain date meaning and ordinary numbers remain numbers', async () => {
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Dates" sheetId="1"/></sheets></workbook>',
    'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1"><v>45292</v></c></row></sheetData></worksheet>',
  })
  const result = await extractDocument('dates.xlsx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') expect(result.text).toContain('2024-01-01\t45292')
})

test('tagged PDF reference list labels survive text extraction', async () => {
  const stream = '/Lbl <</MCID 0>> BDC BT /F1 11 Tf 40 700 Td ([21]) Tj ET EMC\n/LBody <</MCID 1>> BDC BT /F1 11 Tf 75 700 Td (First independent reference title.) Tj ET EMC'
  const bytes = pdfObjects([
    '<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot 6 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /StructParents 0 /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /StructTreeRoot /K [7 0 R] /ParentTree 11 0 R >>',
    '<< /Type /StructElem /S /L /P 6 0 R /K [8 0 R] >>',
    '<< /Type /StructElem /S /LI /P 7 0 R /K [9 0 R 10 0 R] >>',
    '<< /Type /StructElem /S /Lbl /P 8 0 R /Pg 3 0 R /K 0 >>',
    '<< /Type /StructElem /S /LBody /P 8 0 R /Pg 3 0 R /K 1 >>',
    '<< /Nums [0 [9 0 R 10 0 R]] >>',
  ])
  const result = await extractDocument('references.pdf', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') expect(result.text.replace(/\s+/g, ' ').trim()).toBe('[21] First independent reference title.')
})

test('PPTX notes follow relationships and slide handles follow presentation order', async () => {
  const shape = (text: string) => `<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>`
  const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="10" r:id="rId2"/><p:sldId id="11" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml" Type="slide"/><Relationship Id="rId2" Target="slides/slide2.xml" Type="slide"/></Relationships>',
    'ppt/slides/slide1.xml': `<p:sld ${ns}>${shape('Second displayed slide')}</p:sld>`,
    'ppt/slides/slide2.xml': `<p:sld ${ns}>${shape('First displayed slide')}</p:sld>`,
    'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="rId1" Target="../notesSlides/notesSlide1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml': `<p:notes ${ns}>${shape('Notes for first displayed slide')}</p:notes>`,
  })
  const result = await extractDocument('reordered.pptx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state !== 'indexed') return
  expect(result.sections[0]).toMatchObject({ section: 'slide-1', text: expect.stringContaining('First displayed slide') })
  expect(result.sections[0].text).toContain('Notes for first displayed slide')
  expect(result.sections[1].text).not.toContain('Notes for first displayed slide')
})

test('DOCX numbered list labels are readable', async () => {
  const list = (text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${list('First item')}${list('Second item')}</w:body></w:document>`,
    'word/numbering.xml': '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
  })
  const result = await extractDocument('list.docx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') expect(result.text).toBe('1. First item\n2. Second item')
})

test('an empty date-styled XLSX cell cannot consume the following shared-string cell', async () => {
  const bytes = zip({
    '[Content_Types].xml': contentTypes,
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Dates" sheetId="1"/></sheets></workbook>',
    'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/sharedStrings.xml': '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Keep label</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>45292</v></c><c r="B1" s="1"/></row><row r="2"><c r="A2" t="s"><v>0</v></c></row></sheetData></worksheet>',
  })
  const result = await extractDocument('empty-date.xlsx', bytes)
  expect(result.state).toBe('indexed')
  if (result.state === 'indexed') {
    expect(result.text).toContain('2024-01-01')
    expect(result.text).toContain('Keep label')
  }
})

// A generated EPUB with known chapter titles. Every spine document
// becomes one section named from toc.ncx, else its first title heading, so the
// search→read contract (REQ-012) points at a chapter, not a positional slot.
function epub(): Buffer {
  const doc = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`
  const nav = (title: string, file: string) => `<navPoint id="${file}"><navLabel><text>${title}</text></navLabel><content src="Text/${file}#top"/></navPoint>`
  return zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Generated Novel</dc:title></metadata><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="title" href="Text/titlepage.xhtml" media-type="application/xhtml+xml"/>
      <item id="c0" href="Text/0001.html" media-type="application/xhtml+xml"/>
      <item id="c1" href="Text/0002.html" media-type="application/xhtml+xml"/>
      <item id="c2" href="Text/0003.html" media-type="application/xhtml+xml"/>
      <item id="c3" href="Text/0004.html" media-type="application/xhtml+xml"/>
      <item id="c4" href="Text/0005.html" media-type="application/xhtml+xml"/>
      <item id="c5" href="Text/0006.html" media-type="application/xhtml+xml"/>
      <item id="c6" href="Text/0007.html" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="title"/><itemref idref="c0"/><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/><itemref idref="c4"/><itemref idref="c5"/><itemref idref="c6"/></spine></package>`,
    'OEBPS/toc.ncx': `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>${nav('Copyright', '0001.html')}${nav('First Light', '0002.html')}${nav('Part Two', '0004.html')}${nav('Second Wind', '0005.html')}${nav('Third Time', '0007.html')}</navMap></ncx>`,
    'OEBPS/Text/titlepage.xhtml': doc('<h1 class="title-page-title">Generated Novel</h1><h3>A Test Romance</h3>'),
    'OEBPS/Text/0001.html': doc('<p>Copyright 2026 by Nobody. All rights reserved.</p>'),
    'OEBPS/Text/0002.html': doc('<h2 class="element-number">1</h2><h1 class="title1">First Light</h1><p>Dawn broke over the harbour and the gulls began.</p>'),
    'OEBPS/Text/0003.html': doc('<p></p>'),
    'OEBPS/Text/0004.html': doc('<h1 class="part">Part Two</h1>'),
    'OEBPS/Text/0005.html': doc('<h2 class="element-number">2</h2><h1 class="title1">Second Wind</h1><p>The ferry was late again and nobody minded.</p>'),
    'OEBPS/Text/0006.html': doc('<h2 class="element-number">3</h2><h1 class="title1">Second Wind</h1><p>A second chapter that reuses its title.</p>'),
    'OEBPS/Text/0007.html': doc('<p>The last chapter has no heading of its own.</p>'),
  })
}

test('EPUB sections carry chapter titles, distinct handles and no empty bodies', async () => {
  const result = await extractDocument('novel.epub', epub())
  expect(result.state).toBe('indexed')
  if (result.state !== 'indexed') return
  const handles = result.sections.map((s) => s.section)
  const labels = result.sections.map((s) => s.label)
  expect(new Set(handles).size).toBe(handles.length)
  expect(new Set(labels).size).toBeGreaterThan(2)
  for (const section of result.sections) expect(section.text.trim().length).toBeGreaterThan(1)
  expect(labels).toStrictEqual(['§ Copyright', '§ First Light', '§ Second Wind', '§ Second Wind', '§ Third Time'])
  expect(handles).toStrictEqual(['h:copyright', 'h:first-light', 'h:second-wind', 'h:second-wind-2', 'h:third-time'])
  const first = result.sections.find((s) => s.section === 'h:first-light')!
  expect(first.text).toContain('Dawn broke over the harbour')
  // The heading-only title page is front matter; it folds into the copyright
  // page and never swallows the first real chapter.
  expect(result.sections[0].text).toContain('Generated Novel')
  expect(result.sections[0].text).not.toContain('Dawn broke')
  // The heading-only "Part Two" page is merged into the chapter it introduces.
  const second = result.sections.find((s) => s.section === 'h:second-wind')!
  expect(second.text).toContain('Part Two')
  expect(second.text).toContain('The ferry was late again')
  expect(result.sections.find((s) => s.section === 'h:third-time')!.text).toContain('no heading of its own')
})
