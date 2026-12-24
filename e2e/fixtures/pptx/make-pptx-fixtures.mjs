// PPTX Presentations — makes the committed deck fixtures (Test Plan §3), and
// long.pptx for PDF Thumbnails (its Test Plan §3).
// Run from cate/: node e2e/fixtures/pptx/make-pptx-fixtures.mjs [file …]
// With file names, only those fixtures are written.
// There is no PowerPoint-saved fixture (Test Plan §3): the PowerPoint-authored
// round trip is checked in the real app on real decks (T-M-001).
import { Buffer } from 'node:buffer'
import console from 'node:console'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { PptxTs } from 'pptx-ts'

const here = dirname(fileURLToPath(import.meta.url))

/** colors.pptx: 4 slides, 16:9, a full-slide solid colour each; slide 3 hidden. */
async function colors() {
  const pptx = new PptxTs()
  pptx.layout = 'LAYOUT_16x9'
  const fills = [['FF0000', 'Red slide'], ['00FF00', 'Green slide'], ['0000FF', 'Blue slide'], ['FFFF00', 'Yellow slide']]
  fills.forEach(([color, title], i) => {
    const slide = pptx.addSlide()
    slide.background = { color }
    slide.addText(title, { x: 0.5, y: 0.3, w: 9, h: 0.8, fontSize: 28, color: '000000', objectName: 'Title' })
    if (i === 2) slide.hidden = true
  })
  return pptx.toBytes()
}

/** brand.potx: one master with two named layouts and an example slide per layout. */
async function brand() {
  const pptx = new PptxTs()
  pptx.layout = 'LAYOUT_16x9'
  pptx.defineSlideMaster({
    title: 'Title Slide',
    background: { color: '0B3D2E' },
    objects: [
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 1.8, w: 8.8, h: 1.2, fontSize: 40, color: 'FFFFFF', bold: true }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.6, y: 3.1, w: 8.8, h: 0.8, fontSize: 18, color: 'D8F3E8' }, text: '' } },
    ],
  })
  pptx.defineSlideMaster({
    title: 'Title and Content',
    background: { color: 'FFFFFF' },
    objects: [
      { rect: { x: 0, y: 0, w: 10, h: 0.25, fill: { color: '0B3D2E' } } },
      { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.5, w: 8.8, h: 0.9, fontSize: 30, color: '0B3D2E', bold: true }, text: '' } },
      { placeholder: { options: { name: 'body', type: 'body', x: 0.6, y: 1.5, w: 8.8, h: 3.6, fontSize: 18, color: '333333' }, text: '' } },
    ],
  })
  const cover = pptx.addSlide({ masterTitle: 'Title Slide' })
  cover.addText('Example title', { placeholder: 'title' })
  cover.addText('Example subtitle', { placeholder: 'body' })
  const content = pptx.addSlide({ masterTitle: 'Title and Content' })
  content.addText('Example heading', { placeholder: 'title' })
  content.addText('Example body text', { placeholder: 'body' })
  // A real .potx: the main part has the template content type.
  const files = unzipSync(await pptx.toBytes())
  files['[Content_Types].xml'] = strToU8(strFromU8(files['[Content_Types].xml']).replace(
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
    'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml'))
  return zipSync(files)
}

/** long.pptx: 120 slides, 16:9, each a solid colour with its number as the title (PDF Thumbnails). */
async function long() {
  const pptx = new PptxTs()
  pptx.layout = 'LAYOUT_16x9'
  const colors = ['C0392B', '27AE60', '2980B9', 'F1C40F', '8E44AD', '16A085', 'D35400', '7F8C8D']
  for (let i = 1; i <= 120; i++) {
    const slide = pptx.addSlide()
    slide.background = { color: colors[(i - 1) % colors.length] }
    slide.addText(String(i), { x: 0.5, y: 0.3, w: 9, h: 1.2, fontSize: 60, color: 'FFFFFF', bold: true, objectName: 'Title' })
  }
  return pptx.toBytes()
}

/** logo.png: 64×64 solid PNG (a minimal valid file). */
function logo() {
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAQ0lEQVR4nO3PMQ0AIBDAQGRXAgaQQcLCxfp7Npqm15fNAeb/hoJXNtT8vKHg1Q01P29o8OqGmp83NHh1Q83PGxq8uuEDrnxoeU6MFmAAAAAASUVORK5CYII=', 'base64')
}

const makers = {
  'colors.pptx': colors,
  'brand.potx': brand,
  'long.pptx': long,
  'logo.png': logo,
  'not-a-deck.pptx': () => Buffer.from('This is not a PowerPoint file.\n'),
}
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(makers)
for (const name of wanted) await writeFile(join(here, name), await makers[name]())
console.log('wrote', wanted.join(', '))
