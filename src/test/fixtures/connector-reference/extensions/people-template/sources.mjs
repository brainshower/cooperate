import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'

export default ({ work }) => ({ people: spreadsheetConnector(join(work, 'contacts.xlsx'), JSON.parse(readFileSync(new URL('./sources/people.contract.json', import.meta.url), 'utf8'))) })
