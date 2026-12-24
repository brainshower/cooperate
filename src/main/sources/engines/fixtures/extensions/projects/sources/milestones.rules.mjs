// Rules the contract can't say. Each only reports a problem; none writes.
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
export default [
  // A milestone belongs to a project on the board, including one typed in Excel by hand.
  { field: 'project', problem: 'not a project on the board',
    test: (row, { rows }) => rows.projects.some(p => same(p.id, row.fields.project)) },
]
