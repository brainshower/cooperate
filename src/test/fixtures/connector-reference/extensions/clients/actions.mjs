// Clients' actions. Each returns { plan, result } and never writes: CoOperate applies the plan
// through the source's engine, on a copy, checked, then swapped in.
// Sources: `clients`, the client list (clients.xlsx), and `call`, the extension's own call records.
import { ActionError } from '../../kit/actions.mjs'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DAY = 86400000
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY)
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase()

// Find one client by name, typed in any case, or fail with not-found. Plans and call records then
// name the client by the name as it is in the sheet, row.id.
async function one(clients, name) {
  const row = (await clients.read()).find(r => same(r.id, name))
  if (!row) throw new ActionError('not-found', `There's no client called ${name}.`)
  return row
}

// Optional text: blank means not given.
const given = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

export default {
  async 'add-client'({ name, company, email, phone }, { clients }, { today }) {
    const clean = given(name)
    if (!clean) throw new ActionError('invalid-input', 'A client needs a name.')
    const rows = await clients.read()
    const there = rows.find(r => same(r.id, clean))
    if (there) throw new ActionError('duplicate-client', `${there.id} is already in your client list.`)
    if (given(email) && !EMAIL.test(given(email))) throw new ActionError('invalid-input', `${email} isn't an email address.`)
    const fields = { name: clean, company: given(company), email: given(email), phone: given(phone), added: today }
    for (const k of Object.keys(fields)) if (fields[k] === undefined) delete fields[k]
    return { plan: { clients: [{ op: 'add', fields }] }, result: { id: clean, fields } }
  },

  async 'log-call'({ client, date, notes }, { clients, call }, { today }) {
    const row = await one(clients, client)
    const day = date.slice(0, 10)
    if (day > today) throw new ActionError('future-date', `${day} hasn't happened yet. Log a call on or before today.`)
    const fields = { client: row.id, date: day }
    if (given(notes)) fields.notes = given(notes)
    return { plan: { call: [{ op: 'add', kind: 'call', fields }] }, result: { client: row.id, date: day } }
  },

  // Clients whose last call, or the day they were added if never called, is `days` or more ago.
  // A client never called and with no Added date comes first; then the longest since contact.
  async 'not-called-lately'({ days }, { clients, call }, { today }) {
    const rows = await clients.read()
    const calls = await call.read({ kind: 'call' })
    const out = []
    for (const r of rows) {
      const mine = calls.filter(c => same(c.fields.client, r.id)).map(c => String(c.fields.date).slice(0, 10)).sort()
      const lastCalled = mine.length ? mine[mine.length - 1] : null
      const since = lastCalled ?? r.fields.added ?? null
      const ago = since ? daysBetween(since, today) : null
      if (ago === null || ago >= days) out.push({ id: r.id, fields: r.fields, lastCalled, daysSince: ago })
    }
    const since = (x) => (x.daysSince === null ? Infinity : x.daysSince)
    out.sort((a, b) => (since(b) - since(a)) || a.id.localeCompare(b.id))
    return { result: out }
  },
}
