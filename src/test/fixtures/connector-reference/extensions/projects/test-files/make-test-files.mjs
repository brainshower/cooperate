// Makes the edited copies of the user's workbook that the examples use, with the kit's variant(),
// which changes only what it names. Run from anywhere: node extensions/projects/test-files/make-test-files.mjs
import { variant } from '../../../kit/xlsx/variant.mjs'

const here = new URL('.', import.meta.url).pathname
const sample = new URL('../../../samples/projects/projects.xlsx', import.meta.url).pathname

// Row 5 highlighted: project P-102 (Website refresh) and milestone "Proofs to printer".
await variant(sample, here + 'board-highlighted.xlsx', async (v) => { await v.highlightRow('Board', 5) })

// Both lists end on row 7: the last two milestones (H8:K9) are emptied and the Milestones table
// shrunk to H3:K7. clearRow would empty the whole row, both lists, so this uses the raw XML.
await variant(sample, here + 'board-same-end.xlsx', async (v) => {
  const p = v.sheetPath('Board')
  v.set(p, (await v.get(p)).replace(/<c r="[H-K][89]"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, ''))
  v.set('xl/tables/table2.xml', (await v.get('xl/tables/table2.xml')).replace(/H3:K9/g, 'H3:K7'))
})
