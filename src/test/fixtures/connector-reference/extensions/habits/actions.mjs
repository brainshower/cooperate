// Habits' actions. Each returns { plan, result } and never writes: CoOperate applies the plan
// through the records engine. Two record kinds: a `habit` (name, daysPerWeek) and a `tick`, one
// day one habit was done (habit: the habit's record id, date).
import { ActionError } from '../../kit/actions.mjs'

// Every kind shares one records connector, and read() with no kind returns every kind, so name it.
const habitsIn = async (source) => (await source.read({ kind: 'habit' }))
const ticksIn = async (source) => (await source.read({ kind: 'tick' }))

const key = (s) => String(s).trim().toLowerCase()

// Find one habit by its record id or its name, typed in any case, or fail with not-found.
async function one(source, ref) {
  const want = key(ref)
  const all = await habitsIn(source)
  const row = all.find(r => key(r.id) === want) ?? all.find(r => key(r.fields.name) === want)
  if (!row) throw new ActionError('not-found', `There's no habit ${ref}.`)
  return row
}

function cleanName(name) {
  const n = String(name).trim().replace(/\s+/g, ' ')
  if (!n) throw new ActionError('invalid-input', 'name: a habit needs a name')
  return n
}

function takenBy(habits, name, exceptId) {
  return habits.find(h => h.id !== exceptId && key(h.fields.name) === key(name))
}

// Day arithmetic on YYYY-MM-DD strings, in UTC so no time zone shifts a day.
const toMs = (d) => Date.parse(`${d}T00:00:00Z`)
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10)
const addDays = (d, n) => fromMs(toMs(d) + n * 86400000)
// The Monday of d's week: weeks run Monday to Sunday.
const monday = (d) => addDays(d, -((new Date(toMs(d)).getUTCDay() + 6) % 7))

// A habit's standing on `today`, from the set of days it was done.
export function standing(habit, doneDays, today) {
  const target = habit.fields.daysPerWeek
  const weekStart = monday(today)
  const inWeek = (start) => [...doneDays].filter(d => d >= start && d <= addDays(start, 6)).sort()
  const days = inWeek(weekStart).filter(d => d <= today)
  const thisWeek = { days, done: days.length, target, left: Math.max(0, target - days.length), met: days.length >= target }

  let streak
  if (target >= 7) {
    // Days in a row. Today not done yet doesn't break it: it counts back from yesterday.
    let d = doneDays.has(today) ? today : addDays(today, -1), count = 0
    while (doneDays.has(d)) { count++; d = addDays(d, -1) }
    streak = { count, unit: 'days' }
  } else {
    // Weeks in a row on target. This week counts once it's met, and doesn't break it before then.
    let count = thisWeek.met ? 1 : 0, start = addDays(weekStart, -7)
    while (inWeek(start).length >= target) { count++; start = addDays(start, -7) }
    streak = { count, unit: 'weeks' }
  }
  return { streak, thisWeek }
}

export default {
  async 'add-habit'({ name, 'days-per-week': daysPerWeek }, { habit: source }) {
    const n = cleanName(name)
    const other = takenBy(await habitsIn(source), n)
    if (other) throw new ActionError('duplicate-habit', `There's already a habit called ${other.fields.name}.`)
    const fields = { name: n, daysPerWeek }
    return { plan: { habit: [{ op: 'add', fields }] }, result: fields }
  },

  async 'change-habit'({ habit: ref, name, 'days-per-week': daysPerWeek }, { habit: source }) {
    if (name === undefined && daysPerWeek === undefined) throw new ActionError('invalid-input', 'Give a new name or a new number of days a week.')
    const h = await one(source, ref)
    const fields = {}
    if (name !== undefined) {
      const n = cleanName(name)
      const other = takenBy(await habitsIn(source), n, h.id)
      if (other) throw new ActionError('duplicate-habit', `There's already a habit called ${other.fields.name}.`)
      if (n !== h.fields.name) fields.name = n
    }
    if (daysPerWeek !== undefined && daysPerWeek !== h.fields.daysPerWeek) fields.daysPerWeek = daysPerWeek
    const plan = Object.keys(fields).length ? { habit: [{ op: 'set', id: h.id, fields }] } : {}
    return { plan, result: { id: h.id, ...h.fields, ...fields } }
  },

  async 'remove-habit'({ habit: ref }, { habit: source, tick: ticks }) {
    const h = await one(source, ref)
    const its = (await ticksIn(ticks)).filter(t => t.fields.habit === h.id)
    return {
      plan: { habit: [{ op: 'remove', id: h.id }], tick: its.map(t => ({ op: 'remove', id: t.id })) },
      result: { id: h.id, ...h.fields, daysRemoved: its.length },
    }
  },

  async 'tick-habit'({ habit: ref, date }, { habit: source, tick: ticks }, { today }) {
    const h = await one(source, ref)
    if (date > today) throw new ActionError('future-date', `${date} hasn't happened yet.`)
    if ((await ticksIn(ticks)).some(t => t.fields.habit === h.id && t.fields.date === date)) {
      throw new ActionError('already-done', `${h.fields.name} is already ticked for ${date}.`)
    }
    const fields = { habit: h.id, date }
    return { plan: { tick: [{ op: 'add', fields }] }, result: { ...fields, name: h.fields.name } }
  },

  async 'untick-habit'({ habit: ref, date }, { habit: source, tick: ticks }) {
    const h = await one(source, ref)
    // A day can hold more than one tick, such as after two devices synced; untick takes them all.
    const those = (await ticksIn(ticks)).filter(t => t.fields.habit === h.id && t.fields.date === date)
    if (!those.length) throw new ActionError('not-done', `${h.fields.name} isn't ticked for ${date}.`)
    return { plan: { tick: those.map(t => ({ op: 'remove', id: t.id })) }, result: { habit: h.id, date, name: h.fields.name } }
  },

  async 'list-habits'({}, { habit: source, tick: ticks }, { today }) {
    const habits = await habitsIn(source)
    const all = await ticksIn(ticks)
    const result = habits
      .map(h => {
        const doneDays = new Set(all.filter(t => t.fields.habit === h.id && typeof t.fields.date === 'string').map(t => t.fields.date))
        return { id: h.id, name: h.fields.name, daysPerWeek: h.fields.daysPerWeek, ...standing(h, doneDays, today) }
      })
      .sort((a, b) => key(a.name).localeCompare(key(b.name)) || a.id.localeCompare(b.id))
    return { result }
  },
}
