// A made-up deck for build 4: a title slide, three content slides, a closing slide.
import PptxGenJS from 'pptxgenjs'
import { resolve } from 'node:path'
const pptx = new PptxGenJS(); pptx.layout = 'LAYOUT_WIDE'
const slides = [['Quarterly review', 'Made-up sample deck'], ['Where we are', '• Three launches shipped\n• Two in progress'], ['What changed', '• Pricing simplified\n• Onboarding shortened'], ['Next quarter', '• Self-serve signup\n• Partner programme'], ['Thank you', 'Questions?']]
for (const [title, body] of slides) { const s = pptx.addSlide(); s.addText(title, { x: 0.6, y: 0.5, w: 12, h: 1, fontSize: 36, bold: true }); s.addText(body, { x: 0.6, y: 1.8, w: 12, h: 4, fontSize: 22 }) }
await pptx.writeFile({ fileName: resolve(process.argv[2] ?? 'samples/deck-presenter/review.pptx') })
console.log('deck written')
