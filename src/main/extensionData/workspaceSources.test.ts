import fs from 'node:fs/promises'
import { afterEach, expect, vi, test } from 'vitest'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import * as itemExamples from '../actions/itemExamples'
import { SourceRegistry } from '../sources/registry'
import { fingerprintOf } from '../sources/fileSafety'
import { NOTES_MANIFEST, NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, NOTES_UPGRADE, USER, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace } from './testWorkspace'

afterEach(closeWorkspaces)
async function fixture() {
  const extension = knownExtension(NOTES_MANIFEST)
  const contact = { title: 'Contacts sheet', meaning: 'contacts', kind: 'spreadsheet' as const, formats: ['csv' as const], access: 'read-write' as const, contract: 'people.contract.json' }
  extension.declaration.sources = { people: contact }
  const contract = { format: 'csv', delimiter: ',', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } }
  extension.readSourceContract = async () => JSON.stringify(contract)
  const approved: string[] = []
  const workspace = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved] })
  const id = await newBoard(workspace)
  const file = workspace.path('people.csv')
  const content = 'ID,Name\na,Ann\n'
  await fs.writeFile(file, content)
  return { workspace, approved, id, file, content }
}

test('connects only approved files, persists access per item, and disconnects without touching the shared file', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  await expect(w.items.connectSource(id, 'people', file, 'read-write')).rejects.toMatchObject({ code: 'no-access' })
  approved.push(file)
  const first = await w.items.connectSource(id, 'people', file, 'read')
  const second = await newBoard(w, 'Another board')
  expect((await w.items.connectSource(second, 'people', file, 'read-write')).entryId).toBe(first.entryId)
  await w.reopen()
  expect((await w.items.sourceContext(id)).bindings.people).toMatchObject({ path: file, access: 'read', tested: false })
  await w.items.disconnectSource(id, 'people')
  expect((await w.items.sourceRows(id))[0]?.state).toBe('unconnected')
  expect((await w.items.sourceContext(second)).bindings.people?.access).toBe('read-write')
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(content)
})

test('refuses an incompatible replacement, and a missing connected source needs confirmation even for an identical copy', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  const bad = w.path('bad.csv')
  approved.push(file, bad)
  await fs.writeFile(bad, 'bad,header\n1,2\n')
  await w.items.connectSource(id, 'people', file, 'read')
  await expect(w.items.connectSource(id, 'people', bad, 'read-write')).rejects.toThrow()
  const next = w.path('renamed.csv')
  await fs.rename(file, next)
  expect((await w.items.sourceContext(id)).bindings.people).toBeUndefined()
  expect((await w.items.sourceRows(id))[0]).toMatchObject({ state: 'missing', path: file, suggestion: { path: next } })
  await expect(fs.readFile(next, 'utf8')).resolves.toBe(content)
})

test('T-U-128 T-U-129 creates a CSV from its declared layout only when connecting, registered read-write, without replacing an existing file', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  const destination = w.path('new.csv')
  approved.push(file, destination)
  await expect(w.items.connectSource(id, 'people', file, 'read-write', true)).rejects.toMatchObject({ code: 'exists' })
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(content)
  await w.items.connectSource(id, 'people', destination, 'read-write', true)
  expect((await fs.readFile(destination, 'utf8')).trim()).toBe('ID,Name')
  expect((await w.items.sourceContext(id)).bindings.people).toMatchObject({ path: destination, access: 'read-write' })
})

test('T-U-137 re-runs item examples after a version or file change, keeps reads available, and tells the builder why a write is blocked', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  const ext = w.extensions.get('notes-fixture')!
  ext.installedCodeFolder = async () => w.dir
  await fs.writeFile(w.path('people.contract.json'), (await ext.readSourceContract!('people.contract.json'))!)
  ext.declaration.actions = { list: { title: 'List', description: 'Read contacts', access: 'read', uses: ['people'],
    returns: { type: 'records', of: 'people', meaning: 'Contacts' }, examples: [{ meaning: 'Finds the expected test contact', input: {}, data: 'as-is', then: [{ result: ['a'] }] }] } }
  const fail: string[] = []
  await w.reopen({ exampleFailure: async (_extension, message) => { fail.push(message) } })
  await fs.writeFile(w.path('actions.mjs'), 'export default {async list(_, {people}) { return { result: await people.read() } }}')
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  expect((await w.items.sourceContext(id)).bindings.people?.tested).toBe(true)
  ext.version++
  await fs.writeFile(w.path('actions.mjs'), 'export default {list() {return {result:[]}}}')
  await w.items.upgradeExtension(ext.id)
  expect((await w.items.sourceContext(id)).bindings.people).toMatchObject({ path: file, tested: false })
  expect(fail[0]).toContain('Finds the expected test contact')
  const other = w.path('different.csv')
  await fs.writeFile(other, content)
  approved.push(other)
  await expect(w.items.connectSource(id, 'people', other, 'read-write')).rejects.toMatchObject({ code: 'connector-untested' })
  expect((await w.items.sourceContext(id)).bindings.people).toMatchObject({ path: other, tested: false })
  await expect(fs.readFile(other, 'utf8')).resolves.toBe(content)
})

