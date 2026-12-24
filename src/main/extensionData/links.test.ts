import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace, READING } from './testWorkspace'

afterEach(closeWorkspaces)

async function tracker() {
  const workspace = await openWorkspace([knownExtension(TRACKER_MANIFEST)])
  const make = async (name: string, kind: string) => done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name, kind })).item.id as string
  const add = async (item: string, kind: string, set: Record<string, unknown>, body?: string) => done(await workspace.items.run(AGENT, 'add', { item, kind, set, body })).record.id as string
  const pipeline = await make('Enterprise renewals', 'pipeline')
  const contacts = await make('Northwind team', 'contact-list')
  return { workspace, make, add, pipeline, contacts }
}
const recordText = (workspace: TestWorkspace, item: string, record: string) => workspace.read(`.cooperate/extensions/tracker-fixture/${item}/records/${record}.md`)

describe('links between records (REQ-030)', () => {
  it('T-U-083 a same-item link must name an existing record of the declared kind in that item', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const other = await newBoard(workspace, 'Q1 planning')
    const group = await addGroup(workspace, board, 'Pricing')
    const elsewhere = await addGroup(workspace, other, 'Elsewhere')
    const note = await addNote(workspace, board, 'A note')
    const link = (value: unknown) => workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { group: value } })
    expect(refusedWith(await link('group_000000'), 'link-target-missing')).toMatchObject({ field: 'group' })
    expect(refusedWith(await link(note), 'link-target-missing').message).toContain('is a note')
    refusedWith(await link(elsewhere), 'link-target-missing')
    refusedWith(await link(`${other}/${elsewhere}`), 'link-target-missing')
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 1, group: 'group_000000' }, body: 'Text' }), 'link-target-missing')
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.group).toBeUndefined()
    expect(done(await link(group)).record.fields.group).toBe(group)
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { group }, fromText: true })).record.fields.group).toBe(group)
  })

  it('T-U-083 an other-item link is stored as <item>/<record>, and a bare id is accepted when it is the only one', async () => {
    const { workspace, make, add, pipeline, contacts } = await tracker()
    const person = await add(contacts, 'person', { name: 'Dana Whitfield' })
    const company = await add(contacts, 'company', { name: 'Northwind' })
    const stage = await add(pipeline, 'stage', { name: 'Proposal' })
    const bare = await add(pipeline, 'deal', { name: 'Northwind renewal', contact: person, stage })
    await expect(recordText(workspace, pipeline, bare)).resolves.toContain(`contact: ${contacts}/${person}`)
    const qualified = await add(pipeline, 'deal', { name: 'Contoso', contact: `${contacts}/${person}` })
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: qualified })).fields.contact).toBe(`${contacts}/${person}`)

    const link = (value: string) => workspace.items.run(AGENT, 'edit', { item: pipeline, record: bare, set: { contact: value } })
    refusedWith(await link('person_000000'), 'link-target-missing')
    refusedWith(await link(company), 'link-target-missing')               // wrong kind
    refusedWith(await link(`${pipeline}/${person}`), 'link-target-missing') // not a contact list
    refusedWith(await link(`itm_000000/${person}`), 'link-target-missing')
    refusedWith(await link(`somewhere/${person}`), 'link-target-missing')
    refusedWith(await link(stage), 'link-target-missing')                  // outside the declared scope

    // The same record id in two contact lists: the bare id no longer says which.
    const second = await make('Contoso team', 'contact-list')
    await fsp.cp(workspace.path(`.cooperate/extensions/tracker-fixture/${contacts}/records/${person}.md`), workspace.path(`.cooperate/extensions/tracker-fixture/${second}/records/${person}.md`))
    expect(refusedWith(await link(person), 'link-target-missing').candidates).toStrictEqual([`${contacts}/${person}`, `${second}/${person}`])
    expect(done(await link(`${second}/${person}`)).record.fields.contact).toBe(`${second}/${person}`)
  })

  it('T-U-084 read returns each link with its label, from the target\'s name or the first line of its text', async () => {
    const { workspace, add, pipeline, contacts } = await tracker()
    const person = await add(contacts, 'person', { name: 'Dana Whitfield' }, 'Prefers email')
    const stage = await add(pipeline, 'stage', { name: 'Proposal' })
    const deal = await add(pipeline, 'deal', { name: 'Northwind renewal', contact: person, stage })
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: deal })).links).toStrictEqual({
      stage: { id: stage, kind: 'stage', label: 'Proposal', missing: false },
      contact: { id: person, kind: 'person', label: 'Dana Whitfield', missing: false, item: contacts },
    })
    // The notes fixture's notes have no name field: the label is the first line of the text.
    const notes = await openWorkspace([knownExtension({ id: 'chain', name: 'Chain', whenToUse: 'Notes that follow each other.', panels: [{ id: 'main', label: 'Chain' }],
      data: { itemKinds: { thread: { actions: ['new', 'open'], records: ['entry'] } }, recordKinds: { entry: { fields: { after: { type: 'link', to: { kind: 'entry', scope: 'same-item' } } }, body: { type: 'markdown' } } } } })])
    const thread = done(await notes.items.run(AGENT, 'new', { extension: 'chain', name: 'Thread' })).item.id
    const first = done(await notes.items.run(AGENT, 'add', { item: thread, kind: 'entry', body: '\n# Kickoff notes\nMore' })).record.id
    const next = done(await notes.items.run(AGENT, 'add', { item: thread, kind: 'entry', set: { after: first }, body: 'Follow-up' })).record.id
    expect(done(await notes.items.run(AGENT, 'read', { item: thread, record: next })).links.after).toStrictEqual({ id: first, kind: 'entry', label: '# Kickoff notes', missing: false })
  })

  it('T-U-084 a removed target, an archived item or a deleted item shows the link as missing with no label; nothing else changes', async () => {
    const { workspace, add, pipeline, contacts } = await tracker()
    const person = await add(contacts, 'person', { name: 'Dana Whitfield' })
    const stage = await add(pipeline, 'stage', { name: 'Proposal' })
    const deal = await add(pipeline, 'deal', { name: 'Northwind renewal', contact: person, stage })
    const other = await add(pipeline, 'deal', { name: 'Contoso', stage })
    const before = await recordText(workspace, pipeline, deal)
    const links = async () => done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: deal })).links

    expect(done(await workspace.items.run(AGENT, 'remove', { item: pipeline, record: stage }))).toMatchObject({ removed: { id: stage, kind: 'stage' }, linkedFrom: 2 })
    expect((await links()).stage).toStrictEqual({ id: stage, kind: 'stage', missing: true })
    await expect(recordText(workspace, pipeline, deal)).resolves.toBe(before)
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: other })).fields.stage).toBe(stage)

    done(await workspace.items.run(AGENT, 'archive', { item: contacts }))
    expect((await links()).contact).toStrictEqual({ id: person, kind: 'person', missing: true, item: contacts })
    done(await workspace.items.run(AGENT, 'restore', { item: contacts }))
    expect((await links()).contact).toStrictEqual({ id: person, kind: 'person', label: 'Dana Whitfield', missing: false, item: contacts })

    // A link from another item counts too, and removing the person changes no deal.
    expect(done(await workspace.items.run(AGENT, 'remove', { item: contacts, record: person, ...READING }))).toStrictEqual({ removed: { id: person, kind: 'person' }, linkedFrom: 1, labels: { item: 'Northwind team', linkedFrom: '1 deal' } })
    expect((await links()).contact).toStrictEqual({ id: person, kind: 'person', missing: true, item: contacts })
    await expect(workspace.items.deleteItem(contacts)).resolves.toStrictEqual({ ok: true })
    expect((await links()).contact).toStrictEqual({ id: person, kind: 'person', missing: true, item: contacts })
    await expect(recordText(workspace, pipeline, deal)).resolves.toBe(before)
    expect(done(await workspace.items.run(AGENT, 'records', { item: pipeline, kind: 'deal' })).total).toBe(2)
  })

  it('T-U-084 a link into an item of a removed extension still reads, since the data is still there', async () => {
    const { workspace, add, pipeline, contacts } = await tracker()
    const person = await add(contacts, 'person', { name: 'Dana Whitfield' })
    const deal = await add(pipeline, 'deal', { name: 'Northwind renewal', contact: person })
    workspace.extensions.remove('tracker-fixture')
    expect(done(await workspace.items.run(USER, 'read', { item: pipeline, record: deal })).links.contact).toStrictEqual({ id: person, kind: 'person', label: 'Dana Whitfield', missing: false, item: contacts })
  })

  it('T-U-084 remove counts the records that linked to it and leaves them as they were', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const linked = [await addNote(workspace, board, 'One', { group }), await addNote(workspace, board, 'Two', { group })]
    await addNote(workspace, board, 'Not in a group')
    const result = done(await workspace.items.run(AGENT, 'remove', { item: board, record: group }))
    expect(result).toStrictEqual({ removed: { id: group, kind: 'group' }, linkedFrom: 2 })
    for (const note of linked) expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))).toMatchObject({ fields: { group }, links: { group: { id: group, kind: 'group', missing: true } } })
    expect(done(await workspace.items.run(AGENT, 'remove', { item: board, record: linked[0] })).linkedFrom).toBe(0)
    refusedWith(await workspace.items.run(AGENT, 'remove', { item: board, record: group }), 'no-such-record')
  })
})
