/** Sample nonempty values independently of the proposed field types. A column with
 * mixed data stays visible to the builder as mixed. A header-only column is unknown. */
export function discoverColumns(headers: string[], rows: unknown[][]) {
  const types: Record<string, string> = Object.create(null)
  const samples: Record<string, unknown[]> = Object.create(null)
  for (const [index, header] of headers.entries()) {
    if (!header) continue
    const values: unknown[] = []
    const kinds = new Set<string>()
    for (const row of rows) {
      const value = row[index]
      if (value === null || value === undefined || value === '') continue
      if (values.length < 5 && !values.includes(value)) values.push(value)
      if (typeof value === 'boolean') kinds.add('yesno')
      else if (typeof value === 'number') kinds.add('number')
      else if (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)) kinds.add('date')
      else kinds.add('text')
    }
    types[header] = kinds.size > 1 ? 'mixed' : kinds.values().next().value ?? 'unknown'
    samples[header] = values
  }
  return { types, samples }
}
