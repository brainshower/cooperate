import { describe, expect, it, test } from 'vitest'
import { actionHelpExamples } from './actionArguments'
import { checkText } from './extensionCheckText'
import { checkInputValues, type ActionDeclaration } from './actionSchema'
import { parseSideFieldChoices } from './sideFieldChoices'
import { BRAND } from './brand'
import { actionHelp, formatActionHelp } from './actionHelp'
import { accessEntries, accessSentenceEnglish, addedAccess, checkManifest, type ExtensionDeclaration } from './extensionDeclaration'
import { completeFolder } from './__fixtures__/declarations'

const contacts = {
  title: 'Contacts sheet', meaning: 'People and their companies', kind: 'spreadsheet',
  formats: ['xlsx', 'csv', 'tsv', 'ods', 'numbers'], access: 'read-write',
  contract: 'sources/contacts.contract.json', connector: 'sources/check.mjs', starts: 'new-file',
}
const manifest = {
  id: 'crm', name: 'CRM', panels: [{ id: 'crm', label: 'CRM' }], whenToUse: 'Keep contacts and calls.',
  sources: { contacts },
}
const add = {
  title: 'Add contact', description: 'Add a person to the sheet.', access: 'write', uses: ['contacts'],
  inputs: { name: { type: 'text', required: true, meaning: 'Full name' } },
  returns: { type: 'record', of: 'contacts', meaning: 'The new contact' },
  errors: { 'duplicate-email': 'Already in the sheet.', 'no-room': 'The sheet is full.' },
  examples: [
    { meaning: 'Add a contact', input: { name: 'Jane' }, today: '2026-11-26', data: 'as-is', replace: { 'contacts.xlsx': 'contacts-expanded.xlsx' }, then: [{ added: { name: 'Jane' }, in: 'contacts' }] },
    { meaning: 'Duplicate email', input: { name: 'Jane' }, expect: 'duplicate-email', help: false },
    { meaning: 'Full sheet', input: { name: 'Jane' }, expect: 'no-room' },
  ],
}
const find = {
  title: 'Find contacts', description: 'Find matching contacts.', access: 'read', uses: ['contacts'],
  inputs: { tag: { type: 'list', of: 'text', meaning: 'Filter tags' } },
  returns: { type: 'records', of: 'contacts', meaning: 'Matching contacts' },
}
const checkActions = (actions: unknown) => checkManifest({ ...manifest, actions }, completeFolder)
const checkSource = (source: unknown, id = 'contacts') => checkManifest({ ...manifest, sources: { [id]: source } }, completeFolder)
const checkInput = (decl: unknown) => checkActions({ find: { ...find, inputs: { test: decl } } })
const problemsAt = (result: ReturnType<typeof checkManifest>) => result.problems.map(p => p.path)

test('T-U-097 accepts package-relative and fixture-relative examples and keeps replacements inside test-files/', () => {
  const check = (name: string, fixtures: string[]) => {
    const actions = { add: { ...add, examples: add.examples.map((e, index) => index === 0 ? { ...e, replace: { 'contacts.xlsx': name } } : e) } }
    return checkManifest({ ...manifest, actions }, { ...completeFolder, fileExists: path => !path.startsWith('test-files/') || fixtures.includes(path) })
  }
  for (const name of ['other.csv', 'test-files/other.csv', 'test-files\\other.csv'])
    expect(check(name, ['test-files/other.csv']).problems).toEqual([])
  expect(check('test-files/legacy.csv', ['test-files/test-files/legacy.csv']).problems).toEqual([])
  for (const name of ['../other.csv', 'test-files/../other.csv', '/other.csv'])
    expect(problemsAt(check(name, []))).toContain('actions.add.examples.0.replace.contacts.xlsx')
})