test('T-U-007 keeps an item read-only after the extension widens its declaration, until the user changes the connection',async ()=>{
  const {workspace:w,approved,id,file}=await fixture()
  const ext=w.extensions.get('notes-fixture')!
  const source=ext.declaration.sources!.people
  source.access='read'
  approved.push(file)
  const restricted=await w.items.connectSource(id,'people',file,'read-write')
  expect(restricted.access).toBe('read')
  expect((await w.items.sourceRows(id))[0]).toMatchObject({access:'read',canWrite:false})
  source.access='read-write'
  ext.version++
  await w.items.upgradeExtension(ext.id)
  await w.reopen()
  expect((await w.items.sourceContext(id)).bindings.people?.access).toBe('read')
  await w.items.connectSource(id,'people',file,'read-write')
  expect((await w.items.sourceContext(id)).bindings.people?.access).toBe('read-write')
})

test('T-U-070 re-reads an Excel re-save without a change notice, then distinguishes a real cell edit',async()=>{
  const require=createRequire(import.meta.url)
  const XLSX=require('xlsx-populate'),ZIP=require('jszip')
  const extension=knownExtension(NOTES_MANIFEST)
  extension.declaration.sources={people:{title:'Contacts',meaning:'People',kind:'spreadsheet',formats:['xlsx'],access:'read',contract:'people.json'}}
  const contract=JSON.stringify({format:'xlsx',sheet:'Contacts',headerRow:1,identifier:'name',fields:{name:{column:'Name',type:'text'}}})
  const readContract=vi.fn(async()=>contract)
  extension.readSourceContract=readContract
  const paths:string[]=[]
  const w=await openWorkspace([extension],{approvedSourcePaths:async()=>paths,isOpen:()=>true})
  const id=await newBoard(w),file=w.path('people.xlsx')
  const wb=await XLSX.fromBlankAsync(),sheet=wb.sheet(0).name('Contacts')
  sheet.cell('A1').value('Name');sheet.cell('A2').value('Ada')
  await wb.toFileAsync(file);paths.push(file)
  await w.items.connectSource(id,'people',file,'read')
  const row=async()=>(await w.items.sourceRows(id))[0]
  expect((await row()).outsideChange).toBeUndefined()
  readContract.mockClear()
  const zip=await ZIP.loadAsync(await fs.readFile(file))
  zip.file('docProps/core.xml',(await zip.file('docProps/core.xml').async('text'))+'\n')
  const resaved=await zip.generateAsync({type:'nodebuffer'})
  await fs.writeFile(file,resaved)
  await vi.waitFor(()=>expect(new SourceRegistry(w.dir).list()[0].fingerprint).toBe(fingerprintOf(resaved)),{timeout:3000})
  expect(readContract).toHaveBeenCalled()
  expect((await row()).outsideChange).toBeUndefined()
  sheet.cell('A2').value('Ben');await wb.toFileAsync(file)
  await vi.waitFor(async()=>expect((await row()).outsideChange).toBe(true),{timeout:3000})
})

test('on opening, puts back a source left half written by a crash and clears the copy left beside it', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  const { SourceChange } = await import('../sources/snapshots')
  const { swapper, tempBeside } = await import('../sources/safeWrite')
  const { readOnce } = await import('../sources/fileSafety')
  const context = await w.items.sourceContext(id)
  const change = new SourceChange({ workspaceRoot: w.dir, itemId: id, itemFolder: context.folder, by: { kind: 'user' },
    bindings: { people: { ...context.bindings.people, tested: true } } })
  const bytes = Buffer.from('ID,Name\na,Half written\n')
  const tmp = tempBeside(file)
  await fs.writeFile(tmp, bytes)
  swapper(file, tmp, readOnce(file).fp, bytes).commit(change.beforeSwap('people'))
  // The app stops here: no finish, and a copy of another write is left beside the file.
  const copy = w.path('.people.csv.0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4.tmp')
  await fs.writeFile(copy, 'unfinished copy')
  await w.reopen()
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(content)
  await expect(w.exists('.people.csv.0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4.tmp')).resolves.toBe(false)
  await expect(fs.readdir(w.path('.cooperate', 'sources', 'changes'))).resolves.toStrictEqual([])
})

