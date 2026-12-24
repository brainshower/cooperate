// Do the examples notice when the code is wrong? Run: node kit/sabotage.mjs habits
// Each one runs the examples once more.
const file = 'extensions/habits/actions.mjs'
export default [
  { name: 'remove-habit leaves its ticked days behind', file,
    find: "tick: its.map(t => ({ op: 'remove', id: t.id }))", replace: 'tick: []' },
  { name: 'untick-habit removes only one of two ticks on a day', file,
    find: "those.map(t => ({ op: 'remove', id: t.id }))", replace: "those.slice(0, 1).map(t => ({ op: 'remove', id: t.id }))" },
  { name: 'list-habits breaks a daily streak when today is not done yet', file,
    find: "doneDays.has(today) ? today : addDays(today, -1)", replace: 'today' },
  { name: 'list-habits leaves this week out of a weekly streak once it is met', file,
    find: 'let count = thisWeek.met ? 1 : 0', replace: 'let count = 0' },
  { name: 'list-habits lets "left" go below zero when over target', file,
    find: 'Math.max(0, target - days.length)', replace: 'target - days.length' },
  { name: 'list-habits starts the week on Sunday', file,
    find: 'const days = inWeek(weekStart)', replace: 'const days = inWeek(addDays(weekStart, -1))' },
]
