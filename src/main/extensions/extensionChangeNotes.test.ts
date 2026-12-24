// Test Plan: extension-sources §4.9.2
import { expect, test } from 'vitest'
import { englishT } from '../../shared/i18n'
import { ExtensionChangeNotes } from './extensionChangeNotes'

test('T-U-109 preserves ordered changes independently for every chat that can see the extension', () => {
  const notes = new ExtensionChangeNotes()
  const row = {id:'crm',name:'CRM',version:1,whenToUse:'Keep contacts.'}
  for (const actor of ['first','second','hidden']) notes.read(actor, actor === 'hidden' ? [] : [row], undefined)
  const notify = (actor:string,text:string) => notes.deliver(actor,text)
  notes.publish('crm', () => [], notify)
  notes.publish('crm', actor => actor === 'hidden' ? [] : [row], notify)
  const first = notes.read('first',[row],undefined)
  expect(first.changes).toStrictEqual([englishT('extensions:changeNotes.removed', { name: 'CRM' }),englishT('extensions:changeNotes.installed', { name: 'CRM' })])
  expect(notes.read('first',[row],undefined)).toStrictEqual(first)
  expect(notes.read('first',[row],first.changeCursor).changes).toStrictEqual([])
  expect(notes.read('second',[row],first.changeCursor).changes).toStrictEqual(first.changes)
  expect(notes.read('hidden',[],undefined).changes).toStrictEqual([])
  notes.forget('second')
  expect(notes.read('second',[row],undefined).changes).toStrictEqual([])
})

test('T-U-109 a resumed chat the host has no record of gets the changes since the index it last saw, in the host\'s words', () => {
  const notes = new ExtensionChangeNotes()
  const row = (id:string,name:string,version=1) => ({id,name,version,whenToUse:'Keep things.'})
  const known = [row('crm','CRM'),row('notes','Notes'),row('board','Board')]
  const now = [row('crm','CRM',2),row('board','Board'),row('books','Books')]
  const resumed = notes.read('resumed',now,'cursor-from-before',known)
  expect(resumed.changes).toStrictEqual([englishT('extensions:changeNotes.updated',{name:'CRM'}),englishT('extensions:changeNotes.installed',{name:'Books'}),englishT('extensions:changeNotes.removed',{name:'Notes'})])
  expect(notes.read('resumed',now,resumed.changeCursor,known).changes).toStrictEqual([])
  // Once the host knows the chat, what the chat says it saw no longer counts.
  expect(notes.read('resumed',now,undefined,[]).changes).toStrictEqual([])
  // A new chat with nothing saved starts from what is installed now.
  expect(notes.read('new',now,undefined,undefined).changes).toStrictEqual([])
  expect(notes.read('garbled',now,undefined,[{id:1},'x',null]).changes).toStrictEqual([])
})
