// A source location describes registration multiplicity, not handler identity.
function difference(before, after, keyOf, valueOf = () => 1) {
  const rows = new Map()
  for (const [phase, values] of [['before', before], ['after', after]]) for (const value of values) {
    const identity = keyOf(value), key = JSON.stringify(identity)
    if (!rows.has(key)) rows.set(key, { ...identity, before: 0, after: 0 })
    rows.get(key)[phase] += valueOf(value)
  }
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => ({ ...row, delta: row.after - row.before }))
}
export function summarizeListenerChanges(before, after) {
  if (!before || !after) return null
  return {
    total: { before: before.length, after: after.length, delta: after.length - before.length },
    countsByEvent: difference(before, after, row => ({ type: row.type })),
    rows: difference(before, after, row => ({ target: row.target, type: row.type, source: { url: row.source.url, lineNumber: row.source.lineNumber, columnNumber: row.source.columnNumber }, useCapture: row.useCapture })),
  }
}
export function diffDomCounts(before, after) {
  if (!before || !after) return null
  return difference(before, after, row => ({ target: row.target }), row => row.count)
}
