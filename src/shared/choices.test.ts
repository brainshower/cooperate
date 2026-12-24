import { expect, test } from 'vitest'
import { allowedChoice } from './choices'

test('T-U-030 a choice in another case, or with spaces around it, is the allowed value', () => {
  expect(allowedChoice(['Red', 'Grün'], 'Red')).toBe('Red')
  expect(allowedChoice(['Red', 'Grün'], ' gRÜN\n')).toBe('Grün')
  expect(allowedChoice(['Red', 'Grün'], 'Re')).toBeUndefined()
  expect(allowedChoice(['Red'], 'Redd')).toBeUndefined()
  expect(allowedChoice(['Red'], '')).toBeUndefined()
  expect(allowedChoice([], 'Red')).toBeUndefined()
})
test('T-U-030 where two allowed values differ only in case or spaces, the exact spelling wins; else the first listed', () => {
  const allowed = ['red', 'Red', 'RED', ' Red ']
  for (const value of allowed) expect(allowedChoice(allowed, value)).toBe(value)
  expect(allowedChoice(allowed, ' RED')).toBe('RED')
  expect(allowedChoice(allowed, 'rED')).toBe('red')
})
test('T-U-030 allowed values that are not text are never matched', () => {
  expect(allowedChoice([7, null, true, 'Red'], '7')).toBeUndefined()
  expect(allowedChoice([7, null, true, 'Red'], 'red')).toBe('Red')
})
