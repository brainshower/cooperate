// T-U-166: the field matrix (../fieldMatrix.mjs) over JSON records files: a list and records keyed by
// id, one line and indented. YAML is in fieldMatrixYaml.test.mjs.
import { fieldMatrix } from '../fieldMatrix.mjs'
import { recordsEngine } from './fieldMatrixFiles.mjs'

const wrap = (things, indent) => JSON.stringify({ app: 'Made up', version: 2, big: 1, things, after: ['x'] }, null, indent) + '\n'

fieldMatrix(recordsEngine({ name: 'JSON', layout: things => wrap(things, 2).replace('"big": 1', '"big": 12345678901234567890') }))
fieldMatrix(recordsEngine({ name: 'JSON on one line, CRLF at its end', types: ['date', 'list', 'yesno'], layout: things => wrap(things).trimEnd() + '\r\n' }))
fieldMatrix(recordsEngine({
  name: 'JSON keyed by id, the field deeper, null when empty', types: ['number', 'date', 'choice', 'list', 'yesno'], contract: { records: 'things', keyedBy: 'id', identifier: undefined, absent: 'null' },
  layout: things => wrap(Object.fromEntries(things.map(({ id, value, ...r }) => [id, { ...r, about: { value } }])), '\t'), at: r => r.about.value, cleared: null, field: { every: { path: 'about.value' } },
}))
fieldMatrix(recordsEngine({ name: 'JSON with words for yes and no', types: ['yesno'], layout: things => wrap(things, 2), disk: value => value ? 'ja' : 'nein', field: { yesno: { values: ['ja', 'nein'] } } }))