test('T-U-080 records CoOperate\'s own write at the swap, so a slow step after it never brings the change notice', async () => {
  const { runAction } = await import('../actions/runner')
  const { swapper, tempBeside } = await import('../sources/safeWrite')
  const { readOnce } = await import('../sources/fileSafety')
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { people: { title: 'Contacts sheet', meaning: 'contacts', kind: 'spreadsheet', formats: ['csv'], access: 'read-write', contract: 'people.json' } }
  extension.readSourceContract = async () => JSON.stringify({ format: 'csv', delimiter: ',', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } })
  const approved: string[] = []
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved], isOpen: () => true })
  const id = await newBoard(w), file = w.path('people.csv')
  await fs.writeFile(file, 'ID,Name\na,Ann\n')
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  const context = await w.items.sourceContext(id)
  const lastWriter = () => new SourceRegistry(w.dir).list()[0].lastWriter
  const rows = (text: string) => Object.fromEntries(text.trim().split('\n').slice(1).map(line => line.split(',') as [string, string]))
  let swapped = false
  // The step after the swap is held until the watcher's debounce has run on the swapped file.
  let seenDuringSlowStep: string | undefined
  const people = {
    spec: () => ({ target: file }),
    read: async () => Object.entries(rows(await fs.readFile(file, 'utf8'))).map(([key, name]) => ({ id: key, fields: { name } })),
    check: () => [],
    async snapshot() {
      const now = rows(await fs.readFile(file, 'utf8'))
      if (swapped && seenDuringSlowStep === undefined) {
        const before = vi.getTimerCount()
        // The swap's file event arms the watcher's 100 ms debounce on the fake clock.
        while (vi.getTimerCount() === before) await new Promise(resolve => setImmediate(resolve))
        vi.advanceTimersByTime(500)
        seenDuringSlowStep = lastWriter()
      }
      return now
    },
    prepare(_steps: unknown, options: { verify(after: Record<string, string>, ids: string[]): void }) {
      const bytes = Buffer.from('ID,Name\na,Ann\nb,Bob\n')
      options.verify(rows(bytes.toString()), ['b'])
      return { discard() {}, commit(beforeSwap?: Parameters<ReturnType<typeof swapper>['commit']>[0]) {
        const tmp = tempBeside(file)
        writeFileSync(tmp, bytes)
        const done = swapper(file, tmp, readOnce(file).fp, bytes).commit(beforeSwap)
        swapped = true
        return { changed: ['b'], restore: done.restore }
      } }
    },
  }
  const ext = { schema: { id: 'notes-fixture', actions: { add: { title: 'Add', description: 'Adds a contact.', access: 'write' as const, uses: ['people'], returns: { type: 'nothing' as const, meaning: 'Saved.' } } } },
    code: { add: () => ({ plan: { people: [{ op: 'add' as const, id: 'b', fields: { name: 'Bob' } }] } }) } }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await runAction(ext as never, 'add', {}, { people } as never, { workspace: { workspaceRoot: w.dir, itemId: id, itemFolder: context.folder, by: { kind: 'user' },
      bindings: { people: { ...context.bindings.people, tested: true } }, sourceWritten: entryId => w.items.observeSourceWrite(entryId) } })
  } finally { vi.useRealTimers() }
  expect(seenDuringSlowStep).toBe('app')
  expect(lastWriter()).toBe('app')
  expect((await w.items.sourceRows(id))[0].outsideChange).toBeUndefined()
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('ID,Name\na,Ann\nb,Bob\n')
})

