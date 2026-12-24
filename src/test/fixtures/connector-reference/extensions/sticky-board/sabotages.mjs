// Typical mistakes, one at a time, to see whether the examples catch them.
export default [
  { name: 'remove-note removes the wrong note', file: 'extensions/sticky-board/actions.mjs',
    find: "return { plan: { note: [{ op: 'remove', id }] }, result: null }",
    replace: "return { plan: { note: [{ op: 'remove', id: note.read({ kind: 'note' })[0].id }] }, result: null }" },
  { name: 'move-note forgets to put the note on top', file: 'extensions/sticky-board/actions.mjs',
    find: 'const fields = { x, y, z: topZ(notes) + 1 }', replace: 'const fields = { x, y }' },
  { name: 'add-note ignores the colour it was given', file: 'extensions/sticky-board/actions.mjs',
    find: 'const fields = { color, x: at.x', replace: "const fields = { color: 'gold', x: at.x" },
  { name: 'the connector touches another record on every write', file: 'kit/records-connector.mjs',
    find: "          for (const [f, t] of Object.entries(next)) if (before[f] !== t) put(f, t, { fresh: !(f in before) })\n", replace: "          for (const [f, t] of Object.entries(next)) if (before[f] !== t) put(f, t, { fresh: !(f in before) })\n          { const other = Object.keys(before).find(f => f in next && before[f] === next[f]); if (other) put(other, before[other] + ' ') }\n" },
  { name: 'add-note writes a colour that is not allowed', file: 'extensions/sticky-board/actions.mjs',
    find: 'const fields = { color, x: at.x', replace: "const fields = { color: 'brown', x: at.x" },
]
