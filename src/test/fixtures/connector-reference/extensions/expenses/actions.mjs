// Expenses' actions. Each returns { plan, result } and never writes: CoOperate applies the
// plan through the CSV engine, on a copy, checked, then swapped in.
import { ActionError } from '../../kit/actions.mjs'

// Find one expense by its number, or fail with not-found. Plans then name the row by row.id.
async function one(source, id) {
  const want = String(id).trim().toLowerCase()
  const row = (await source.read()).find(r => String(r.id).trim().toLowerCase() === want)
  if (!row) throw new ActionError('not-found', `There's no expense ${id}.`)
  return row
}

// Money is added up in whole cents, so 4.80 + 12.50 is 17.30 exactly.
const cents = (euros) => Math.round(euros * 100)

export default {
  async 'add-expense'({ date, description, amount, category, 'has-receipt': hasReceipt }, { expenses }) {
    const rows = await expenses.read()
    const nr = rows.reduce((m, r) => Math.max(m, Number(r.fields.nr) || 0), 0) + 1
    const fields = { nr, date, description: description.trim(), amount: cents(amount) / 100, category, receipt: hasReceipt }
    return { plan: { expenses: [{ op: 'add', fields }] }, result: { id: String(nr), fields } }
  },

  async 'set-category'({ expense, category }, { expenses }) {
    const row = await one(expenses, expense)
    return { plan: { expenses: [{ op: 'set', id: row.id, fields: { category } }] }, result: { id: row.id, fields: { ...row.fields, category } } }
  },

  async 'mark-receipt'({ expense, 'has-receipt': hasReceipt }, { expenses }) {
    const row = await one(expenses, expense)
    return { plan: { expenses: [{ op: 'set', id: row.id, fields: { receipt: hasReceipt } }] }, result: { id: row.id, fields: { ...row.fields, receipt: hasReceipt } } }
  },

  // Each category's total in the month that `month` falls in, A to Z. Categories with nothing
  // that month are left out. The month is the expense's date (Datum).
  async 'month-totals'({ month }, { expenses }) {
    const ym = month.slice(0, 7)
    const sums = new Map(); let unreadable = 0
    for (const r of await expenses.read()) {
      if (typeof r.fields.date !== 'string' || r.fields.date.slice(0, 7) !== ym) continue
      // A row whose amount can't be read is counted, not added as NaN or 0.
      if (!Number.isFinite(r.fields.amount)) { unreadable++; continue }
      const s = sums.get(r.fields.category) ?? { total: 0, count: 0 }
      s.total += cents(r.fields.amount); s.count++
      sums.set(r.fields.category, s)
    }
    const categories = [...sums.keys()].sort((a, b) => a.localeCompare(b, 'de'))
      .map(category => ({ category, total: sums.get(category).total / 100, count: sums.get(category).count }))
    const total = categories.reduce((t, c) => t + cents(c.total), 0) / 100
    return { result: { month: ym, categories, total, unreadable } }
  },
}
