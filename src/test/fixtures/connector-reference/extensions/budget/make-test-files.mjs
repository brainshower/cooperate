// Makes the budget extension's test copies of the user's workbook, with kit/xlsx/variant.mjs.
// Run from the POC root: node extensions/budget/make-test-files.mjs
//
// budget-room.xlsx: the totals (rows 11-12) moved beside the list, onto columns H-K, with
// whole-column sums, as the extension advises the user. moveCell points "Left of income"
// (Income-C11) at the moved total itself. Adds have room on this one.
// budget-room-highlighted.xlsx: the same, with the Transport row (6) highlighted yellow, so a
// write next to or on a formatted row shows if it disturbs the formatting.
import { variant } from '../../kit/xlsx/variant.mjs'

const src = 'samples/budget/budget.xlsx'
const room = async (v) => {
  await v.moveCell('Budget', 'A11', 'H4')
  await v.moveCell('Budget', 'B11', 'I4')
  await v.moveCell('Budget', 'C11', 'J4')
  await v.moveCell('Budget', 'D11', 'K4')
  await v.moveCell('Budget', 'A12', 'H5')
  await v.moveCell('Budget', 'D12', 'K5')
  await v.setFormula('Budget', 'I4', 'SUM(B:B)')
  await v.setFormula('Budget', 'J4', 'SUM(C:C)')
  await v.setFormula('Budget', 'K4', 'SUM(D:D)')
  await v.clearRow('Budget', 11)
  await v.clearRow('Budget', 12)
}
await variant(src, 'extensions/budget/test-files/budget-room.xlsx', room)
await variant(src, 'extensions/budget/test-files/budget-room-highlighted.xlsx', async (v) => { await room(v); await v.highlightRow('Budget', 6) })
