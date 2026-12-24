import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'

test('pins userData before importing any other module', () => {
  const source = readFileSync(resolve(__dirname, 'index.ts'), 'utf8')
  expect(source.match(/^import\s+.*$/m)?.[0]).toBe("import './pinUserData'")
})
