// Connects each source to its engine, over the copy CoOperate is testing (`work`).
// Both sources are lists on the same sheet (Board) of the same workbook, side by side.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spreadsheetConnector } from '../../kit/xlsx/spreadsheet-connector.mjs'

const contract = (name) => JSON.parse(readFileSync(new URL(`./sources/${name}.contract.json`, import.meta.url), 'utf8'))

export default ({ work }) => ({
  projects: spreadsheetConnector(join(work, 'projects.xlsx'), contract('projects')),
  milestones: spreadsheetConnector(join(work, 'projects.xlsx'), contract('milestones')),
})
