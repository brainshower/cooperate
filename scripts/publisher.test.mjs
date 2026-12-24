// Phase 20 (CoOperate Rename), REQ-019. Test Plan: cooperate-rename
// T-U-20.1.36: the publisher is Planorama Labs; CoOperate is under Apache-2.0, and Cate's MIT notice keeps the original holder.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { BRAND } from './brand.mjs'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
const license = read('LICENSE')

test('T-U-20.1.36 package.json names Planorama Labs as author, with no email', () => {
  expect(pkg.author).toStrictEqual({ name: 'Planorama Labs' })
})

test('T-U-20.1.36 the registry names Planorama Labs as copyright holder', () => {
  expect(BRAND.copyrightHolder).toBe('Planorama Labs')
})

// Requirement (draft): REQ-019 AC3: LICENSE shall be the Apache License 2.0 text, verbatim.
test('T-U-20.1.36 LICENSE is the Apache License 2.0, verbatim, and package.json and its lock say Apache-2.0', () => {
  // The SHA-256 of https://www.apache.org/licenses/LICENSE-2.0.txt (plan decision 13).
  expect(createHash('sha256').update(license).digest('hex')).toBe('cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30')
  expect(pkg.license).toBe('Apache-2.0')
  expect(lock.packages[''].license).toBe('Apache-2.0')
})

// Requirement (draft): REQ-019 AC3: Cate's MIT notice, with "Copyright (c) 2026 0-AI UG", shall be kept in resources/licenses/cate.txt and THIRD_PARTY_NOTICES.txt.
test.each(['resources/licenses/cate.txt', 'THIRD_PARTY_NOTICES.txt'])('T-U-20.1.36 Cate\'s MIT notice keeps the original holder in %s', (file) => {
  const text = read(file)
  expect(text).toContain('Copyright (c) 2026 0-AI UG')
  expect(text).toContain('Permission is hereby granted, free of charge, to any person obtaining a copy')
})

test('T-U-20.1.36 the package links point at the fork, not the upstream project', () => {
  for (const url of [pkg.repository.url, pkg.homepage, pkg.bugs.url]) {
    expect(url).toMatch(/^https:\/\/github\.com\/planoramadesign\/cooperate(\.git|\/|$)/)
    expect(url).not.toMatch(/0-AI-UG/i)
  }
})
