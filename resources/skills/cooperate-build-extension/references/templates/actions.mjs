// <Extension>'s actions. Each returns { plan, result } and never writes: the host applies the
// plan through the source's engine, on a copy, checked, then swapped in.
import { ActionError } from '{{brand.pinned.cliCommand}}'

// Find one row by its identifier, typed in any case, or fail with not-found. Plans then name the
// row by its real identifier, row.id.
async function one(source, id, what = '<thing>') {
  const want = String(id).trim().toLowerCase()
  const row = (await source.read()).find(r => String(r.id).trim().toLowerCase() === want)
  if (!row) throw new ActionError('not-found', `There's no ${what} ${id}.`)
  return row
}

export default {
  // Inputs by name (quote the ones with dashes), sources by name, and the clock.
  async '<verb-noun>'({ '<input-name>': inputName }, { '<source>': source }, { today }) {
    // Replace these placeholder field names with names from the source contract.
    const row = await one(source, inputName)
    return {
      plan: { '<source>': [{ op: 'set', id: row.id, fields: { '<date-field>': today } }] },
      result: { id: row.id },
    }
  },
  async '<list-things>'(input, { '<source>': source }) {
    const rows = await source.read()
    return { result: input.limit === undefined ? rows : rows.slice(0, input.limit) }
  },
}
