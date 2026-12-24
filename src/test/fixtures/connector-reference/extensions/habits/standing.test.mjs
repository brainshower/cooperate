// The examples all run on one fixed day (Wednesday 2026-11-25), so they can't show a week that
// ends today, one that starts today, or one across a year end. These check standing() on other
// days. Run: node extensions/habits/standing.test.mjs
import assert from 'node:assert/strict'
import { standing } from './actions.mjs'

const h = (daysPerWeek) => ({ fields: { daysPerWeek } })
// Weeks run Monday to Sunday: on a Sunday the week still includes Monday; on Monday it starts fresh.
assert.equal(standing(h(3), new Set(['2026-11-23', '2026-11-29']), '2026-11-29').thisWeek.done, 2)
assert.equal(standing(h(3), new Set(['2026-11-29']), '2026-11-30').thisWeek.done, 0)
// On a Monday, last week on target still counts, and this week hasn't broken it.
assert.deepEqual(standing(h(1), new Set(['2026-11-29']), '2026-11-30').streak, { count: 1, unit: 'weeks' })
// Across a year end: Monday 2026-12-28 to Sunday 2027-01-03.
assert.equal(standing(h(3), new Set(['2026-12-28', '2027-01-03']), '2027-01-03').thisWeek.done, 2)
assert.deepEqual(standing(h(7), new Set(['2026-12-31', '2027-01-01']), '2027-01-01').streak, { count: 2, unit: 'days' })
console.log('standing: all passing')
