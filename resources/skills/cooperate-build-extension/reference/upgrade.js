// Format 1 kept a book's place as free text (`shelf`) and whether it was read
// as yes or no (`done`). Format 2 has sections as records of their own, which a
// book links to, and a status with three values.
//
// A plain function: no imports, no files, no network, no timers. It is given
// one item as data and returns the same shape for the next format.
export function upgrade(fromVersion, item) {
  if (fromVersion !== 1) return item

  const sections = new Map()
  const sectionFor = name => {
    const key = name.trim().toLowerCase()
    // An id made up here only ties the new record to the books that point at
    // it; the real id is given when the result is saved.
    if (!sections.has(key)) sections.set(key, { id: `section_new${sections.size + 1}`, kind: "section", fields: { name: name.trim() }, body: "", attachments: [] })
    return sections.get(key).id
  }

  const records = item.records.map(record => {
    if (record.kind !== "book") return record
    const { shelf, done, ...fields } = record.fields
    fields.status = done === true ? "finished" : "to-read"
    if (typeof shelf === "string" && shelf.trim() !== "") fields.section = sectionFor(shelf)
    return { ...record, fields }
  })

  return { ...item, records: [...records, ...sections.values()] }
}
