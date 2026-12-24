// T-U-166: the field matrix (../fieldMatrix.mjs) over YAML records files: block and flow style, CRLF,
// and records keyed by id.
import { fieldMatrix, refused } from '../fieldMatrix.mjs'
import { recordsEngine } from './fieldMatrixFiles.mjs'

// YAML, with comments in every record and around them.
const scalar = value => JSON.stringify(value)
const item = r => `  - id: ${r.id} # the id\n    kept: ${r.kept}\n${r.value === undefined ? '' : Array.isArray(r.value) ? '    value:\n' + r.value.map(x => `      - ${scalar(x)}\n`).join('') : `    value: ${scalar(r.value)} # held\n`}    extra: { list: [1, 2], no: "no" }\n`
const block = things => `# A made-up list\napp: Made up\non: off\nthings: # below\n${things.map(item).join('  # between\n')}after:\n  - x # end\n`
// A whole number YAML would hold in digits but that isn't one of JavaScript's exact numbers would be
// read back as inexact, so it's refused; a zero keeps its sign (js-yaml drops it).
const yamlNumbers = { number: { large: refused('invalid-value'), 'minus zero': { disk: 0, read: -0 } } }
fieldMatrix(recordsEngine({ name: 'YAML', format: 'yaml', layout: block, changes: yamlNumbers }))
fieldMatrix(recordsEngine({ name: 'YAML, CRLF', format: 'yaml', types: ['text', 'list', 'date', 'yesno'], layout: things => block(things).replace(/\n/g, '\r\n') }))
fieldMatrix(recordsEngine({ name: 'YAML in flow style', format: 'yaml', changes: yamlNumbers, layout: things => `app: Made up\nthings: ${JSON.stringify(things)}\nafter: [x]\n` }))
fieldMatrix(recordsEngine({
  name: 'YAML keyed by id', format: 'yaml', types: ['date', 'choice', 'list', 'yesno'], contract: { records: 'things', keyedBy: 'id', identifier: undefined },
  layout: things => `app: Made up\nthings:\n${things.map(({ id, ...r }) => `  ${id}:\n${item({ id, ...r }).split('\n').slice(1).join('\n')}`).join('')}after: [x]\n`,
}))
