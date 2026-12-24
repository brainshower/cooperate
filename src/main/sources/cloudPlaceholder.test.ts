// Test Plan: extension-sources §4.4.6
import fs from 'node:fs/promises'
import { closeSync, openSync, readFileSync, rmSync, truncateSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { englishT, t } from '../../shared/i18n'
import { workspaceAction } from '../actions/workspaceAction'
import { closeWorkspaces, knownExtension, newBoard, openWorkspace } from '../extensionData/testWorkspace'
import { placeholderEvents, placeholderIssue, waitForDownload } from './cloudPlaceholder'
import { cloudService, downloadingMessage, isDataless, setPlaceholderProbe } from './datalessFile'
import { canWrite, readOnce, sourceText } from './fileSafety'

// A fake placeholder: the paths in `placeholders` are dataless until a test lets them arrive.
const placeholders = new Set<string>()
const started: string[] = [], stopped: string[] = []
let restore = () => {}
function fakeProbe(limitMs = 5_000) {
  restore = setPlaceholderProbe({ isDataless: path => placeholders.has(path), limitMs, pollMs: 5,
    startDownload: path => { started.push(path); return { stop: () => { stopped.push(path) } } } })
}
afterEach(async () => {
  restore(); placeholders.clear(); started.length = 0; stopped.length = 0
  await closeWorkspaces()
})

async function crm() {
  const extension = knownExtension(NOTES_MANIFEST)
  extension.declaration.sources = { people: { title: 'Contacts sheet', meaning: 'contacts', kind: 'spreadsheet', formats: ['csv'], access: 'read-write', contract: 'people.contract.json' } }
  extension.declaration.actions = { rename: { title: 'Rename', description: 'Rename a contact', access: 'write', uses: ['people'], returns: { type: 'none' } } } as never
  const contract = JSON.stringify({ format: 'csv', delimiter: ',', identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' } } })
  extension.readSourceContract = async () => contract
  const approved: string[] = []
  const w = await openWorkspace([extension], { approvedSourcePaths: async () => [...approved] })
  extension.installedCodeFolder = async () => w.dir
  await fs.writeFile(w.path('people.contract.json'), contract)
  await fs.writeFile(w.path('actions.mjs'), `export default { rename() { return { plan: { people: [{ op: 'set', id: 'a', fields: { name: 'Ada' } }] } } } }`)
  const id = await newBoard(w)
  const file = w.path('people.csv'), original = 'ID,Name\na,Ann\n'
  await fs.writeFile(file, original)
  approved.push(file)
  await w.items.connectSource(id, 'people', file, 'read-write')
  const write = async () => {
    const { folder, bindings } = await w.items.sourceContext(id)
    return workspaceAction({ schema: extension.declaration, codeFolder: w.dir, name: 'rename', input: {}, readOnly: false,
      workspace: { workspaceRoot: w.dir, itemId: id, itemFolder: folder, by: { kind: 'user' }, bindings } })
  }
  const band = async () => (await w.items.sourceRows(id))[0].issue
  return { w, id, file, original, write, band }
}

test('T-U-152 a write to a placeholder starts the download, shows the band, and carries on by itself when the file arrives', async () => {
  fakeProbe()
  const { file, write, band } = await crm()
  const changes: string[] = []
  const listen = (path: string) => changes.push(path)
  placeholderEvents.on('change', listen)
  placeholders.add(file)
  const writing = write()
  await vi.waitFor(async () => await expect(band()).resolves.toStrictEqual({ code: 'downloading', message: t('sources:placeholder.downloading', { file: 'people.csv' }) }))
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('ID,Name\na,Ann\n')
  placeholders.delete(file)
  await writing
  placeholderEvents.off('change', listen)
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('ID,Name\na,Ada\n')
  expect(started).toStrictEqual([file])
  expect(stopped).toStrictEqual([file])
  expect(changes).toStrictEqual([file, file])
  await expect(band()).resolves.toBeUndefined()
})

test('T-U-152 reading the panel of a placeholder starts one download, shared by every reader, and names the cloud service', async () => {
  fakeProbe()
  const path = join(homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'contacts.xlsx')
  placeholders.add(path)
  const message = t('sources:placeholder.downloadingFrom', { file: 'contacts.xlsx', service: t('sources:placeholder.services.icloud') })
  expect(message).toBe('contacts.xlsx is still downloading from iCloud Drive…')
  expect(placeholderIssue(path)).toStrictEqual({ code: 'downloading', message })
  expect(placeholderIssue(path)).toStrictEqual({ code: 'downloading', message })
  const both = Promise.all([waitForDownload(path), waitForDownload(path)])
  placeholders.delete(path)
  await both
  expect(started).toStrictEqual([path])
  expect(placeholderIssue(path)).toBeUndefined()
})

test('T-U-153 still a placeholder after the time limit: refused unreadable with the plain message, and nothing written', async () => {
  fakeProbe(40)
  const { file, original, write, band } = await crm()
  placeholders.add(file)
  await expect(write()).rejects.toMatchObject({ code: 'unreadable', message: englishT('sources:placeholder.notDownloaded', { file: 'people.csv' }) })
  expect(englishT('sources:placeholder.notDownloaded', { file: 'people.csv' })).toBe("people.csv couldn't be downloaded. Try again, or open it once in its app.")
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(original)
  expect(stopped).toStrictEqual([file])
  // The band keeps the message, without starting another download, until a read or write tries again.
  await expect(band()).resolves.toStrictEqual({ code: 'download-failed', message: t('sources:placeholder.notDownloaded', { file: 'people.csv' }) })
  expect(started).toStrictEqual([file])
  placeholders.delete(file)
  await expect(band()).resolves.toBeUndefined()
  await write()
  await expect(fs.readFile(file, 'utf8')).resolves.toBe('ID,Name\na,Ada\n')
})

test('T-U-154 the service is named from where macOS keeps its files, and left out anywhere else', () => {
  const home = '/Users/sam'
  expect(cloudService('/Users/sam/Library/Mobile Documents/com~apple~CloudDocs/Sales/contacts.xlsx', home)).toBe('icloud')
  expect(cloudService('/Users/sam/Library/CloudStorage/GoogleDrive-sam@example.com/My Drive/contacts.xlsx', home)).toBe('googleDrive')
  expect(cloudService('/Users/sam/Library/CloudStorage/OneDrive-Personal/contacts.xlsx', home)).toBe('oneDrive')
  expect(cloudService('/Users/sam/Library/CloudStorage/Dropbox/contacts.xlsx', home)).toBe('dropbox')
  expect(cloudService('/Users/sam/Library/CloudStorage/Dropbox-Work/contacts.xlsx', home)).toBe('dropbox')
  expect(cloudService('/Users/sam/Documents/contacts.xlsx', home)).toBeUndefined()
  expect(cloudService('/Volumes/Share/contacts.xlsx', home)).toBeUndefined()
  const named = (folder: string) => sourceText(downloadingMessage(join(homedir(), 'Library', 'CloudStorage', folder, 'contacts.xlsx')))
  expect(named('GoogleDrive-sam@example.com')).toBe('contacts.xlsx is still downloading from Google Drive…')
  expect(named('OneDrive-Personal')).toBe('contacts.xlsx is still downloading from OneDrive…')
  expect(named('Dropbox')).toBe('contacts.xlsx is still downloading from Dropbox…')
  expect(sourceText(downloadingMessage('/Volumes/Share/contacts.xlsx'))).toBe('contacts.xlsx is still downloading…')
})

test('T-U-155 a placeholder is never read or written: both refuse unreadable, and the file stays as it was', async () => {
  fakeProbe()
  const { file, original } = await crm()
  placeholders.add(file)
  const downloading = { code: 'unreadable', message: englishT('sources:placeholder.downloading', { file: 'people.csv' }) }
  expect(() => readOnce(file)).toThrow(expect.objectContaining(downloading))
  expect(() => canWrite(file)).toThrow(expect.objectContaining(downloading))
  placeholders.delete(file)
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-155 on Linux the check is a no-op: nothing is a placeholder and nothing waits', async () => {
  const sparse = join(await fs.mkdtemp(join(tmpdir(), 'placeholder-')), 'sparse.csv')
  closeSync(openSync(sparse, 'w'))
  truncateSync(sparse, 1 << 20)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  try {
    expect(isDataless(sparse)).toBe(false)
    await waitForDownload(sparse)
    expect(placeholderIssue(sparse)).toBeUndefined()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    rmSync(join(sparse, '..'), { recursive: true, force: true })
  }
})
