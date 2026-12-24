// Rules the contract can't say. A rule returns true when the book is fine.
export default [
  {
    field: 'rating',
    problem: "has a rating but isn't marked read",
    test: (row) => row.fields.rating === null || row.fields.rating === undefined || row.fields.status === 'read',
  },
]
