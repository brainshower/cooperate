import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import type { ExtensionAddResult } from '../../shared/extensionData'
import { createAgentExtensions } from './agentExtensions'
import { writeExtensionFolder } from './__fixtures__/extensionFolder'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
const dir = () => path.join(root, 'userData', 'extensions')
const builder = { workspaceId: 'ws-project', local: true, actorId: 'agent:builder', chat: true }

beforeEach(() => { root = makeTestTemp('agent-ext-int-') })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('installed extensions on disk', () => {
  it('refuses an own-record action whose installed example adds a different value, including a change before approval',async()=>{
    const manifest={...NOTES_MANIFEST,actions:{'add-group':{title:'Add a group',description:'Saves a group to this board.',access:'write',uses:['group'],returns:{type:'nothing',meaning:'The group is saved.'},examples:[{meaning:'Add a group',input:{},expect:'ok',then:[{added:{name:'Good'},in:'group'}]}]}}}
    const code=(name:string)=>`export default {'add-group':()=>({plan:{group:[{op:'add',id:'new-group',fields:{name:${JSON.stringify(name)}}}]}})}`
    const source=writeExtensionFolder(path.join(root,'.cooperate/apps/notes-fixture'),manifest,{'actions.mjs':code('Wrong')})
    const extensions=createAgentExtensions({dir:dir(),home:root})
    await expect(extensions.add(source,builder)).resolves.toMatchObject({ok:false,code:'invalid-extension',message:expect.stringContaining('add-group')})
    expect(extensions.installed('notes-fixture')).toBeUndefined()
    fs.writeFileSync(path.join(source,'actions.mjs'),code('Good'))
    const pending=await extensions.add(source,builder) as ExtensionAddResult
    expect(pending.status).toBe('pending')
    fs.writeFileSync(path.join(source,'actions.mjs'),code('Changed after review'))
    await extensions.answerApproval(pending.requestId!,'install')
    expect(extensions.installed('notes-fixture')).toBeUndefined()
  })

  it('T-I-001 an extension built from a chat in one project still lists and resolves after that project is deleted', async () => {
    const project = path.join(root, 'project'); fs.mkdirSync(project)
    const source = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    const extensions = createAgentExtensions({ dir: dir(), home: root })
    const result = await extensions.add(source, builder) as ExtensionAddResult
    await extensions.answerApproval(result.requestId!, 'install')
    extensions.noteOpened('notes-fixture', 'agent:builder')
    extensions.flush()
    fs.rmSync(project, { recursive: true })

    const later = createAgentExtensions({ dir: dir(), home: root })
    expect(later.list(null)).toStrictEqual([expect.objectContaining({ id: 'notes-fixture', source: '~/.cooperate/apps/notes-fixture', version: 1 })])
    expect(later.find('Notes Fixture', 'agent:someone-else')).toMatchObject({ id: 'notes-fixture', source })
    expect(later.manifestOf(later.installed('notes-fixture')!)).toMatchObject({ id: 'notes-fixture', panels: [{ id: 'board' }] })
  })

  it('T-I-001 after the project is deleted, another workspace is served the installed code', async () => {
    const project = path.join(root, 'project'); fs.mkdirSync(project)
    const source = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    const extensions = createAgentExtensions({ dir: dir(), home: root })
    const result = await extensions.add(source, builder) as ExtensionAddResult
    await extensions.answerApproval(result.requestId!, 'install')
    extensions.noteOpened('notes-fixture', 'agent:builder')
    extensions.flush()
    fs.rmSync(project, { recursive: true })

    // A later run of the app, an agent of another workspace: the extension is there to open, and its page is served.
    const later = createAgentExtensions({ dir: dir(), home: root })
    const elsewhere = 'agent:in-another-workspace'
    expect(later.visibleTo('notes-fixture', elsewhere)).toBe(true)
    const entry = later.find('notes-fixture', elsewhere)!
    await expect(later.filesMissing(entry)).resolves.toBe(false)
    const served = await later.ensureCode(entry)
    expect(served).toBe(path.join(dir(), 'code', 'notes-fixture', '1'))
    expect(fs.readFileSync(path.join(served, 'index.html'), 'utf8')).toBe(fs.readFileSync(path.join(source, 'index.html'), 'utf8'))
  })

  it('T-I-001 with the source folder deleted the extension still runs from its installed copy, and adding the folder again says it is gone', async () => {
    const source = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    const extensions = createAgentExtensions({ dir: dir(), home: root })
    const result = await extensions.add(source, builder) as ExtensionAddResult
    await extensions.answerApproval(result.requestId!, 'install')
    fs.rmSync(source, { recursive: true })
    const entry = extensions.installed('notes-fixture')!
    expect(entry).toMatchObject({ version: 1 })
    await expect(extensions.filesMissing(entry)).resolves.toBe(false)
    expect(fs.existsSync(path.join(await extensions.ensureCode(entry), 'index.html'))).toBe(true)
    await expect(extensions.checkFolder(source)).resolves.toMatchObject({ ok: false, code: 'bad-args', message: 'There is no folder at ~/.cooperate/apps/notes-fixture' })
  })

  it('T-I-001 the files are missing when the installed copy is gone and the source folder is gone too', async () => {
    const source = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    const extensions = createAgentExtensions({ dir: dir(), home: root })
    const result = await extensions.add(source, builder) as ExtensionAddResult
    await extensions.answerApproval(result.requestId!, 'install')
    const entry = extensions.installed('notes-fixture')!
    const copy = await extensions.ensureCode(entry)

    // The copy alone gone: it is made again from a source folder that still holds what was installed.
    fs.rmSync(copy, { recursive: true })
    await expect(extensions.filesMissing(entry)).resolves.toBe(false)
    expect(fs.existsSync(path.join(copy, 'index.html'))).toBe(true)

    // The copy gone and the source changed since: the changed code is never served in its place.
    fs.rmSync(copy, { recursive: true })
    fs.writeFileSync(path.join(source, 'panel.js'), 'window.changed = true\n')
    await expect(extensions.filesMissing(entry)).resolves.toBe(true)
    expect(fs.existsSync(copy)).toBe(false)

    // Both gone.
    fs.rmSync(source, { recursive: true })
    await expect(extensions.filesMissing(entry)).resolves.toBe(true)

    // Only the page the panel opens on gone from the copy.
    writeExtensionFolder(source, NOTES_MANIFEST)
    await expect(extensions.filesMissing(entry)).resolves.toBe(false)
    fs.rmSync(path.join(copy, 'index.html'))
    await expect(extensions.filesMissing(entry)).resolves.toBe(true)
  })

  it('T-I-002 a pending approval survives a restart and still installs when answered', async () => {
    const source = writeExtensionFolder(path.join(root, '.cooperate/apps/notes-fixture'), NOTES_MANIFEST)
    const first = createAgentExtensions({ dir: dir(), home: root })
    const result = await first.add(source, builder) as ExtensionAddResult
    expect(result.status).toBe('pending')
    first.flush()

    const notified: string[] = []
    const restarted = createAgentExtensions({ dir: dir(), home: root, notifyAgent: (actor, message) => { notified.push(`${actor}: ${message}`) } })
    expect(restarted.approval(result.requestId!)).toMatchObject({ state: 'pending', extensionId: 'notes-fixture', chat: 'agent:builder', newVersion: 1 })
    expect(restarted.installed('notes-fixture')).toBeUndefined()
    await expect(restarted.answerApproval(result.requestId!, 'install')).resolves.toStrictEqual({ ok: true, state: 'approved' })
    expect(restarted.installed('notes-fixture')).toMatchObject({ version: 1, state: 'checking', buildChat: 'agent:builder' })
    expect(notified).toStrictEqual([expect.stringMatching(/^agent:builder: The user approved/)])
  })

  it('T-I-002 a corrupt installed file is set aside, not trusted', () => {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(path.join(dir(), 'installed.json'), '{ not json')
    const extensions = createAgentExtensions({ dir: dir(), home: root, logger: { warn: () => {}, error: () => {} } })
    expect(extensions.all()).toStrictEqual([])
    expect(fs.readdirSync(dir()).some(name => name.startsWith('installed.json.') || name.includes('corrupt'))).toBe(true)
  })
})
