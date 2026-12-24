import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { csvConnector } from '../../kit/csv/csv-connector.mjs'

export default ({ work }) => ({ people: csvConnector(join(work, 'people.csv'), JSON.parse(readFileSync(new URL('./sources/people.contract.json', import.meta.url), 'utf8'))) })