async function leaseFixture() {
  // Not a deck: a lease reader whose plain-text agreement was once attached to its own record.
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { agreement: { title: 'Signed lease', meaning: 'The signed lease', kind: 'document', formats: ['txt'], access: 'read',
    contract: 'agreement.mjs', standIn: { record: 'lease', file: 'scan', original: 'original' } } }
  const approved: string[] = []
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved], approveStandIn: async path => { approved.push(path) } })
  extension.installedCodeFolder = async () => w.dir
  await fs.writeFile(w.path('agreement.mjs'), 'export default {format:"txt",parse:bytes=>({text:new TextDecoder().decode(bytes)}),summarize:doc=>({length:doc.text.length})}\n')
  const id = await newBoard(w)
  const { folder } = await w.items.sourceContext(id)
  const lease = (record: string, original?: string) => fs.writeFile(`${folder}/records/${record}.md`, ['---', 'kind: lease', `id: ${record}`, 'scan: lease.txt', ...(original ? [`original: ${original}`] : []), '---', ''].join('\n'))
  const attach = async (record: string) => {
    await fs.mkdir(`${folder}/files/${record}`, { recursive: true })
    await fs.writeFile(`${folder}/files/${record}/lease.txt`, 'Made-up lease for Unit 4.\n')
    return `${folder}/files/${record}/lease.txt`
  }
  return { w, id, folder, approved, lease, attach }
}

test('T-U-016 opens the item\'s existing attachment as the read-only document its declaration names, offers Locate…, and stays disconnected once the user disconnects', async () => {
  const { w, id, approved, lease, attach } = await leaseFixture()
  await fs.mkdir(`${(await w.items.sourceContext(id)).folder}/records`, { recursive: true })
  await lease('lease_123abc')
  const attachment = await attach('lease_123abc')
  await w.reopen()
  expect(approved).toStrictEqual([attachment])
  expect((await w.items.sourceRows(id)).find(row => row.id === 'agreement')).toMatchObject({ state: 'connected', path: attachment, access: 'read', standIn: true })
  await expect(fs.readFile(attachment, 'utf8')).resolves.toBe('Made-up lease for Unit 4.\n')
  await w.items.disconnectSource(id, 'agreement')
  await w.reopen()
  expect((await w.items.sourceRows(id)).find(row => row.id === 'agreement')).toMatchObject({ state: 'unconnected', standIn: false })
})

test('T-U-016 prefers the approved original over the attachment, and uses no stand-in when the item has two such records', async () => {
  const { w, id, approved, lease, attach } = await leaseFixture()
  await fs.mkdir(`${(await w.items.sourceContext(id)).folder}/records`, { recursive: true })
  const original = w.path('lease-original.txt')
  await fs.writeFile(original, 'Made-up original lease.\n')
  approved.push(original)
  await lease('lease_123abc', original)
  await attach('lease_123abc')
  await w.reopen()
  expect((await w.items.sourceRows(id)).find(row => row.id === 'agreement')).toMatchObject({ state: 'connected', path: original, standIn: false })
  const second = await newBoard(w, 'Second lease')
  const folder = (await w.items.sourceContext(second)).folder
  // The running app may look at the item at any moment, so both records appear in one step.
  const staged = w.path('staged-records')
  await fs.mkdir(staged)
  for (const record of ['lease_aaa111', 'lease_bbb222']) {
    await fs.writeFile(`${staged}/${record}.md`, ['---', 'kind: lease', `id: ${record}`, 'scan: lease.txt', '---', ''].join('\n'))
    await fs.mkdir(`${folder}/files/${record}`, { recursive: true })
    await fs.writeFile(`${folder}/files/${record}/lease.txt`, 'Made-up lease.\n')
  }
  await fs.rename(staged, `${folder}/records`)
  await w.reopen()
  expect((await w.items.sourceRows(second)).find(row => row.id === 'agreement')).toMatchObject({ state: 'unconnected' })
})

async function crashMidWrite(w: Awaited<ReturnType<typeof fixture>>['workspace'], id: string, file: string) {
  const { SourceChange } = await import('../sources/snapshots')
  const { swapper, tempBeside } = await import('../sources/safeWrite')
  const { readOnce } = await import('../sources/fileSafety')
  const context = await w.items.sourceContext(id)
  const change = new SourceChange({ workspaceRoot: w.dir, itemId: id, itemFolder: context.folder, by: { kind: 'user' },
    bindings: { people: { ...context.bindings.people, tested: true } } })
  const bytes = Buffer.from('ID,Name\na,Half written\n')
  const tmp = tempBeside(file)
  await fs.writeFile(tmp, bytes)
  swapper(file, tmp, readOnce(file).fp, bytes).commit(change.beforeSwap('people'))
}

