import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { attachmentStandIn } from './attachmentStandIn'
import { localItemFs } from './itemFs'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))
function oldShow(source?: string) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),'old-show-')))
  roots.push(workspace)
  const folder = join(workspace,'show')
  const record = join(folder,'records','deck_123abc.md')
  const attachment = join(folder,'files','deck_123abc','Agenda.pptx')
  mkdirSync(join(folder,'records'),{recursive:true})
  mkdirSync(join(folder,'files','deck_123abc'),{recursive:true})
  writeFileSync(record,['---','kind: deck','pptx: Agenda.pptx',...(source ? ['source: '+source] : []),'---',''].join('\n'))
  writeFileSync(attachment,Buffer.from([80,75,3,4]))
  return {workspace,folder,record,attachment,select:(allowed: string[] = []) => attachmentStandIn(localItemFs(),folder,workspace,new Set(allowed),{record:'deck',file:'pptx',original:'source'},['pptx'])}
}
test('T-U-143 opens an old dropped deck from its unchanged attachment when it has no original path',async () => {
  const show = oldShow()
  const before = [show.record,show.attachment].map(path => readFileSync(path))
  await expect(show.select()).resolves.toStrictEqual({path:show.attachment,attached:true})
  expect([show.record,show.attachment].map(path => readFileSync(path))).toStrictEqual(before)
})
test('uses the existing original only when approved and refuses a linked attachment',async () => {
  const show = oldShow('original.pptx')
  const original = join(show.workspace,'original.pptx')
  writeFileSync(original,'original')
  await expect(show.select()).resolves.toStrictEqual({path:show.attachment,attached:true})
  await expect(show.select([original])).resolves.toStrictEqual({path:original,attached:false})
  rmSync(show.attachment)
  symlinkSync(original,show.attachment)
  await expect(show.select()).resolves.toBeUndefined()
})
