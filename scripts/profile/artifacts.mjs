import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import path from 'node:path'
export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n')
  renameSync(temp, file)
}
export const escapeCell = value => String(value ?? 'unavailable').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
