// Inventory's actions. Each returns { plan, result } and never writes: CoOperate applies the
// plan through the stock sheet's engine, on a copy, checked, then swapped in.
import { ActionError } from '../../kit/actions.mjs'

const SKU = /^[A-Z0-9]+(-[A-Z0-9]+)*$/
const normSku = (s) => s.trim().toUpperCase()

// Find one item by its SKU, or fail with not-found.
async function one(stock, sku) {
  const id = normSku(sku)
  const row = (await stock.read()).find(r => r.id === id)
  if (!row) throw new ActionError('not-found', `There's no item with SKU ${id}.`)
  return row
}

// Running low: the quantity is below its reorder level, the same rule as the sheet's highlight
// (Quantity < Reorder at).
const isLow = (f) => typeof f.quantity === 'number' && typeof f.reorderAt === 'number' && f.quantity < f.reorderAt

export default {
  async 'add-item'({ sku, name, location, quantity, 'reorder-at': reorderAt, 'counted-on': countedOn }, { stock }, { today }) {
    const id = normSku(sku)
    if (!SKU.test(id)) throw new ActionError('invalid-input', 'sku: letters and digits in groups joined by "-", such as PAP-A4')
    if (!name.trim()) throw new ActionError('invalid-input', 'name: required')
    if (countedOn && countedOn > today) throw new ActionError('future-date', `${countedOn} is in the future.`)
    const rows = await stock.read()
    if (rows.some(r => String(r.id).toUpperCase() === id)) throw new ActionError('duplicate-sku', `There's already an item with SKU ${id}.`)
    const fields = { sku: id, name: name.trim(), location, quantity, reorderAt, lastCounted: countedOn ?? null }
    return { plan: { stock: [{ op: 'add', fields }] }, result: { id, fields } }
  },

  async 'receive-stock'({ sku, amount }, { stock }) {
    const row = await one(stock, sku)
    const quantity = (row.fields.quantity ?? 0) + amount
    return { plan: { stock: [{ op: 'set', id: row.id, fields: { quantity } }] }, result: { id: row.id, fields: { ...row.fields, quantity } } }
  },

  async 'use-stock'({ sku, amount }, { stock }) {
    const row = await one(stock, sku)
    const have = row.fields.quantity ?? 0
    if (amount > have) throw new ActionError('not-enough-stock', `Only ${have} of ${row.id} in stock, so ${amount} can't be used. Record a count if the sheet is out of date.`)
    const quantity = have - amount
    return { plan: { stock: [{ op: 'set', id: row.id, fields: { quantity } }] }, result: { id: row.id, fields: { ...row.fields, quantity } } }
  },

  async 'record-count'({ sku, counted, on }, { stock }, { today }) {
    if (on > today) throw new ActionError('future-date', `${on} is in the future.`)
    const row = await one(stock, sku)
    const fields = { quantity: counted, lastCounted: on }
    return { plan: { stock: [{ op: 'set', id: row.id, fields }] }, result: { id: row.id, fields: { ...row.fields, ...fields }, was: row.fields.quantity } }
  },

  async 'list-items'({ location }, { stock }) {
    const rows = await stock.read()
    return { result: location ? rows.filter(r => r.fields.location === location) : rows }
  },

  // Out of stock first, then the furthest below the reorder level; ties keep the sheet's order.
  async 'list-low-stock'({}, { stock }) {
    const rows = (await stock.read()).map((r, i) => ({ r, i })).filter(({ r }) => isLow(r.fields))
    const short = (f) => f.reorderAt - f.quantity
    rows.sort((a, b) => (a.r.fields.quantity === 0 ? 0 : 1) - (b.r.fields.quantity === 0 ? 0 : 1) || short(b.r.fields) - short(a.r.fields) || a.i - b.i)
    return { result: rows.map(({ r }) => ({ ...r, short: short(r.fields) })) }
  },
}
