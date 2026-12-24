// Connects each source to its engine, over the copy CoOperate is testing (`work`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jsonConnector } from '../../kit/json/json-connector.mjs'

const contract = (name) => JSON.parse(readFileSync(new URL(`./sources/${name}.contract.json`, import.meta.url), 'utf8'))

export default ({ work }) => ({
  books: jsonConnector(join(work, 'books.json'), contract('books')),
})