test('keeps the band about a file edited since a crash with the item until the user dismisses it, across restarts', async () => {
  const { workspace: w, approved, id, file } = await fixture()
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  await crashMidWrite(w, id, file)
  await fs.writeFile(file, 'ID,Name\na,Edited in another app\n')
  await w.reopen()
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('ID,Name\na,Edited in another app\n')
  const [notice] = (await w.items.view(id))?.interruptedChanges ?? []
  expect(notice).toMatchObject({ files: ['people.csv'], putBack: false })
  // Not dismissed: it comes back on the next start, once.
  await w.reopen()
  expect((await w.items.view(id))?.interruptedChanges).toStrictEqual([notice])
  await w.items.dismissInterruptedChanges(id)
  expect((await w.items.view(id))?.interruptedChanges).toBeUndefined()
  await w.reopen()
  expect((await w.items.view(id))?.interruptedChanges).toBeUndefined()
})

test('names a source disconnected after a crash by its declared title in the band, not by its id', async () => {
  const { workspace: w, approved, id, file } = await fixture()
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  await crashMidWrite(w, id, file)
  await w.items.disconnectSource(id, 'people')
  await w.reopen()
  const [notice] = (await w.items.view(id))?.interruptedChanges ?? []
  expect(notice).toMatchObject({ files: ['Contacts sheet'], putBack: false })
})

test('has nothing for the band when everything a crash left half written was put back', async () => {
  const { workspace: w, approved, id, file } = await fixture()
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  await crashMidWrite(w, id, file)
  await w.reopen()
  expect((await w.items.view(id))?.interruptedChanges).toBeUndefined()
})

test('puts back an own record a crash left half written before the item is upgraded at the next start', async () => {
  const { SourceChange } = await import('../sources/snapshots')
  const { swapper, tempBeside } = await import('../sources/safeWrite')
  const { readOnce } = await import('../sources/fileSafety')
  const w = await openWorkspace([knownExtension(NOTES_MANIFEST)])
  const id = await newBoard(w)
  const note = await addNote(w, id, 'Written before the crash')
  const { folder } = await w.items.sourceContext(id)
  const file = `${folder}/records/${note}.md`
  const before = await fs.readFile(file, 'utf8')
  // An action's write to the item's own records, cut off after its first record was swapped.
  const change = new SourceChange({ workspaceRoot: w.dir, itemId: id, itemFolder: folder, by: { kind: 'agent', id: 'agent_test', name: 'Test agent' },
    bindings: { note: { entryId: `records_${id}`, path: `${folder}/records`, folder: true, tested: true } } })
  const bytes = Buffer.from(before.replace('Written before the crash', 'Half written'))
  const tmp = tempBeside(file)
  await fs.writeFile(tmp, bytes)
  swapper(file, tmp, readOnce(file).fp, bytes).commit((path, original, after) => change.beforeChild('note')(path, original, after))
  // The extension's next version raises the format: the item is upgraded at the next start.
  w.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE }))
  await w.reopen()
  const shown = done(await w.items.run(AGENT, 'read', { item: id, record: note }))
  expect(shown.body).toBe('Written before the crash')
  expect(shown.fields.due).toBe('2026-12-01')
  expect((await w.items.view(id))?.interruptedChanges).toBeUndefined()
})

async function ownRecordsFixture() {
  const { recordsConnector } = await import('./recordsConnector')
  const { runAction } = await import('../actions/runner')
  const w = await openWorkspace([knownExtension(NOTES_MANIFEST)])
  const id = await newBoard(w)
  const notes = [await addNote(w, id, 'First'), await addNote(w, id, 'Second')].sort()
  const { folder } = await w.items.sourceContext(id)
  const path = (note: string) => `${folder}/records/${note}.md`
  // An action writes both records; someone edits the first in that moment and the second step fails.
  const failPartWay = async () => {
    const real = recordsConnector(folder, w.extensions.get('notes-fixture')!.declaration.data.recordKinds)
    const note = { ...real, prepare: async (steps: never, opts: never) => {
      const made = await real.prepare(steps, opts)
      let calls = 0
      return { ...made, commit: (_: unknown, beforeChild: (...args: unknown[]) => void) => made.commit(undefined, (...args) => {
        beforeChild(...args)
        if (++calls < 2) return
        // The records can't be put back now: another app holds each of them.
        for (const name of notes) writeFileSync(`${folder}/records/~$${name}.md`, '')
        throw new Error('the disk failed')
      }) }
    } }
    const binding = { entryId: `records_${id}`, path: `${folder}/records`, folder: true, tested: true }
    const failed = runAction({ schema: { id: 'notes-fixture', actions: { go: { access: 'write', uses: ['note'] } } },
      code: { go: () => ({ plan: { note: notes.map(note => ({ op: 'set', id: note, body: 'Half written' })) } }) } } as never, 'go', {}, { note } as never,
    { workspace: { workspaceRoot: w.dir, itemId: id, itemFolder: folder, by: { kind: 'user' }, bindings: { note: binding } } })
    await expect(failed).rejects.toMatchObject({ details: { notPutBack: ['note'] } })
    await expect(fs.readFile(path(notes[0]!), 'utf8')).resolves.toContain('Half written')
    for (const name of notes) await fs.rm(`${folder}/records/~$${name}.md`)
  }
  return { w, id, notes, folder, path, failPartWay }
}
const NEXT = () => knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE })

