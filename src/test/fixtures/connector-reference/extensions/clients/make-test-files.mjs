// Makes the extension's test files, from the client list as CoOperate creates it (the engine's
// create(), from the contract) with the made-up test rows written through the engine:
// - test-files/clients-highlighted.xlsx: Cleo Diaz's row (row 4, mid-list) highlighted;
// - test-files/clients-notes-under.xlsx: a note typed in row 8, two rows under the list, so
//   there's no room to add a row.
// Run: node extensions/clients/make-test-files.mjs
import { readFileSync, rmSync, mkdirSync } from 'node:fs'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'
import { variant } from '../../kit/xlsx/variant.mjs'

const here = (p) => new URL(p, import.meta.url).pathname
const contract = JSON.parse(readFileSync(here('./sources/clients.contract.json'), 'utf8'))
mkdirSync(here('./test-files/'), { recursive: true })
const tmp = here('./test-files/.with-rows.xlsx')
rmSync(tmp, { force: true })
const c = spreadsheetConnector(tmp, contract)
await c.create({ title: 'Client list' })
await c.write(JSON.parse(readFileSync(here('./sources/clients.test-rows.json'), 'utf8')).map(fields => ({ op: 'add', fields })))
await variant(tmp, here('./test-files/clients-highlighted.xlsx'), (v) => v.highlightRow('Clients', 4))
await variant(tmp, here('./test-files/clients-notes-under.xlsx'), async (v) => {
  const p = v.sheetPath('Clients'); const xml = await v.get(p)
  v.set(p, xml.replace('</sheetData>', '<row r="8"><c r="A8" t="inlineStr"><is><t>Notes: call Ben about the spring order</t></is></c></row></sheetData>'))
})
rmSync(tmp)
for (const f of ['clients-highlighted', 'clients-notes-under']) console.log(f, (await spreadsheetConnector(here(`./test-files/${f}.xlsx`), contract).read()).map(r => r.id).join(', '))
