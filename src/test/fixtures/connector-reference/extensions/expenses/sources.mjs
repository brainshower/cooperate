// Connects the expenses source to the CSV engine, over the copy CoOperate is testing (`work`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { csvConnector } from '../../kit/csv/csv-connector.mjs'

const contract = (name) => JSON.parse(readFileSync(new URL(`./sources/${name}.contract.json`, import.meta.url), 'utf8'))

export default ({ work }) => {
  const c = contract('expenses')
  // `contract` is passed along so a choice input can take its list from the contract
  // ("from": "expenses.category"): the CSV connector doesn't expose it itself.
  return { expenses: { ...csvConnector(join(work, 'expenses.csv'), c), contract: c } }
}
