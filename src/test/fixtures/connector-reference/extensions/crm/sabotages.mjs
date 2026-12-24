// Typical mistakes in the CRM's actions and in a spreadsheet connector, one at a time.
const C = 'kit/xlsx/spreadsheet-connector.mjs'
export default [
  { name: 'add-contact drops the tags', file: 'extensions/crm/actions.mjs',
    find: 'tags: tag ?? null }', replace: 'tags: null }' },
  { name: 'log-call forgets to update the sheet', file: 'extensions/crm/actions.mjs',
    find: "      contacts: [{ op: 'set', id: email, fields: { lastContacted: on } }],\n", replace: '' },
  { name: 'connector writes dates as JavaScript dates (time zone shift)', file: C,
    find: "if (f.type === 'date') v = toSerial(v)", replace: "if (f.type === 'date') v = new Date(v)" },
  { name: 'connector forgets to put formula results back', file: C,
    find: '      await keepResults(bytes, tmp)\n', replace: '' },
  { name: 'connector forgets to grow the table and its rules', file: C,
    find: "const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, moves)",
    replace: "const { buffer, fitted } = await assemble(bytes, await wb.outputAsync({ type: 'nodebuffer' }), m, [])" },
  { name: 'removal moves values up but not styles', file: C,
    find: '              to._styleId = from._styleId\n', replace: '' },
  { name: 'removal forgets to move the links up', file: C,
    find: '              moveLink(sheet, addr(c, y + 1), addr(c, y))\n', replace: '' },
  // The engine keeps every other sheet's original bytes, so a stray cell goes on the list's own sheet.
  { name: 'connector also writes a stray cell elsewhere in the file', file: C,
    find: '      const { buffer, fitted } = await assemble(', replace: "      wb.sheet('Contacts').cell('K2').value('stray')\n      const { buffer, fitted } = await assemble(" },
  { name: 'the same stray cell, with the check removed', file: C,
    find: '      const { buffer, fitted } = await assemble(', replace: "      wb.sheet('Contacts').cell('K2').value('stray')\n      const { buffer, fitted } = await assemble(",
    also: { find: 'if (wrongCells.length || d.unintended.length || wrongFeatures.length) throw', replace: 'if (false) throw' } },
]
