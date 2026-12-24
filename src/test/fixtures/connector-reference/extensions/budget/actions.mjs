// The budget's actions. Each returns { plan, result } and never writes: CoOperate applies the
// plan through the spreadsheet engine, on a copy, checked, then swapped in.
// What's left is worked out from Planned and Spent, never read from the sheet's Left column:
// that column is a formula, and its result is stale once CoOperate has written to the file.
import { ActionError } from '../../kit/actions.mjs'

const cents = (n) => Math.round(n * 100) / 100

// Find one row by its identifier, typed in any case, or fail with not-found.
async function one(source, id) {
  const want = String(id).trim().toLowerCase()
  const row = (await source.read()).find(r => String(r.id).trim().toLowerCase() === want)
  if (!row) throw new ActionError('not-found', `There's no category ${id} in the budget.`)
  return row
}

const withLeft = (r) => {
  const planned = r.fields.planned ?? 0
  const spent = r.fields.spent ?? 0
  return { id: r.id, fields: r.fields, planned, spent, left: cents(planned - spent), over: spent > planned }
}

export default {
  async 'record-spending'({ category, amount }, { budget }) {
    const row = await one(budget, category)
    const spent = cents((row.fields.spent ?? 0) + amount)
    const after = withLeft({ ...row, fields: { ...row.fields, spent } })
    return { plan: { budget: [{ op: 'set', id: row.id, fields: { spent } }] }, result: after }
  },

  async 'change-planned'({ category, planned }, { budget }) {
    const row = await one(budget, category)
    const after = withLeft({ ...row, fields: { ...row.fields, planned: cents(planned) } })
    return { plan: { budget: [{ op: 'set', id: row.id, fields: { planned: cents(planned) } }] }, result: after }
  },

  async 'add-category'({ category, planned, spent = 0, notes }, { budget }) {
    const name = category.trim()
    if (!name) throw new ActionError('invalid-input', 'A category needs a name.')
    const taken = (await budget.read()).find(r => String(r.id).trim().toLowerCase() === name.toLowerCase())
    if (taken) throw new ActionError('duplicate-category', `There's already a category ${taken.id}.`)
    const fields = { category: name, planned: cents(planned), spent: cents(spent) }
    if (notes) fields.notes = notes
    return { plan: { budget: [{ op: 'add', fields }] }, result: withLeft({ id: name, fields }) }
  },

  // Most over budget first, then least left, so what needs attention is at the top. Ties keep
  // the sheet's order.
  async 'show-left'({}, { budget }) {
    const rows = (await budget.read()).map(withLeft)
    return { result: rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.left - b.r.left || a.i - b.i).map(x => x.r) }
  },

  // Overall: planned minus spent across every category, and the monthly income (the workbook's
  // Income cell, on the Settings sheet) minus everything spent.
  async 'show-overall'({}, { budget }) {
    const rows = (await budget.read()).map(withLeft)
    const { income } = await budget.values()
    const planned = cents(rows.reduce((s, r) => s + r.planned, 0))
    const spent = cents(rows.reduce((s, r) => s + r.spent, 0))
    return { result: {
      planned, spent, left: cents(planned - spent),
      income, leftOfIncome: typeof income === 'number' ? cents(income - spent) : null,
      over: rows.filter(r => r.over).map(r => r.id),
    } }
  },
}
