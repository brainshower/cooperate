// Generated two-page PDF with justified-style hyphenated line breaks.
// Independent synthetic text only; no business-corpus content is embedded.
//
// Page 1, one column:  `col-`/`lection` (soft hyphen, must rejoin),
//                      `cross-`/`site` (compound also set whole mid-line, keeps its hyphen),
//                      last line ends `quarter-`; page 2 opens `master` (page boundary, no join).
// Page 2, two columns: left column ends `zebra-`; right column opens `fish` (column boundary, no join).
const pageOne = [
  'The museum archive keeps every col-',
  'lection of field notes quite safe.',
  'Auditors flagged one serious cross-',
  'site scripting issue again today.',
  'A cross-site review is due Friday.',
  'The ship sailed with its quarter-',
]
const left = [
  'master asleep below the main deck.',
  'Left column prose continues along.',
  'The aquarium bought a new zebra-',
]
const right = [
  'fish tank for the front lobby now.',
  'Right column second sentence stays.',
  'Right column third sentence closes.',
]

const place = (lines: string[], x: number) => lines.map((line, row) =>
  `BT /F1 10 Tf 1 0 0 1 ${x} ${700 - row * 14} Tm (${line}) Tj ET`).join('\n')

export function hyphenatedPdf(): Buffer {
  return buildPdf([place(pageOne, 40), `${place(left, 40)}\n${place(right, 268)}`])
}

// One Courier page per content stream, on a 600x800 media box.
export function buildPdf(streams: string[]): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${streams.map((_, index) => `${5 + index * 2} 0 R`).join(' ')}] /Count ${streams.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Oblique >>',
    ...streams.flatMap((stream, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + index * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]),
  ]
  let data = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(data))
    data += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(data)
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(data)
}
