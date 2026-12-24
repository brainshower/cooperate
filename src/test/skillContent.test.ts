// Test Plan: map-panel §4.2.29
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { applyBrandTokens, BRAND } from '../shared/brand'
const file = path.resolve('resources/skills/cooperate-map/SKILL.md')
test('T-U-5B.2.118 cooperate-map ships as a folder-plus-SKILL.md', () => {
  expect(fs.existsSync(file)).toBe(true)
  expect(applyBrandTokens(fs.readFileSync(file, 'utf8'))).toMatch(new RegExp(`^---\nname: ${BRAND.pinned.skillPrefix}map\n`))
})
test('T-U-5B.2.119 all five authoring rules exist in the required order', () => {
  const source = fs.readFileSync(file, 'utf8')
  const rules = ['one short paragraph', 'Titles are claims, not labels', 'Shape before content', 'Write per node, never wholesale', 'Check archived nodes before proposing into a populated branch']
  const indices = rules.map(rule => source.indexOf(rule))
  expect(indices.every(index => index >= 0)).toBe(true)
  expect(indices).toStrictEqual([...indices].sort((a, b) => a - b))
})
