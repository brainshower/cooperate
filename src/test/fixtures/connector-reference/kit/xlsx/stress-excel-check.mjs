// After real actions on the stress round's Excel builds, does Excel open each file cleanly, and
// does it work out the formulas the engine carried, moved or left for it to recalculate?
// Uses POC 1's Excel check: alerts off, inside Excel's own folder, so nothing appears on screen.
import { readFileSync, cpSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runAction } from '../actions.mjs'
import { sourcesFor } from '../run-examples.mjs'
import { inspect } from './inspect.mjs'
import { excelOpens, cleanUp } from '../../../01-spreadsheet-libraries/src/excel-opens.mjs'

const ROOT = resolve(new URL('../..', import.meta.url).pathname)
const cases = [
  { ext: 'inventory', file: 'stock.xlsx', replace: 'stock-total-beside.xlsx', read: ['Stock', 'H3'], expect: 'total units, with the new item and the use counted',
    steps: [['add-item', { sku: 'TONER-K', name: 'Printer toner, black', location: 'Shelf A', quantity: 2, 'reorder-at': 1 }], ['use-stock', { sku: 'MILK-OAT', amount: 2 }]] },
  { ext: 'budget', file: 'budget.xlsx', replace: 'budget-room.xlsx', read: ['Budget', 'D10'], expect: 'the new category\'s Left, from its carried formula (200 − 35 = 165)',
    steps: [['add-category', { category: 'Gifts', planned: 200 }], ['record-spending', { category: 'Gifts', amount: 35 }]] },
  { ext: 'projects', file: 'projects.xlsx', read: ['Summary', 'B1'], expect: 'active projects, counted from the grown table (3)',
    steps: [['add-project', { code: 'P-105', name: 'Winter sale', owner: 'Alex', status: 'Active', due: '2027-02-15', milestones: [{ milestone: 'Sale brief', due: '2026-12-15' }] }], ['mark-milestone-done', { milestone: 'Launch' }]] },
  { ext: 'clients', file: 'clients.xlsx', create: true, read: ['Clients', 'A2'], expect: 'the first client, in the file CoOperate created',
    steps: [['add-client', { name: 'Fay Green', company: 'Green Gardens', email: 'fay@example.net', phone: '01632 960006' }], ['add-client', { name: 'Gil Hart', company: 'Hart & Co', email: 'gil@example.net' }]] },
]

for (const c of cases) {
  const dir = join(ROOT, 'extensions', c.ext)
  const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
  const code = (await import(join(dir, 'actions.mjs'))).default
  const work = join(ROOT, 'out', 'excel', c.ext)
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
  const sources = await sourcesFor(dir, schema, work)
  if (c.replace) cpSync(join(dir, 'test-files', c.replace), join(work, c.file))
  if (c.create) for (const [n, d] of Object.entries(schema.sources)) if (d.starts === 'new-file') await sources[n].create({ title: d.title })
  for (const [a, input] of c.steps) await runAction({ schema, code }, a, input, sources)
  const f = (await inspect(join(work, c.file))).features
  const x = excelOpens(join(work, c.file), c.read)
  const tables = Object.entries(f).filter(([k]) => k.startsWith('table:')).map(([k, v]) => `${k.slice(6)} ${v}`).join(', ')
  console.log(`${c.ext.padEnd(10)} Excel opens: ${x.opens}; ${c.read.join('!')} = ${x.value} (${c.expect})${tables ? `; tables: ${tables}` : ''}`)
}
cleanUp()
