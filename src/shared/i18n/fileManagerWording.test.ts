// Test Plan: window-top-declutter §4.1.3
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

test('T-U-003 names Finder only in the macOS locale value', () => {
  const directory = join(__dirname, 'locales/en')
  const matches = readdirSync(directory)
    .filter(file => file.endsWith('.json'))
    .flatMap(file => readFileSync(join(directory, file), 'utf8').split('\n')
      .filter(line => /finder/i.test(line))
      .map(line => [file, line.trim()]))
  expect(matches).toStrictEqual([['common.json', '"darwin": "Reveal in Finder",']])
})
