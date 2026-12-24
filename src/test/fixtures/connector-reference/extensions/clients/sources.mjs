// Connects each source to its engine, over the copy CoOperate is testing (`work`). The client list
// starts without a file ("starts": "new-file" in the manifest): CoOperate creates clients.xlsx from
// the contract when the item is made, and until then the engine raises no-file. The call records
// need nothing here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'

const contract = (name) => JSON.parse(readFileSync(new URL(`./sources/${name}.contract.json`, import.meta.url), 'utf8'))

export default ({ work }) => ({
  clients: spreadsheetConnector(join(work, 'clients.xlsx'), contract('clients')),
})
