import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { t } from '../../shared/i18n'
import { readOnce } from './fileSafety'
import { findSource } from './findSource'
import type { RegisteredSource } from './registry'
import type { SourceDeclaration } from '../../shared/actionSchema'

const source: SourceDeclaration = { kind: 'spreadsheet', formats: ['csv'], contract: 'people.json', access: 'read', meaning: 'Contacts', title: 'People' }
const contract = { format: 'csv', delimiter: ',', identifier: 'name', fields: { name: { type: 'text', column: 'Name' } } }
let dir: string, original: string, entry: RegisteredSource
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(),'source-match-')))
  original = join(dir,'people.csv')
  writeFileSync(original,'Name\r\nAda\r\n')
  const { path, fp, fileId } = readOnce(original)
  entry = { path, fingerprint: fp, fileId, id:'fixture', owners:[], lastWriter:'outside' }
})
afterEach(()=>rmSync(dir,{recursive:true,force:true}))

test('T-U-015 prefers a renamed original over identical copies and an exact copy over a different compatible file',async ()=>{
  const exact=join(dir,'exact.csv'), move=join(dir,'away.csv')
  copyFileSync(original,exact)
  writeFileSync(join(dir,'other.csv'),'Name\nBen\n')
  renameSync(original,move)
  await expect(findSource(entry,source,contract)).resolves.toStrictEqual({path:move,reason:t('sources:suggestion.renamed')})
  rmSync(move)
  await expect(findSource(entry,source,contract)).resolves.toStrictEqual({path:exact,reason:t('sources:suggestion.sameContents')})
  rmSync(exact)
  await expect(findSource(entry,source,contract)).resolves.toStrictEqual({path:join(dir,'other.csv'),reason:t('sources:suggestion.columnsMatch')})
})

test('T-U-016 declines two equally good copies and declines a folder without compatible columns',async ()=>{
  const first=join(dir,'first.csv'), second=join(dir,'second.csv')
  copyFileSync(original,first); copyFileSync(original,second); rmSync(original)
  await expect(findSource(entry,source,contract)).resolves.toBeUndefined()
  writeFileSync(first,'Else\n1\n');writeFileSync(second,'Wrong\n2\n')
  await expect(findSource(entry,source,contract)).resolves.toBeUndefined()
})

test('T-U-070 an unusable bookmark falls back to the last known folder and the renamed file’s unchanged inode',async()=>{
  const moved=join(dir,'actual.csv'),duplicate=join(dir,'old-contents.csv')
  copyFileSync(original,duplicate)
  renameSync(original,moved)
  writeFileSync(moved,'Name\r\nGrace\r\n')
  await expect(findSource({...entry,bookmark:'corrupt bookmark'},source,contract)).resolves.toStrictEqual({path:moved,reason:t('sources:suggestion.renamed')})
})

test('looks again once a file in the folder changes, even to the same size, and answers the same while nothing does', async () => {
  const other = join(dir, 'other.csv')
  writeFileSync(other, 'Wrong\nBe\n')
  rmSync(original)
  await expect(findSource(entry, source, contract)).resolves.toBeUndefined()
  await expect(findSource(entry, source, contract)).resolves.toBeUndefined()
  // Same length as before: only its content and times differ.
  writeFileSync(other, 'Name\nBen\n')
  await expect(findSource(entry, source, contract)).resolves.toStrictEqual({ path: other, reason: t('sources:suggestion.columnsMatch') })
})