describe('extension source declarations', () => {
  it('T-U-001 keeps the spreadsheet source keys and supplies an item kind for a file-only extension', () => {
    const result = checkManifest(manifest, completeFolder)
    expect(result.problems).toEqual([])
    expect(result.declaration?.sources).toEqual(manifest.sources)
    expect(result.declaration?.data.itemKinds.item.actions).toContain('new')
  })
  it.each([
    ['title', ''], ['meaning', ''], ['kind', 'unknown-source'], ['formats', ['xlsb']], ['formats', []],
    ['access', 'owner'], ['contract', '../outside.json'], ['connector', '/tmp/hook.js'], ['tools', []], ['starts', 'empty'],
  ])('T-U-002 rejects a broken source %s with a key path', (key, val) => {
    expect(problemsAt(checkSource({ ...contacts, [key]: val }))).toContain('sources.contacts.' + key)
  })
  it('T-U-002 rejects bad source ids and a missing contract', () => {
    expect(problemsAt(checkSource(contacts, 'Contacts'))).toContain('sources.Contacts')
    const result = checkManifest(manifest, { ...completeFolder, fileExists: p => !p.endsWith('.json') })
    expect(problemsAt(result)).toContain('sources.contacts.contract')
  })
  it('T-U-003 refuses an item file in a manifest', () => {
    expect(problemsAt(checkSource({ ...contacts, path: '/some/contacts.xlsx' }))).toContain('sources.contacts.path')
  })
  it('T-U-029 T-U-030 accepts the Phase A workbook and delimited contract keys and names unknown keys at install', () => {
    const fields = {
      id: { type: 'text', column: 'Email', required: true, format: 'email', link: true },
      qty: { type: 'number', column: 'Quantity', whole: true, min: 0, max: 99, decimals: 0 },
      day: { type: 'date', column: 'Day' }, ok: { type: 'yesno', column: 'Active' },
      tags: { type: 'list', column: 'Tags', separator: ',' },
      state: { type: 'choice', column: 'State', allowed: ['New'], allowedFrom: { sheet: 'States', range: 'A1:A10' } },
    }
    const workbook = { format: 'xlsx', sheet: 'People', headerRow: 2, identifier: 'id', end: 'blank-row',
      table: 'Contacts', columns: 'A:F', values: { title: 'A1' }, fields }
    const csv = { format: 'csv', delimiter: ';', decimal: ',', dateFormat: 'DD/MM/YYYY', yesno: ['yes','no'],
      identifier: 'id', headerRow: 1, end: 'blank-row', fields }
    const inspect = (contract: unknown) => checkManifest(manifest, { ...completeFolder, readText: () => JSON.stringify(contract),
      fileExists: path => !path.endsWith('.side-fields.json') && (path === contacts.contract || path === contacts.connector || path === 'index.html') })
    expect(inspect(workbook).problems).toEqual([])
    expect(inspect(csv).problems).toEqual([])
    const problems = inspect({ ...workbook, sheetz: 'People', fields: { ...fields, id: { ...fields.id, mandatory: true } } }).problems
    expect(problems.map(problem => problem.message).join(' ')).toMatch(/sheetz/)
    expect(problems.map(problem => problem.message).join(' ')).toMatch(/mandatory/)
  })
  it('T-U-086 keeps read and write actions, multi-source calls, examples, and all assertion shapes', () => {
    const log = {
      ...add, title: 'Log call', uses: ['contacts', 'call'],
      inputs: {
        contact: { type: 'record', in: 'contacts', required: true, meaning: 'Who' },
        on: { type: 'date', default: 'today', meaning: 'When' },
        notes: { type: 'markdown', meaning: 'Call notes' },
      },
      returns: { type: 'record', of: 'call', meaning: 'New call' }, errors: {},
      examples: [{ input: { contact: 'jane@example.test' }, meaning: 'Log a call', then: [
        { added: { contact: 'Jane' }, in: 'call' }, { record: 'Jane', fields: { contacted: true } },
        { removed: 'Old' }, { result: ['Jane', { id: 'Jane' }] }, { value: { count: 1 } },
        { problems: [{ row: 2 }] }, { fileFields: { updated: '2026-11-26' } },
      ] }],
    }
    const actions = { 'add-contact': add, 'find-contact': find, 'log-call': log }
    const result = checkManifest({ ...manifest, data: {
      itemKinds: { crm: { actions: ['new', 'open'], records: ['call'] } }, recordKinds: { call: {} },
    }, actions }, completeFolder)
    expect(result.problems).toEqual([])
    expect(result.declaration?.actions).toEqual(actions)
  })
  it.each(['help', 'undo', 'refresh', 'addContact', '-add'])('T-U-087 rejects action id %s', name => {
    expect(problemsAt(checkActions({ [name]: add }))).toContain('actions.' + name)
  })
  it('T-U-087 reports missing text, reserved codes, and successful examples missing assertions', () => {
    const paths = problemsAt(checkActions({ broken: {
      ...add, description: ' ', title: undefined, errors: { 'check-failed': 'oops', 'open-elsewhere': 'close', busy: 'wait' },
      examples: [{ meaning: 'X', input: { name: 'X' } }],
    } }))
    expect(paths).toEqual(expect.arrayContaining(['title', 'description', 'errors.check-failed', 'errors.open-elsewhere', 'errors.busy', 'examples.0.then'].map(k => 'actions.broken.' + k)))
  })
  it.each([
    [{ type: 'choice' }, '.allowed'], [{ type: 'list', of: 'choice' }, '.of'],
    [{ type: 'number', allowed: ['x'] }, '.allowed'], [{ type: 'number', default: 'NaN' }, '.default'],
    [{ type: 'record', in: 'nowhere' }, '.in'], [{ type: 'text', required: true, default: 'a' }, '.default'],
    [{ type: 'unknown' }, '.type'], [{ type: 'object', fields: { sub: { type: 'object', meaning: 'Nested', fields: {} } } }, '.fields.sub'],
    [{ type: 'choice', from: 'missing.color' }, '.from'],
  ])('T-U-097 refuses invalid type or reference %j', (input, sub) => {
    expect(problemsAt(checkInput({ ...input, meaning: 'Test' }))).toContain('actions.find.inputs.test' + sub)
  })
  it('T-U-097 lists all independent name, text, reference, example, and source problems', () => {
    const result = checkManifest({ ...manifest, id: 'workspace', actions: {
      broken: { ...add, uses: ['unknown'], inputs: { 'no-echo': { type: 'yesno' } },
        returns: { type: 'record', meaning: 'A record' }, examples: [
          { meaning: 'Bad replacement', then: [], input: { unknown: 2 }, replace: { 'contacts.xlsx': '../test.xlsx' } },
        ] },
    } }, completeFolder)
    expect(problemsAt(result)).toEqual(expect.arrayContaining(['id', ...[
      'uses.0', 'inputs.no-echo', 'inputs.no-echo.meaning', 'returns.of', 'examples.0.input.unknown',
      'examples.0.then', 'examples.0.replace.contacts.xlsx', 'examples',
    ].map(k => 'actions.broken.' + k)]))
  })
  it('T-U-097 checks example inputs except for an example expecting invalid-input', () => {
    const example = { input: { name: 3 }, meaning: 'Wrong type', expect: 'invalid-input' }
    expect(checkActions({ add: { ...add, examples: [...add.examples, example] } }).problems).toEqual([])
    expect(problemsAt(checkActions({ add: { ...add, examples: [{ ...example, expect: 'duplicate-email' }] } }))).toContain('actions.add.examples.0.input.name')
  })
  it('T-U-097 reports contract key typos with the file and field', () => {
    const result = checkManifest(manifest, { ...completeFolder, readText: () => JSON.stringify({
      format: 'xlsx', identifier: 'id', fields: { id: { type: 'text', column: 'Id', requried: true } },
    }) })
    expect(result.problems).toContainEqual(expect.objectContaining({ path: 'sources.contacts.contract', message: expect.stringContaining('fields.id.requried') }))
  })
})

