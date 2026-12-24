import {randomUUID} from 'node:crypto'
import { englishT } from '../../shared/i18n'

interface IndexRow {id:string;name:string;version:number;whenToUse:string}
interface Conversation {
  visible: Map<string,IndexRow>
  notes: Array<{id:string;text:string}>
}

const isRow = (row: unknown): row is IndexRow => !!row && typeof row === 'object' && typeof (row as IndexRow).id === 'string'
  && typeof (row as IndexRow).name === 'string' && typeof (row as IndexRow).version === 'number' && typeof (row as IndexRow).whenToUse === 'string'

/** The note for one extension that changed between two index rows, or none. */
function noteFor(before: IndexRow | undefined, next: IndexRow | undefined): string | undefined {
  if (!before && next) return englishT('extensions:changeNotes.installed', { name: next.name })
  if (before && !next) return englishT('extensions:changeNotes.removed', { name: before.name })
  if (before && next && (next.version !== before.version || next.name !== before.name || next.whenToUse !== before.whenToUse))
    return englishT('extensions:changeNotes.updated', { name: next.name })
}

/** The one source of the extensions-changed notes (REQ-042 c2). A chat acknowledges notes only
 *  after its next turn has received them. A chat the host has no record of, such as one resumed
 *  after a restart, passes the index it last saw as `known` and gets the changes since then. */
export class ExtensionChangeNotes {
  private readonly chats = new Map<string,Conversation>()

  read(actor:string,rows:IndexRow[],ack:unknown,known?:unknown) {
    let chat = this.chats.get(actor)
    if (!chat) {
      chat = {visible:new Map(rows.map(row=>[row.id,row])), notes:[]}
      this.chats.set(actor,chat)
      if (Array.isArray(known) && known.every(isRow)) {
        const before = new Map(known.map(row=>[row.id,row]))
        const texts = [...rows.map(row=>noteFor(before.get(row.id),row)), ...known.filter(row=>!chat!.visible.has(row.id)).map(row=>noteFor(row,undefined))]
        for (const text of texts) if (text) chat.notes.push({id:randomUUID(),text})
      }
    }
    const last = chat.notes.findIndex(note=>note.id === ack)
    if (last >= 0) chat.notes.splice(0,last+1)
    return {changes:chat.notes.map(note=>note.text),changeCursor:chat.notes.at(-1)?.id}
  }

  publish(id:string,list:(actor:string)=>IndexRow[],notify:(actor:string,message:string)=>void) {
    for (const [actor,chat] of this.chats) {
      const before = chat.visible.get(id)
      const next = list(actor).find(row=>row.id === id)
      if (next) chat.visible.set(id,next)
      else chat.visible.delete(id)
      const note = noteFor(before,next)
      if (note) notify(actor,note)
    }
  }

  deliver(actor:string,text:string) { this.chats.get(actor)?.notes.push({id:randomUUID(),text}) }
  forget(actor:string) { this.chats.delete(actor) }
}

export const extensionChangeNotes = new ExtensionChangeNotes()

/** The kinds of change a chat hears about: the user's edit of a name or when to use it too. */
const NOTED = new Set(['installed', 'replaced', 'removed', 'ready', 'edited'])
/** Publishes each noted change of `registry` to the chats; returns the unsubscribe. */
export function noteExtensionChanges(registry: { subscribe(listener: (change: { id: string; kind: string }) => void): () => void; list(actor: string): IndexRow[] },
  notify: (actor: string, note: string) => void, notes = extensionChangeNotes): () => void {
  return registry.subscribe(change => { if (NOTED.has(change.kind)) notes.publish(change.id, actor => registry.list(actor), notify) })
}
