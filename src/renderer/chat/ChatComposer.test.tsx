// Test Plan: pi-agent-panel §4.3.10
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
test('T-U-097 removes composer stats controls and retains manual compaction', () => {
  const source = readFileSync('src/renderer/chat/ChatComposer.tsx', 'utf8')
  expect(source).not.toMatch(/StatsChip|ContextRing|Conversation stats/)
  expect(source).toContain('<CompactButton')
})
