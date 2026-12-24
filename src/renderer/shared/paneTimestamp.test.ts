import { expect, test } from 'vitest'
import { formatPaneTimestamp, formatPaneTime } from './paneTimestamp'
const now = new Date(2026, 8, 17, 14, 30)
test('formats calendar-relative dates and a single succinct time without seconds', () => {
  for (const [date, expected] of [
    [new Date(2026, 8, 17, 11, 48, 8), 'Today 11:48 AM'],
    [new Date(2026, 8, 16, 0, 5), 'Yesterday 12:05 AM'],
    [new Date(2026, 8, 15, 17, 46), 'Tuesday 5:46 PM'],
    [new Date(2026, 8, 10, 13, 2), 'Sep 10 1:02 PM'],
    [new Date(2025, 8, 10, 13, 2), 'Sep 10, 2025 1:02 PM'],
  ] as const) expect(formatPaneTimestamp(date, now)).toBe(expected)
  expect(formatPaneTime(new Date(2026, 8, 17, 12, 0, 59))).toBe('12:00 PM')
})