test('T-U-104 an upgrade in the same session settles a change a failed action left in the records first', async () => {
  const { w, id, notes, failPartWay } = await ownRecordsFixture()
  await failPartWay()
  w.extensions.put(NEXT())
  await w.items.upgradeExtension('notes-fixture')
  for (const [n, note] of notes.entries()) {
    const shown = done(await w.items.run(AGENT, 'read', { item: id, record: note }))
    expect([n, shown.body]).toStrictEqual([n, expect.stringMatching(/^(First|Second)$/)])
    expect(shown.fields.due).toBe('2026-12-01')
  }
})

test('T-U-104 a record edited since is left as it is by the upgrade\'s settling, and the band about it stays with the item', async () => {
  const { w, id, notes, path, failPartWay } = await ownRecordsFixture()
  await failPartWay()
  await fs.writeFile(path(notes[0]!), (await fs.readFile(path(notes[0]!), 'utf8')).replace('Half written', 'Edited since'))
  w.extensions.put(NEXT())
  await w.items.upgradeExtension('notes-fixture')
  expect(done(await w.items.run(AGENT, 'read', { item: id, record: notes[0] }))).toMatchObject({ body: 'Edited since', fields: { due: '2026-12-01' } })
  expect((await w.items.view(id))?.interruptedChanges).toMatchObject([{ files: [`${notes[0]}.md`] }])
})

test.each([false, true])('T-U-104 putting a backup back settles what a failed action left first (edited since: %s)', async edited => {
  const { w, id, notes, path, failPartWay } = await ownRecordsFixture()
  w.extensions.put(NEXT())
  await w.items.upgradeExtension('notes-fixture')
  await failPartWay()
  if (edited) await fs.writeFile(path(notes[0]!), (await fs.readFile(path(notes[0]!), 'utf8')).replace('Half written', 'Edited since'))
  const [backup] = done(await w.items.run(AGENT, 'backups', { item: id })).backups
  done(await w.items.run(USER, 'revert', { item: id, backup: backup.id }))
  expect(done(await w.items.run(AGENT, 'read', { item: id, record: notes[0] })).body).toMatch(/^(First|Second)$/)
  const bands = (await w.items.view(id))?.interruptedChanges
  if (edited) expect(bands).toMatchObject([{ files: [`${notes[0]}.md`] }])
  else expect(bands).toBeUndefined()
  expect((await import('../sources/snapshots')).interruptedSourceChanges(w.dir)).toStrictEqual([])
})

test('T-U-104 an upgrade never runs over a change that can\'t be settled: the item is left as it is, this session and at the next start', async () => {
  const { w, id, notes, path, failPartWay } = await ownRecordsFixture()
  await failPartWay()
  const changes = w.path('.cooperate', 'sources', 'changes')
  const [name] = await fs.readdir(changes)
  const journal = await fs.readFile(`${changes}/${name}`, 'utf8')
  // Damaged, so it can't be read: it still says the change is pending.
  await fs.writeFile(`${changes}/${name}`, JSON.stringify({ ...JSON.parse(journal), files: [{ entry: `records_${id}` }] }))
  w.extensions.put(NEXT())
  await w.items.upgradeExtension('notes-fixture')
  const half = await fs.readFile(path(notes[0]!), 'utf8')
  expect(half).toContain('Half written')
  expect(half).not.toContain('due')
  await w.reopen()
  await expect(fs.readFile(path(notes[0]!), 'utf8')).resolves.toBe(half)
  // Readable again, it is settled at the next start, and the upgrade runs.
  await fs.writeFile(`${changes}/${name}`, journal)
  await w.reopen()
  expect(done(await w.items.run(AGENT, 'read', { item: id, record: notes[0] })).body).toMatch(/^(First|Second)$/)
  await w.items.upgradeExtension('notes-fixture')
  expect(done(await w.items.run(AGENT, 'read', { item: id, record: notes[0] })).fields.due).toBe('2026-12-01')
})

