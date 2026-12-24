// Connects the budget source to the spreadsheet engine, over the copy CoOperate is testing (`work`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'

const contract = (name) => JSON.parse(readFileSync(new URL(`./sources/${name}.contract.json`, import.meta.url), 'utf8'))

export default ({ work }) => ({
  budget: spreadsheetConnector(join(work, 'budget.xlsx'), contract('budget')),
})
