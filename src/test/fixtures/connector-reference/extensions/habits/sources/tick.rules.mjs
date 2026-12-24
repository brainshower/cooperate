// Rules the contract can't say. Each only reports a problem; none writes.
export default [
  // A day done belongs to a habit that's still there.
  { field: 'habit', problem: 'not one of your habits',
    test: (row, { rows }) => rows.habit.some(h => h.id === row.fields.habit) },
]
