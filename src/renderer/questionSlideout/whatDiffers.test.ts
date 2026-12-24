// Test Plan: external-tools §4.5.4
import { expect, test } from 'vitest'
import { whatDiffers } from './whatDiffers'

test('T-U-21b.1.06 finds changed and missing fields across calls', () => {
  expect(whatDiffers([
    { to: 'one@example.invalid', subject: 'Hello', body: { text: 'Same' } },
    { to: 'two@example.invalid', subject: 'Hello', body: { text: 'Same' }, attachment: 'extra.pdf' },
  ])).toStrictEqual(['to', 'attachment'])
  expect(whatDiffers([{ subject: 'Hello' }])).toStrictEqual([])
})
