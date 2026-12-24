// Video Support REQ-018 AC1 / REQ-019 AC3: time inputs and labels.
// Test Plan: video-support §4.5.2
import { describe, expect, it } from 'vitest'
import { clampMediaTime, formatMediaTime, parseMediaTime } from './time'

describe('media time (REQ-018, REQ-019)', () => {
  it('T-U-042 parses seconds, numeric strings and clock strings', () => {
    expect(parseMediaTime(90)).toBe(90)
    expect(parseMediaTime(0)).toBe(0)
    expect(parseMediaTime('90.5')).toBe(90.5)
    expect(parseMediaTime(' 12 ')).toBe(12)
    expect(parseMediaTime('1:30')).toBe(90)
    expect(parseMediaTime('0:01:30')).toBe(90)
    expect(parseMediaTime('1:30.5')).toBe(90.5)
    expect(parseMediaTime('1:49:03')).toBe(6543)
    expect(parseMediaTime('14:32')).toBe(872)
  })

  it('T-U-042 rejects negative, garbage and out-of-range clock input', () => {
    for (const bad of [-1, '-1', 'abc', '', '1:', ':30', '1:2:3:4', '0:75', '1:60:00', Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}, '1e3']) {
      expect(parseMediaTime(bad), String(bad)).toBeNull()
    }
  })

  it('T-U-042 clamps a time past the duration and reports it', () => {
    expect(clampMediaTime(10, 6)).toStrictEqual({ time: 6, clamped: true })
    expect(clampMediaTime(4.5, 6)).toStrictEqual({ time: 4.5, clamped: false })
    expect(clampMediaTime(6, 6)).toStrictEqual({ time: 6, clamped: false })
  })

  it('T-U-042 labels m:ss under an hour and h:mm:ss at an hour or more', () => {
    expect(formatMediaTime(0)).toBe('0:00')
    expect(formatMediaTime(4.9)).toBe('0:04')
    expect(formatMediaTime(872.4)).toBe('14:32')
    expect(formatMediaTime(872.4, 6570)).toBe('0:14:32')
    expect(formatMediaTime(6570)).toBe('1:49:30')
    expect(formatMediaTime(3600, 3599)).toBe('60:00')
  })
})
