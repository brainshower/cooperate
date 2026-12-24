// Test Plan: external-tools §4.5.5
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('T-U-21b.1.07 teaches the agent when to call directly, script and batch', () => {
  const prompt = readFileSync(new URL('./SYSTEM.md', import.meta.url), 'utf8')
  expect(prompt).toContain('Call the service action directly for a single operation')
  expect(prompt).toContain('repeat the same service action or need to filter results or make a decision')
  expect(prompt).toMatch(/several sends that Ask first, submit them with .* tool call-many/)
})

test('T-U-21b.1.08 ships worked examples for loops, decisions, filtering and refused calls', () => {
  const skill = readFileSync(new URL('../../../resources/skills/cooperate-cli/SKILL.md', import.meta.url), 'utf8')
  const examples = (skill.split('## Scripting with External tools')[1] ?? '').split('```sh\n').slice(1)
    .map(block => block.split('```')[0])
  expect(examples).toHaveLength(4)
  expect(examples[0]).toMatch(/for id in [^\n]+; do[\s\S]*tool call .* --json -[\s\S]*done/)
  expect(examples[1]).toMatch(/if \[.*length.*-eq 0[\s\S]*tool call[\s\S]*else[\s\S]*fi/)
  expect(examples[2]).toMatch(/jq .*select\(.+\).*\[:5\]/)
  expect(examples[3]).toMatch(/tool call-many .*--jsonl[\s\S]*case "\$\?"[\s\S]*\n[ \t]+2\)/)
})
