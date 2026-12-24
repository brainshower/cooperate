import { expect, it } from 'vitest'
import { validDay, ISO_DAY, dateCodec, fixed, numberReader, plainNumber, round } from './values'
import { englishT } from '../../../../shared/i18n'

it('reads decimal commas and accepts only whole groups of thousands', () => {
  const read = numberReader(',')
  expect(read(' 1.234.567,89 ')).toBe(1234567.89)
  expect(read('4.80')).toBeNaN()
  expect(read('1,2E-3')).toBe(0.0012)
  expect(read('')).toBeNaN()
  expect(numberReader('.')('1,234.5')).toBe(1234.5)
})

it('prints expanded numbers and rounds to the contract precision', () => {
  expect(plainNumber(-1.23e-7)).toBe('-0.000000123')
  expect(fixed(1e21, 2)).toBe('1000000000000000000000.00')
  expect(fixed(round(1.005, 2), 2)).toBe('1.01')
})

it('round-trips days through the chosen format and rejects nonexistent days', () => {
  const codec = dateCodec('D.MM.YYYY')
  expect(codec.read('3.02.2024')).toBe('2024-02-03')
  expect(codec.write('2024-02-03')).toBe('3.02.2024')
  expect(codec.read('29.02.2023')).toBeUndefined()
  expect(dateCodec().read('2024-02-29')).toBe('2024-02-29')
  expect(dateCodec().read('2025-02-29')).toBeUndefined()
  expect(() => dateCodec('MM-YYYY')).toThrow(expect.objectContaining({ code: 'contract' }))
})

it('retains significant digits, sign, group boundaries and exponent limits', () => {
  const read = numberReader('.')
  for (const text of ['+23', '-.05', '0.', '1e+3', '-1E-10', '  0.25  ']) expect(read(text)).toBe(Number(text))
  for (const text of ['-10,000.5', '123,456,789.01']) expect(read(text)).toBe(Number(text.replaceAll(',', '')))
  for (const text of ['1 234', '1.2.3', '1,23', '0000,000', ',000', '1,000,1', '1e', 'e1', '1x', 'x1', '1.2,3']) expect(read(text)).toBeNaN()
  expect(plainNumber(2e-7)).toBe('0.0000002')
  expect(plainNumber(1.23e21)).toBe('1230000000000000000000')
  expect(fixed(-1e21, 0)).toBe('-1000000000000000000000')
  expect(fixed(123.456, 0)).toBe('123')
})

it('reads anchored days, never timestamps, and enforces custom token widths', () => {
  const iso = dateCodec()
  for (const value of ['2024-12-31T23:59:00Z', '2024-01-01T00:00:00+03:30', '2024-01-01T00:00:00-0300']) {
    expect(iso.read(value)).toBeUndefined()
    expect(iso.write(value)).toBe(value)
  }
  for (const value of ['x2024-01-01', '2024-01-01x', '2024-02-30', '2024-13-10', '2024-00-10', '2024-01-00', '2024-01-01T99:99:99Z']) expect(iso.read(value)).toBeUndefined()
  const custom = dateCodec('M.DD.YYYY')
  expect(custom.read('2.03.2024')).toBe('2024-02-03')
  expect(custom.read('12.31.2024')).toBe('2024-12-31')
  for (const value of ['2.3.2024', '002.03.2024', 'a2.03.2024', '2.03.2024a', '2-03-2024']) expect(custom.read(value)).toBeUndefined()
  expect(custom.write('2024-02-03')).toBe('2.03.2024')
  expect(custom.write('outside format')).toBe('outside format')
  for (const invalid of ['DD-M', 'DD-M-YYYY-YYYY', 'DD-D-YYYY', 'DD-MM-M-YYYY']) expect(() => dateCodec(invalid)).toThrow(expect.objectContaining({ code: 'contract' }))
})

it('reads the first century without applying the JavaScript 1900 year offset', () => {
  expect(dateCodec().read('0024-02-29')).toBe('0024-02-29')
  const custom = dateCodec('DD/MM/YYYY')
  for (const value of ['x2024-01-03', '2024-01-03x']) expect(custom.write(value)).toBe(value)
  expect(dateCodec('').read('0024-02-29')).toBe('0024-02-29')
  expect(dateCodec('').read('2024-01-01T15:35:00')).toBeUndefined()
  expect(() => dateCodec('YYYY-DD')).toThrow(englishT('engines:csv.dateFormat', { format: 'YYYY-DD' }))
})

it('checks the entire ISO day and integral date components', () => {
  expect(ISO_DAY.test('prefix 2023-02-29')).toBe(false)
  for (const s of ['+012024-02-29T01:02:03Z', '2024-02-29T01:02:03z']) expect(dateCodec().read(s)).toBeUndefined()
  for (const [y, m, d] of [[2024.5, 1, 1], [2024, 1.5, 1], [2024, 1, 1.5]]) expect(validDay(y, m, d)).toBe(false)
})

it('a date format that names no part of a date is refused, whatever it holds', () => {
  for (const format of ['-', 'x', ' ']) expect(() => dateCodec(format)).toThrow(englishT('engines:csv.dateFormat', { format }))
})