describe('source access on install and replace', () => {
  const entries = (access: string) => accessEntries(checkSource({ ...contacts, access }).declaration!)
  it('T-U-130 names a source, and adding or widening it requires approval', () => {
    const read = entries('read')
    const write = entries('read-write')
    expect(read.map(accessSentenceEnglish)).toEqual(['Reads a Contacts sheet you choose'])
    expect(write.map(accessSentenceEnglish)).toEqual(['Reads and changes a Contacts sheet you choose'])
    expect(addedAccess([], read)).toEqual(read)
    expect(addedAccess(read, write)).toEqual(write)
  })
  it('T-U-132 preserves approval on a same-access or narrower replacement', () => {
    expect(addedAccess(entries('read-write'), entries('read-write'))).toEqual([])
    expect(addedAccess(entries('read-write'), entries('read'))).toEqual([])
  })
})

test('T-U-116 refuses reserved CLI option names in installed action inputs',()=>{
  const reserved=['item','input','json','dry-run','wait','limit','cursor','jsonl','help','workspace','format','quiet','timeout','version','no-active']
  const declaration={type:'text',meaning:'Example input'}
  const result=checkActions({find:{...find,inputs:Object.fromEntries([...reserved,'active'].map(name=>[name,declaration]))}})
  expect(result.problems.map(p=>p.path)).toEqual(reserved.map(name=>'actions.find.inputs.'+name))
})


