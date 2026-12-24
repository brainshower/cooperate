// Realistic bugs in the budget's actions. Each should make at least one example fail.
const f = 'extensions/budget/actions.mjs'
export default [
  { name: "Left worked out the wrong way round (spent minus planned)", file: f,
    find: 'left: cents(planned - spent), over', replace: 'left: cents(spent - planned), over' },
  { name: 'Record spending replaces Spent instead of adding to it', file: f,
    find: 'cents((row.fields.spent ?? 0) + amount)', replace: 'cents(amount)' },
  { name: 'A category spent exactly to plan counts as over', file: f,
    find: 'over: spent > planned', replace: 'over: spent >= planned' },
  { name: 'Duplicate check is case-sensitive', file: f,
    find: '.toLowerCase() === name.toLowerCase())', replace: ' === name)' },
  { name: 'Left of income takes off what was planned, not what was spent', file: f,
    find: 'cents(income - spent)', replace: 'cents(income - planned)' },
  { name: 'Changing the plan also resets what was spent', file: f,
    find: "fields: { planned: cents(planned) } }]", replace: "fields: { planned: cents(planned), spent: 0 } }]" },
]
