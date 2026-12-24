// Breaks one thing at a time in the actions, to check the examples notice (kit/sabotage.mjs).
const file = 'extensions/clients/actions.mjs'
export default [
  { name: 'log-call keeps the name as typed, not as in the list', file, find: 'const fields = { client: row.id, date: day }', replace: 'const fields = { client, date: day }' },
  { name: 'exactly 30 days ago no longer counts', file, find: 'ago >= days', replace: 'ago > days' },
  { name: 'a never-called client ignores the day they were added', file, find: 'lastCalled ?? r.fields.added ?? null', replace: 'lastCalled ?? null' },
  { name: 'add-client no longer checks for a duplicate itself', file, find: 'if (there) throw', replace: 'if (false) throw' },
  { name: 'log-call allows a future day', file, find: 'if (day > today) throw', replace: 'if (false) throw' },
  { name: 'last call taken as the earliest call, not the latest (changes values, not the list)', file, find: 'mine.length ? mine[mine.length - 1] : null', replace: 'mine.length ? mine[0] : null' },
]
