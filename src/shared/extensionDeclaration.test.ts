import { describe, expect, it, test } from 'vitest'
import { accessEntries, accessSentenceEnglish, accessSummary, addedAccess, checkManifest, describeItemKinds, describeRecordKind, parseManifestText, problemLine, type ManifestProbe } from './extensionDeclaration'
import { BROKEN_MANIFEST, DASHBOARD_MANIFEST, INVALID_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, SERVER_MANIFEST, TRACKER_MANIFEST, completeFolder, declarationOf } from './__fixtures__/declarations'
import { BRAND } from './brand'
import { checkText } from './extensionCheckText'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const clone = <T>(value: T): any => JSON.parse(JSON.stringify(value))
/** The notes manifest with one thing changed. */
function notes(change: (manifest: any) => void): unknown { const manifest = clone(NOTES_MANIFEST); change(manifest); return manifest }
const problemsOf = (manifest: unknown, probe: ManifestProbe = completeFolder) => checkManifest(manifest, probe).problems

describe(checkManifest, () => {
  const rules: Array<[string, (manifest: any) => void, string, RegExp]> = [
    ['an id with capitals', m => { m.id = 'Notes' }, 'id', /lowercase/],
    ['no name', m => { delete m.name }, 'name', /name/],
    ['a bad icon name', m => { m.icon = 'Note Pencil' }, 'icon', /icon name/],
    ['no when to use it', m => { delete m.whenToUse }, 'whenToUse', /when an agent should use/],
    ['no panel', m => { m.panels = [] }, 'panels', /exactly one panel/],
    ['a panel without a label', m => { m.panels = [{ id: 'a' }] }, 'panels.0', /"id" and a "label"/],
    ['a kind name with a space', m => { m.data.itemKinds['contact list'] = m.data.itemKinds.board }, 'data.itemKinds.contact list', /kind name/],
    ['a record kind with a dash', m => { m.data.recordKinds['to-do'] = { fields: {} } }, 'data.recordKinds.to-do', /lowercase letters and digits/],
    ['no kinds of item', m => { m.data.itemKinds = {} }, 'data.itemKinds', /at least one kind of item/],
    ['a kind with no actions', m => { m.data.itemKinds.board.actions = [] }, 'data.itemKinds.board.actions', /must list what this kind allows/],
    ['a kind without open', m => { m.data.itemKinds.board.actions = ['new', 'rename'] }, 'data.itemKinds.board.actions', /must include "open"/],
    ['a single kind with more than open', m => { m.data.itemKinds.board = { actions: ['new', 'open'], single: true } }, 'data.itemKinds.board.actions', /exactly \["open"\]/],
    ['only open without single', m => { m.data.itemKinds.board.actions = ['open'] }, 'data.itemKinds.board.actions', /"single": true/],
    ['a single kind holding records', m => { m.data.itemKinds.board = { actions: ['open'], single: true, records: ['note'] } }, 'data.itemKinds.board.records', /holds no records/],
    ['records naming an undeclared kind', m => { m.data.itemKinds.board.records.push('ghost') }, 'data.itemKinds.board.records', /not a declared kind of record/],
    ['an unknown field type', m => { m.data.recordKinds.note.fields.color.type = 'colour' }, 'data.recordKinds.note.fields.color', /"type" must be one of/],
    ['a non-boolean interaction state', m => { m.data.recordKinds.note.fields.color.interactionState = 'yes' }, 'data.recordKinds.note.fields.color', /"interactionState" must be true or false/],
    ['a choice with nothing allowed', m => { m.data.recordKinds.note.fields.color.allowed = [] }, 'data.recordKinds.note.fields.color', /"allowed" must list at least one value/],
    ['a list of lists', m => { m.data.recordKinds.note.fields.tags.of = 'list' }, 'data.recordKinds.note.fields.tags', /"of" must be one of/],
    ['min above max', m => { m.data.recordKinds.note.fields.w = { type: 'number', min: 600, max: 80 } }, 'data.recordKinds.note.fields.w', /"min" must not be above "max"/],
    ['a link to an undeclared kind', m => { m.data.recordKinds.note.fields.group.to.kind = 'ghost' }, 'data.recordKinds.note.fields.group.to', /not a declared kind of record/],
    ['a link with a bad scope', m => { m.data.recordKinds.note.fields.group.to.scope = 'anywhere' }, 'data.recordKinds.note.fields.group.to', /"same-item" or "other-item"/],
    ['an other-item link without its item kind', m => { m.data.recordKinds.note.fields.group.to = { kind: 'group', scope: 'other-item' } }, 'data.recordKinds.note.fields.group.to', /"to.itemKind" must be a declared kind of item/],
    ['a reserved field name', m => { m.data.recordKinds.note.fields.updatedBy = { type: 'text' } }, 'data.recordKinds.note.fields.updatedBy', /can't be declared/],
    ['a format above 1 with no upgrade', m => { m.data.formatVersion = 2 }, 'data.upgrade', /required when "formatVersion" is above 1/],
    ['a format that is not a whole number', m => { m.data.formatVersion = 1.5 }, 'data.formatVersion', /whole number/],
    ['new items saved outside the workspace', m => { m.data.newItemsIn = { folder: '../elsewhere' } }, 'data.newItemsIn', /inside the workspace/],
    ['new items saved in .cooperate', m => { m.data.newItemsIn = { folder: `${TEST_PROJECT_DIR}/mine` } }, 'data.newItemsIn', /inside the workspace/],
    ['reads naming itself', m => { m.reads = [{ extension: 'notes-fixture', kinds: ['note'] }] }, 'reads.0', /its own data/],
    ['changes with no kinds', m => { m.changes = [{ extension: 'tracker-fixture', kinds: [] }] }, 'changes.0.kinds', /at least one kind of record/],
    ['a setting named name', m => { m.data.settings = { name: { type: 'text' } } }, 'data.settings.name', /every item has/],
    ['a link as a setting', m => { m.data.settings = { home: { type: 'link', to: { kind: 'note', scope: 'same-item' } } } }, 'data.settings.home', /can't be a link/],
  ]
  it.each(rules)('T-U-012 %s is one problem naming the file, the path and the rule', (_name, change, path, message) => {
    const problems = problemsOf(notes(change))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({ file: 'manifest.json', path })
    expect(problems[0]!.message).toMatch(message)
  })

  it('T-U-012 a sample or upgrade file that is not there is a problem naming that file', () => {
    const missing = (name: string): ManifestProbe => ({ fileExists: file => file !== name, dirExists: dir => dir !== name, exportsUpgrade: () => true })
    expect(problemsOf(notes(m => { m.guide = 'GUIDE.md' }))).toStrictEqual([{ file: 'manifest.json', path: 'guide', message: checkText('manifest.guide') }])
    expect(problemsOf(NOTES_MANIFEST, missing('sample'))).toStrictEqual([{ file: 'sample', message: 'missing' }])
    expect(problemsOf(NOTES_V2_MANIFEST, missing('upgrade.js'))).toStrictEqual([{ file: 'upgrade.js', message: 'missing' }])
    expect(problemsOf(NOTES_V2_MANIFEST, { ...completeFolder, exportsUpgrade: () => false })).toStrictEqual([{ file: 'upgrade.js', message: 'must export a function named "upgrade"' }])
  })

  it('T-U-012 the invalid fixture reports all its problems in one refusal', () => {
    const problems = problemsOf(INVALID_MANIFEST, { ...completeFolder, fileExists: () => false })
    expect(problems.map(problem => problem.path ?? problem.file)).toStrictEqual(['panels', 'index.html', 'cateApi.0', 'data.upgrade', 'data.itemKinds.board.records',
      'data.itemKinds.board.actions', 'data.recordKinds.note.fields.color', 'data.recordKinds.note.fields.id', 'data.recordKinds.note.fields.w'])
    expect(checkManifest(INVALID_MANIFEST, completeFolder).declaration).toBeNull()
    expect(problemLine(problems[6]!)).toBe('manifest.json: data.recordKinds.note.fields.color: "allowed" must list at least one value')
  })

  it('T-U-013 a missing entry file is { file: "index.html", message: "missing" }, for the default and a named entry', () => {
    const none: ManifestProbe = { ...completeFolder, fileExists: () => false }
    expect(problemsOf(NOTES_MANIFEST, none)).toStrictEqual([{ file: 'index.html', message: 'missing' }])
    expect(problemsOf(notes(m => { m.frontend = 'dist/panel.html' }), none)).toStrictEqual([{ file: 'dist/panel.html', message: 'missing' }])
    // A server-backed extension serves its own pages.
    expect(problemsOf(SERVER_MANIFEST, none)).toStrictEqual([])
  })

  it('T-U-013 invalid JSON names the file and the line and column of the error', () => {
    const parsed = parseManifestText('{\n  "id": "a",\n  oops\n}')
    expect(parsed).toStrictEqual({ problem: { file: 'manifest.json', message: expect.stringMatching(/^not valid JSON \(line 3, column 3\): /) } })
    expect(parseManifestText('{"id":"a"}')).toStrictEqual({ value: { id: 'a' } })
    expect(problemsOf('nope')).toStrictEqual([{ file: 'manifest.json', message: 'must be a JSON object' }])
  })

  it('T-U-014 a declaration that widens a rule is a problem', () => {
    expect(problemsOf(notes(m => { m.data.itemKinds.board.actions.push('delete-by-agent') }))[0]!.message).toMatch(/"delete-by-agent" is not an action/)
    expect(problemsOf(notes(m => { m.data.recordKinds.note.fields.stamp = { type: 'date', setBy: 'cate', changeable: true } }))[0]!.message).toMatch(/can't be marked changeable/)
    expect(problemsOf(notes(m => { m.data.recordKinds.note.fields.created = { type: 'date', changeable: true } }))[0]!.message).toMatch(/can't be declared/)
    expect(problemsOf(notes(m => { m.cateApi.push('terminal') }))[0]).toMatchObject({ path: 'cateApi.2' })
    expect(problemsOf(notes(m => { m.id = 'kanban' }), completeFolder)).toHaveLength(0)
    expect(checkManifest(notes(m => { m.id = 'kanban' }), completeFolder, { reservedIds: ['kanban'] }).problems[0]!.message).toMatch(/built-in panel/)
  })

  it('T-U-014 every valid fixture passes, with defaults filled and its version ignored', () => {
    for (const manifest of [NOTES_MANIFEST, NOTES_V2_MANIFEST, TRACKER_MANIFEST, DASHBOARD_MANIFEST, SERVER_MANIFEST, BROKEN_MANIFEST]) expect(problemsOf(manifest)).toStrictEqual([])
    const declaration = declarationOf(notes(m => { m.version = 'whatever'; delete m.data.itemKinds.board.plural }))
    expect(declaration).not.toHaveProperty('version')
    expect(declaration.data.itemKinds.board).toStrictEqual({ label: 'board', plural: 'boards', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, records: ['note', 'group'] })
    expect(declaration.data).toMatchObject({ formatVersion: 1, newItemsIn: 'workspace', sample: 'sample' })
    // A change is also a read.
    expect(declarationOf({ ...clone(DASHBOARD_MANIFEST), reads: [] }).reads).toStrictEqual([{ extension: 'tracker-fixture', kinds: ['deal'] }])
    expect(declarationOf(DASHBOARD_MANIFEST).data.itemKinds.dashboard).toMatchObject({ single: true, actions: ['open'], records: [] })
  })
})

describe(describe, () => {
  it('exposes explicitly marked interaction state, with ordinary fields releaseable by default', () => {
    const declaration = declarationOf(notes(m => { m.data.recordKinds.note.fields.x.interactionState = true }))
    const fields = describeRecordKind(declaration.data.recordKinds.note!).fields
    expect(fields.find(field => field.name === 'x')).toMatchObject({ interactionState: true })
    expect(fields.find(field => field.name === 'y')).not.toHaveProperty('interactionState')
  })
  it('lists the fields the product sets around the declared ones, and what can change', () => {
    const declaration = declarationOf(NOTES_MANIFEST)
    const note = describeRecordKind(declaration.data.recordKinds.note!)
    expect(note.fields.map(field => field.name)).toStrictEqual(['id', 'color', 'x', 'y', 'w', 'tags', 'done', 'group', 'picture', 'created', 'updated', 'updatedBy'])
    expect(note.fields[0]).toStrictEqual({ name: 'id', meaning: 'The note\'s id', type: 'text', required: false, setBy: 'cate', changeable: false })
    expect(note.fields[1]).toStrictEqual({ name: 'color', meaning: 'Paper color', type: 'choice', required: false, allowed: ['yellow', 'pink', 'blue', 'green'], changeable: true })
    expect(note.fields.find(field => field.name === 'group')!.to).toStrictEqual({ kind: 'group', scope: 'same-item' })
    expect(note.body).toStrictEqual({ meaning: 'The note\'s text', type: 'markdown', required: true })
    expect(describeItemKinds(declaration.data)).toStrictEqual([{ kind: 'board', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, recordKinds: ['note', 'group'] }])
  })
})

describe('access', () => {
  const names = (id: string) => id === 'tracker-fixture' ? { name: 'Tracker Fixture', plural: (kind: string) => declarationOf(TRACKER_MANIFEST).data.recordKinds[kind]?.plural } : undefined

  it('T-U-035 one fixed sentence per scope, own items, read, change and server, workspace read first, then its own data', () => {
    const everything = declarationOf({ ...clone(DASHBOARD_MANIFEST), cateApi: ['files.drop', 'agent', 'browser', 'ui.notify', 'workspace.read', 'storage'], server: { command: 'node server.js' },
      data: clone(NOTES_MANIFEST.data), reads: [{ extension: 'tracker-fixture', kinds: ['person'] }] })
    expect(accessEntries(everything, names).map(accessSentenceEnglish)).toStrictEqual([
      'Read files in your workspaces',
      'Save notes and groups in the folders it creates',
      'Show notifications',
      'Open pages in a browser panel',
      'Start and talk to agents',
      'Receive files you drop on it',
      'Read people in Tracker Fixture',
      'Read deals in Tracker Fixture',
      'Change deals in Tracker Fixture',
      'Run its own program on this computer',
    ])
  })

  it('T-U-035 nothing it cannot reach is listed, and an extension that is not installed is named by its id', () => {
    expect(accessEntries(declarationOf(TRACKER_MANIFEST)).map(accessSentenceEnglish)).toStrictEqual(['Save deals, stages, people and companies in the folders it creates'])
    // A single kind with no records saves nothing.
    expect(accessEntries(declarationOf(DASHBOARD_MANIFEST)).map(accessSentenceEnglish)).toStrictEqual(['Read deals in tracker-fixture', 'Read notes in notes-fixture', 'Change deals in tracker-fixture'])
  })

  it('T-U-035 Settings joins them into one sentence', () => {
    const entries = accessEntries(declarationOf(NOTES_MANIFEST))
    expect(accessSummary(entries)).toBe('Can read files in your workspaces, save notes and groups in the folders it creates, and show notifications.')
    expect(accessSummary(entries.slice(0, 2))).toBe('Can read files in your workspaces and save notes and groups in the folders it creates.')
    expect(accessSummary(entries.slice(0, 1))).toBe('Can read files in your workspaces.')
    expect(accessSummary([])).toBe('')
  })

  it('T-U-035 what a replace gains is told apart by entry, not by wording', () => {
    const before = accessEntries(declarationOf({ ...clone(DASHBOARD_MANIFEST), changes: [] }), names)
    const after = accessEntries(declarationOf(DASHBOARD_MANIFEST), names)
    expect(addedAccess(before, after).map(accessSentenceEnglish)).toStrictEqual(['Change deals in Tracker Fixture'])
    expect(addedAccess(after, before)).toStrictEqual([])
  })

  it('T-U-036 a scope outside the table is refused for an agent-built extension', () => {
    for (const scope of ['terminal', 'canvas', 'editor.write', 'panel', 'coding-agent', 'search', 'workspace']) {
      expect(problemsOf(notes(m => { m.cateApi = [scope] }))).toStrictEqual([{ file: 'manifest.json', path: 'cateApi.0', message: expect.stringContaining(`"${scope}" is not a scope`) }])
    }
    // Its own panel state and the theme need no sentence.
    expect(problemsOf(notes(m => { m.cateApi = ['storage', 'theme'] }))).toStrictEqual([])
    expect(accessEntries(declarationOf(notes(m => { m.cateApi = ['storage', 'theme'] }))).map(entry => entry.id)).toStrictEqual(['own'])
  })
})

test('T-U-063 names the extension and file in the approval card for a custom writer', () => {
  const declaration = declarationOf(NOTES_MANIFEST)
  declaration.sources = { books: { kind: 'records-file', title: 'Books', meaning: 'Reading list', formats: ['json'], access: 'read-write', contract: 'books.contract.json', connector: 'books.mjs' } }
  declaration.customSources = { books: 'books.json' }
  expect(accessEntries(declaration).map(accessSentenceEnglish)).toContain('The ' + declaration.name + ' extension uses its own code to change books.json.')
})
