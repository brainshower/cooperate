// Help colours — renderer token ownership
// Test Plan: hotkey-review §4.5
import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'

// Requirement: REQ-028 AC2. Only the help surfaces shall consume help colours.
test('T-U-27D.7.03 keeps help tokens out of unrelated components', () => {
  const root = new URL('../', import.meta.url)
  const uses = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(path => /\.(tsx?|css)$/.test(path) && !path.includes('.test.'))
    .filter(path => /var\(--help-/.test(readFileSync(new URL(path, root), 'utf8')))
  expect(uses.sort()).toStrictEqual(['help/QuickView.tsx', 'help/StartCard.tsx'])
})
