// Realistic bugs, one at a time. Each should make at least one example fail.
const file = 'extensions/expenses/actions.mjs'
export default [
  { name: 'Totals: every month is added in, not only the one asked for', file,
    find: "if (typeof r.fields.date !== 'string' || r.fields.date.slice(0, 7) !== ym) continue",
    replace: "if (typeof r.fields.date !== 'string') continue" },
  { name: 'Totals: the month is matched on the year only', file,
    find: "r.fields.date.slice(0, 7) !== ym", replace: "r.fields.date.slice(0, 4) !== ym.slice(0, 4)" },
  { name: 'Totals: an unreadable amount is added in (as NaN) instead of counted', file,
    find: "if (!Number.isFinite(r.fields.amount)) { unreadable++; continue }", replace: "" },
  { name: 'Decimals: amounts are added as floats, not in cents', file,
    find: "s.total += cents(r.fields.amount); s.count++", replace: "s.total += r.fields.amount * 100; s.count++" },
  { name: 'Decimals: a new amount is rounded to whole euros', file,
    find: "amount: cents(amount) / 100", replace: "amount: Math.round(amount)" },
  { name: 'Date: a new expense always gets today, whatever date was given', file,
    find: "const fields = { nr, date,", replace: "const fields = { nr, date: new Date().toISOString().slice(0, 10)," },
  { name: 'Numbering: the next number is the row count plus one', file,
    find: "const nr = rows.reduce((m, r) => Math.max(m, Number(r.fields.nr) || 0), 0) + 1", replace: "const nr = rows.length + 1" },
  { name: 'Receipt: yes and no are swapped', file,
    find: "fields: { receipt: hasReceipt } }", replace: "fields: { receipt: !hasReceipt } }" },
]
