import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { englishT } from '../../shared/i18n'
import { sourceText, type SourceMessage } from './fileSafety'
import { applyMetadata, flushFolder, preserveMetadataAndFlush } from './fileMetadata'

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFileSync: vi.fn(),
}))

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.mocked(execFileSync).mockReset()
})
afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }) })

function helperFails(stderr: string) {
  vi.mocked(execFileSync).mockImplementation(() => {
    throw Object.assign(new Error('Command failed'), { status: 1, stderr })
  })
}

function refusal(run: () => void) {
  try { run() } catch (error) { return error as { code: string; message: string; ref?: SourceMessage; details?: { notKept?: string[] } } }
  throw new Error('expected a refusal')
}
/** The refusal names its resource and reads as that resource in English. */
function expectMessage(error: { message: string; ref?: SourceMessage }, ref: SourceMessage) {
  expect(error.ref).toStrictEqual(ref)
  expect(error.message).toBe(sourceText(ref))
}

test('names the tags when only the extended attributes could not be kept', () => {
  helperFails('keep:xattrs\nset extended attributes: Operation not supported\n')
  const error = refusal(() => preserveMetadataAndFlush('/data/contacts.xlsx', '/data/.contacts.xlsx.copy.tmp'))
  expect(error.code).toBe('write-failed')
  expectMessage(error, { key: 'sources:metadata.changed.notKept', params: { file: 'contacts.xlsx', parts: [englishT('sources:metadata.parts.xattrs')] } })
  expect(error.details?.notKept).toStrictEqual(['xattrs'])
})

test('names every part that could not be kept, in a readable list', () => {
  helperFails('keep:owner\nchange owner: Operation not permitted\nkeep:group\nchange group: Operation not permitted\nkeep:flags\nset flags: Operation not permitted\n')
  const error = refusal(() => preserveMetadataAndFlush('/data/notes.md', '/data/.notes.md.copy.tmp'))
  expectMessage(error, { key: 'sources:metadata.changed.notKept', params: { file: 'notes.md', parts: [englishT('sources:metadata.parts.owner'), englishT('sources:metadata.parts.group'), englishT('sources:metadata.parts.flags')] } })
})

test('names the permissions and the creation date', () => {
  helperFails('keep:permissions\nset permissions: Operation not permitted\nkeep:creation-date\nset creation date: Operation not supported\n')
  const error = refusal(() => preserveMetadataAndFlush('/data/calls.csv', '/data/.calls.csv.copy.tmp'))
  expectMessage(error, { key: 'sources:metadata.changed.notKept', params: { file: 'calls.csv', parts: [englishT('sources:metadata.parts.permissions'), englishT('sources:metadata.parts.creationDate')] } })
})

test('says the file system cannot keep the exact creation date when that is the only problem', () => {
  helperFails('exact-creation-date\n')
  const error = refusal(() => preserveMetadataAndFlush('/data/calls.csv', '/data/.calls.csv.copy.tmp'))
  expectMessage(error, { key: 'sources:metadata.changed.exactCreationDate', params: { file: 'calls.csv' } })
})

test('says the copy could not be saved to the disk when only the flush failed', () => {
  helperFails('flush\nflush: Input/output error\n')
  const error = refusal(() => preserveMetadataAndFlush('/data/calls.csv', '/data/.calls.csv.copy.tmp'))
  expectMessage(error, { key: 'sources:metadata.changed.flush', params: { file: 'calls.csv' } })
})

test('says the file could not be put back, and why, when an undo cannot restore its metadata', () => {
  helperFails('keep:xattrs\nset extended attributes: Operation not supported\n')
  const error = refusal(() => applyMetadata('/data/.notes.md.copy.tmp', { mode: 0o644, xattrs: { 'com.example.label': 'cmVk' } }, '/data/notes.md'))
  expectMessage(error, { key: 'sources:metadata.putBack.notKept', params: { file: 'notes.md', parts: [englishT('sources:metadata.parts.xattrs')] } })
})

test('fully flushes a folder with the native helper on macOS', () => {
  vi.mocked(execFileSync).mockReturnValue('')
  flushFolder('/data/folder')
  expect(execFileSync).toHaveBeenCalledWith(expect.stringMatching(/source-file$/), ['flush', '/data/folder'], expect.anything())
})
