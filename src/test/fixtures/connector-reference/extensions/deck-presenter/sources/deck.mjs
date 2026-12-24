// The deck's contract and parser: the hook the document engine needs. The parser is Deck
// Presenter's own (lib/pptx.js), unchanged; the summary is what its actions and help need.
import { parsePptx } from '../lib/pptx.js'

const titleOf = (slide) => {
  for (const it of slide.items ?? []) for (const p of it.paras ?? []) { const t = (p.runs ?? []).map(r => r[0]).join('').trim(); if (t) return t }
  return null
}
export const contract = {
  format: 'pptx',
  summarize: (doc, { title }) => ({ title, slides: doc.slides.length, titles: doc.slides.map(titleOf) }),
  rules: [{ problem: 'The deck has no slides.', test: (s) => s.slides > 0 }],
}
export const parse = parsePptx
