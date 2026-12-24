// Sticky Board's actions. Each returns a plan of changes and a result; it never writes.
// The layout rules that were in GUIDE.md and can be code are code here: a moved note goes on top,
// and a note added without a position goes at the bottom of its colour's column.
import { ActionError } from '../../kit/actions.mjs'

const COLUMN = 280, LEFT = 16, TOP = 16, GAP = 24, NOTE_H = 224

const byPlace = (a, b) => a.fields.x - b.fields.x || a.fields.y - b.fields.y
const topZ = (notes) => Math.max(0, ...notes.map(n => n.fields.z ?? 0))
const find = (notes, id) => { const n = notes.find(r => r.id === id); if (!n) throw new ActionError('not-found', `There's no note ${id} on this board.`); return n }

// Where a new note goes when no position is given.
function place(notes, color) {
  const same = notes.filter(n => n.fields.color === color)
  if (same.length) {
    const col = same.map(n => n.fields.x).sort((a, b) => same.filter(n => n.fields.x === b).length - same.filter(n => n.fields.x === a).length)[0]
    const inCol = notes.filter(n => n.fields.x === col)
    const bottom = Math.max(...inCol.map(n => n.fields.y + (n.fields.h ?? NOTE_H)))
    return { x: col, y: bottom + GAP }
  }
  const right = notes.length ? Math.max(...notes.map(n => n.fields.x)) + COLUMN : LEFT
  return { x: right, y: TOP }
}

export default {
  'add-note'({ text, color, x, y }, { note }) {
    if ((x === undefined) !== (y === undefined)) throw new ActionError('position-half', 'Give both x and y, or neither.')
    const notes = note.read({ kind: 'note' })
    const at = x === undefined ? place(notes, color) : { x, y }
    const fields = { color, x: at.x, y: at.y, z: topZ(notes) + 1 }
    return { plan: { note: [{ op: 'add', kind: 'note', fields, body: text }] }, result: { fields, body: text } }
  },
  'move-note'({ note: id, x, y }, { note }) {
    const notes = note.read({ kind: 'note' }); find(notes, id)
    const fields = { x, y, z: topZ(notes) + 1 }
    return { plan: { note: [{ op: 'set', id, fields }] }, result: { id, fields } }
  },
  'edit-note'({ note: id, text, color }, { note }) {
    if (text === undefined && color === undefined) throw new ActionError('nothing-to-change', 'Give the new text, the new colour, or both.')
    find(note.read({ kind: 'note' }), id)
    return { plan: { note: [{ op: 'set', id, fields: color ? { color } : {}, ...(text !== undefined ? { body: text } : {}) }] }, result: { id } }
  },
  'remove-note'({ note: id }, { note }) {
    find(note.read({ kind: 'note' }), id)
    return { plan: { note: [{ op: 'remove', id }] }, result: null }
  },
  'list-notes'({ color }, { note }) {
    return { result: note.read({ kind: 'note' }).filter(n => !color || n.fields.color === color).sort(byPlace) }
  },
}