test('T-U-086 renders visible examples as a runnable command and identical JSON in the action\'s help', () => {
  const input = { person: "O'Neil", details: { role: 'buyer' }, tags: ['warm', 'new'] }
  const declaration: ActionDeclaration = {
    title: 'Add contact', description: 'Adds the contact.', access: 'write', uses: ['contacts'],
    returns: { type: 'nothing', meaning: 'The write is complete.' },
    examples: [
      { meaning: 'Add the buyer', input, then: [{ added: { person: "O'Neil" } }] },
      { meaning: 'Private setup', input: {}, expect: 'invalid-input', help: false },
    ],
  }
  const examples = actionHelpExamples('crm', { 'add-contact': declaration })
  expect(examples).toHaveLength(1)
  const [example] = examples
  const json = JSON.stringify(input)
  const command = `${BRAND.pinned.cliCommand} crm add-contact --input '${json.replace("O'Neil", "O'\\''Neil")}'`
  expect(example).toEqual({ action: 'add-contact', meaning: 'Add the buyer', input, command })
  const help = actionHelp({ id: 'crm', name: 'CRM', actions: { 'add-contact': declaration } } as unknown as ExtensionDeclaration, 'add-contact')!
  const human = formatActionHelp(help)
  expect(human).toContain(`  Add the buyer\n    ${command}\n    ${json}`)
  expect(human).not.toContain('Private setup')
})