test('T-U-104 the next action on the item settles what an earlier one couldn\'t put back', async () => {
  const { w, id, notes, path, failPartWay } = await ownRecordsFixture()
  await failPartWay()
  const text = await w.items.withItemLock(id, () => fs.readFile(path(notes[0]!), 'utf8'))
  expect(text).not.toContain('Half written')
  await expect(fs.readdir(w.path('.cooperate', 'sources', 'changes'))).resolves.toStrictEqual([])
})

test('T-U-104 a record being added when the app stopped, under its own name and its copy\'s, is gone at the next start', async () => {
  const { SourceChange } = await import('../sources/snapshots')
  const { fingerprintOf } = await import('../sources/fileSafety')
  const w = await openWorkspace([knownExtension(NOTES_MANIFEST)])
  const id = await newBoard(w)
  const note = await addNote(w, id, 'Kept')
  const { folder } = await w.items.sourceContext(id)
  const change = new SourceChange({ workspaceRoot: w.dir, itemId: id, itemFolder: folder, by: { kind: 'user' },
    bindings: { note: { entryId: `records_${id}`, path: `${folder}/records`, folder: true, tested: true } } })
  const added = `${folder}/records/note_abcdef.md`, text = '---\nkind: note\nid: note_abcdef\n---\n'
  const copy = `${folder}/records/.note_abcdef.md.0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4.tmp`
  await fs.writeFile(copy, text)
  change.beforeChild('note')(added, null, fingerprintOf(Buffer.from(text)))
  await fs.link(copy, added)
  // And the copy of a change that never got as far as its journal.
  await fs.writeFile(`${folder}/records/.${note}.md.0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c5.tmp`, 'half')
  await w.reopen()
  await expect(fs.readdir(`${folder}/records`)).resolves.toStrictEqual([`${note}.md`])
  expect((await w.items.view(id))?.interruptedChanges).toBeUndefined()
})

test('T-U-007 connecting several files tests them once, after the last; a file connected and tested already is not tested again', async () => {
  const { workspace: w, approved, id, file, content } = await fixture()
  const ext = w.extensions.get('notes-fixture')!
  const other = w.path('other.csv')
  await fs.writeFile(other, content)
  approved.push(file, other)
  ext.declaration.sources = { people: ext.declaration.sources!.people, more: { ...ext.declaration.sources!.people, title: 'More' } }
  ext.installedCodeFolder = async () => w.path('.')
  await fs.writeFile(w.path('people.contract.json'), (await ext.readSourceContract!('people.contract.json'))!)
  await fs.writeFile(w.path('actions.mjs'), 'export default {list() {return {result:[]}}}')
  const runs = vi.spyOn(itemExamples, 'checkItemExamples')
  const tested = async () => Object.values((await w.items.sourceContext(id)).bindings).map(b => b.tested)
  try {
    await w.items.connectSource(id, 'people', file, 'read-write', false, false)
    await w.items.connectSource(id, 'more', other, 'read-write', false, false)
    expect([runs.mock.calls.length, await tested()]).toStrictEqual([0, [false, false]])
    await w.items.testSources(id)
    expect([runs.mock.calls.length, await tested()]).toStrictEqual([1, [true, true]])
    await w.items.connectSource(id, 'people', file, 'read-write')
    await w.items.testSources(id)
    expect([runs.mock.calls.length, await tested()]).toStrictEqual([1, [true, true]])
    // Other access, another file and a new version are tested.
    await w.items.connectSource(id, 'people', file, 'read')
    expect(runs).toHaveBeenCalledTimes(2)
    await w.items.connectSource(id, 'people', other, 'read')
    expect(runs).toHaveBeenCalledTimes(3)
    ext.version++
    await w.items.connectSource(id, 'people', other, 'read')
    expect([runs.mock.calls.length, await tested()]).toStrictEqual([4, [true, true]])
  } finally { runs.mockRestore() }
})
