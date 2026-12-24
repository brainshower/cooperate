// Books' actions. Each returns { plan, result } and never writes: CoOperate applies the plan
// through the records-file engine, on a copy, checked, then swapped in.
import { ActionError } from '../../kit/actions.mjs'

// One book by its ISBN, typed with or without hyphens. The engine matches ISBNs by their digits,
// so ask it rather than comparing text here. Plans then name the book by its ISBN as the file has it.
async function one(books, isbn) {
  const row = await books.find(isbn)
  if (!row) throw new ActionError('not-found', `There's no book with ISBN ${isbn}.`)
  return row
}

const flat = (row) => ({ id: row.id, ...row.fields })

export default {
  async 'list-books'({ status }, { books }) {
    const rows = await books.read()
    return { result: rows.filter(r => !status || r.fields.status === status).map(flat) }
  },

  async 'set-status'({ book, status }, { books }) {
    const row = await one(books, book)
    const fields = { status }
    // Only a book that's been read has a rating, so moving a book off "read" clears it.
    const clearsRating = status !== 'read' && row.fields.rating !== null && row.fields.rating !== undefined
    if (clearsRating) fields.rating = null
    return {
      plan: { books: [{ op: 'set', id: row.id, fields }] },
      result: { ...flat(row), ...fields, ratingCleared: clearsRating },
    }
  },

  async 'rate-book'({ book, stars }, { books }) {
    const row = await one(books, book)
    if (row.fields.status !== 'read') throw new ActionError('not-read-yet', `${row.fields.title} isn't marked read yet. Mark it read, then rate it.`)
    return {
      plan: { books: [{ op: 'set', id: row.id, fields: { rating: stars } }] },
      result: { ...flat(row), rating: stars },
    }
  },

  async 'add-book'({ isbn, title, authors, year, tags }, { books }) {
    if (!/\d/.test(isbn)) throw new ActionError('invalid-input', `${isbn} isn't an ISBN.`)
    const names = authors.map(a => a.trim()).filter(Boolean)
    if (!names.length) throw new ActionError('invalid-input', 'A book needs at least one author.')
    const there = await books.find(isbn)
    if (there) throw new ActionError('duplicate-isbn', `${there.fields.title} already has ISBN ${there.id}.`)
    const fields = { isbn: isbn.trim(), title: title.trim(), authors: names, year: year ?? null, status: 'to-read', tags: tags ?? [] }
    return { plan: { books: [{ op: 'add', fields }] }, result: { id: fields.isbn, ...fields } }
  },
}