describe('Phase B data source kinds', () => {
  const base = { title: 'Books', meaning: 'The reading list', access: 'read-write' }
  it.each([
    { kind: 'records-file', formats: ['json','yaml'], contract: 'books.json' },
    { kind: 'markdown-folder', contract: 'notes.json' },
    { kind: 'document', formats: ['pptx'], access: 'read', contract: 'slide.mjs' },
    { kind: 'mcp', tools: { read: ['get_books'], write: ['add_book'] } },
  ])('T-U-005 accepts a $kind manifest', spec => {
    expect(checkSource({ ...base, ...spec }).problems).toEqual([])
  })
  it.each([
    [{ read: [], write: ['add'] }, 'read-write', 'tools.read'],
    [{ read: ['list'] }, 'read-write', 'tools.write'],
    [{ read: ['add'], write: ['add'] }, 'read-write', 'tools'],
    [{ read: [34] }, 'read', 'tools.read'],
  ])('T-U-138 rejects inconsistent server tool declarations', (tools, access, key) => {
    expect(problemsAt(checkSource({ ...base, kind: 'mcp', tools, access }))).toContain('sources.contacts.' + key)
  })
  it('T-U-005 accepts a document stand-in naming a declared record kind and field, and refuses one that does not', () => {
    const lease = { ...base, kind: 'document', formats: ['txt'], access: 'read', contract: 'lease.mjs' }
    const data = { itemKinds: { item: { label: 'item', plural: 'items', actions: ['new', 'open'], records: ['lease'] } }, recordKinds: { lease: { label: 'lease', plural: 'leases', fields: { scan: { type: 'file', meaning: 'The scan' } } } } }
    const check = (standIn: unknown, kind = 'document') => checkManifest({ ...manifest, data, sources: { lease: { ...lease, kind, ...(kind !== 'document' && { formats: ['json'], access: 'read-write' }), standIn } } }, completeFolder)
    expect(check({ record: 'lease', file: 'scan', original: 'source' }).problems).toEqual([])
    expect(problemsAt(check({ record: 'lease', file: 'missing' }))).toContain('sources.lease.standIn')
    expect(problemsAt(check({ record: 'contract', file: 'scan' }))).toContain('sources.lease.standIn')
    expect(problemsAt(check({ record: 'lease', file: 'scan', guess: true }))).toContain('sources.lease.standIn')
    expect(problemsAt(check({ record: 'lease', file: 'scan' }, 'records-file'))).toContain('sources.lease.standIn')
  })
  it('T-U-138 rejects connectors and contracts on an MCP source', () => {
    const result = checkSource({ ...base, kind: 'mcp', access: 'read', tools: {read:['list']}, contract:'ignored.json', connector:'ignored.mjs' })
    expect(problemsAt(result)).toEqual(expect.arrayContaining(['sources.contacts.contract','sources.contacts.connector']))
  })
  it('T-U-031 validates paths, identifier and unsupported contract keys for records files', () => {
    const spec = { ...base, kind: 'records-file', formats:['yaml'], contract:'books.json' }
    const contract = { format:'yaml', records:'shelves.books',identifier:'id',normalize:'digits',fields:{ id:{path:'isbn',type:'text'},names:{path:'authors[].name',type:'list'} },fileFields:{updated:{path:'updated',onWrite:'today',type:'date'}} }
    const run = (contents: unknown) => checkManifest({ ...manifest, sources:{books:spec} }, {
      ...completeFolder, fileExists: path => path==='books.json' || path==='index.html', readText: () => JSON.stringify(contents),
    })
    expect(run(contract).problems).toEqual([])
    expect(run({...contract, identifier:undefined, keyedBy:'id', fields:{id:{type:'text'},amount:{type:'number',decimals:2,absent:'omit'}}}).problems).toEqual([])
    expect(run({...contract,fileFields:{updated:{type:'date',onWrites:'today'}}}).problems[0]?.message).toContain('onWrites')
    expect(run({...contract,fields:{id:{type:'typo'}}}).problems[0]?.message).toContain(checkText('schema.unknownFieldType'))
    expect(run({...contract, identifier:'unlisted', fields:{id:{type:'text',path:1}}, surprises:true}).problems.map(p=>p.message).join(' ')).toMatch(/surprises.*identifier.*path/)
  })
})

describe('install-check and input problems come from the extensionChecks resources', () => {
  it('names each problem in the resource wording, with its values filled', () => {
    const problems: Array<[string, string]> = []
    checkInputValues({ n: { type: 'number', meaning: 'N', min: 2, max: 5 }, name: { type: 'text', meaning: 'Name', required: true } }, { n: 1, other: true }, (at, message) => problems.push([at, message]))
    expect(problems).toEqual([['other', checkText('schema.notAnInput')], ['n', checkText('schema.atLeast', { min: 2 })], ['name', checkText('schema.required')]])
    expect(checkText('schema.atLeast', { min: 2 })).toContain('2')
  })
  it('refuses side fields that reuse a spreadsheet field, in the resource wording', () => {
    const contract = { identifier: 'id', fields: { id: {}, name: {} } }
    expect(() => parseSideFieldChoices(JSON.stringify({ identifier: 'id', fields: { name: { type: 'text', meaning: 'Name' } } }), contract))
      .toThrow(checkText('sideFields.separate', { field: 'name' }))
    expect(() => parseSideFieldChoices(JSON.stringify({ identifier: 'other', fields: { note: { type: 'text', meaning: 'Note' } } }), contract))
      .toThrow(checkText('sideFields.identifier'))
  })
})
