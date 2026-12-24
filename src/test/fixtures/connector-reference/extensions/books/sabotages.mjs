// Realistic bugs, one at a time: each should make an example fail.
const A = 'extensions/books/actions.mjs'
const RULES = 'extensions/books/sources/books.rules.mjs'
export default [
  { name: 'rate-book lets a book still being read be rated (checks only for to-read)', file: A,
    find: "if (row.fields.status !== 'read') throw", replace: "if (row.fields.status === 'to-read') throw" },
  { name: 'set-status keeps the rating when a book moves off read', file: A,
    find: "const clearsRating = status !== 'read' &&", replace: "const clearsRating = false &&" },
  { name: 'the rating rule hook treats a book being read as rated-ok', file: RULES,
    find: "row.fields.status === 'read'", replace: "row.fields.status !== 'to-read'" },
  { name: 'books are found by their ISBN text, so hyphens matter', file: A,
    find: 'const row = await books.find(isbn)', replace: 'const row = (await books.read()).find(r => r.id.toLowerCase() === String(isbn).trim().toLowerCase())' },
  { name: 'add-book checks for a duplicate ISBN by its text', file: A,
    find: 'const there = await books.find(isbn)', replace: 'const there = (await books.read()).find(r => r.id === isbn.trim())' },
  { name: 'list-books filters the wrong way round', file: A,
    find: "!status || r.fields.status === status", replace: "!status || r.fields.status !== status" },
]
