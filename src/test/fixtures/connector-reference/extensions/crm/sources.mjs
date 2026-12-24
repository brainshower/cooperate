// The CRM's external data source: the contacts sheet, in the fresh copy of the sample item.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'

export default ({ work }) => {
  const contract = JSON.parse(readFileSync(new URL('./sources/contacts.contract.json', import.meta.url), 'utf8'))
  return { contacts: spreadsheetConnector(join(work, 'contacts.xlsx'), contract) }
}
