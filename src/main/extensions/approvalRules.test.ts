import { describe, expect, it } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, declarationOf } from '../../shared/__fixtures__/declarations'
import { accessEntries } from '../../shared/extensionDeclaration'
import { approvalFor } from './approvalRules'

const notes = accessEntries(declarationOf(NOTES_MANIFEST))
const with_ = (change: (manifest: any) => void) => { const manifest = JSON.parse(JSON.stringify(DASHBOARD_MANIFEST)); change(manifest); return accessEntries(declarationOf(manifest)) }
const readsOnly = with_(m => { m.changes = [] })
const full = with_(() => {})

describe(approvalFor, () => {
  it('T-U-022 a new extension always asks', () => {
    expect(approvalFor({ installed: null, chat: 'agent:a', access: notes })).toStrictEqual({ ask: true, added: [] })
    expect(approvalFor({ installed: null, chat: null, access: notes })).toStrictEqual({ ask: true, added: [] })
  })

  it('T-U-022 a replace in the chat of the last approval, with the same or less access, does not ask', () => {
    expect(approvalFor({ installed: { approvedInChat: 'agent:a', access: notes }, chat: 'agent:a', access: notes })).toStrictEqual({ ask: false, added: [] })
    expect(approvalFor({ installed: { approvedInChat: 'agent:a', access: notes }, chat: 'agent:a', access: notes.slice(0, 1) })).toStrictEqual({ ask: false, added: [] })
  })

  it('T-U-022 an added scope, read or change asks, and names what is new', () => {
    const scope = approvalFor({ installed: { approvedInChat: 'agent:a', access: notes.slice(0, 2) }, chat: 'agent:a', access: notes })
    expect(scope.ask).toBe(true)
    expect(scope.added.map(entry => entry.id)).toStrictEqual(['scope:ui.notify'])

    const change = approvalFor({ installed: { approvedInChat: 'agent:a', access: readsOnly }, chat: 'agent:a', access: full })
    expect(change).toMatchObject({ ask: true, added: [{ id: 'changes:tracker-fixture:deal' }] })

    const read = approvalFor({ installed: { approvedInChat: 'agent:a', access: with_(m => { m.changes = []; m.reads = [m.reads[0]] }) }, chat: 'agent:a', access: readsOnly })
    expect(read).toMatchObject({ ask: true, added: [{ id: 'reads:notes-fixture:note' }] })
  })

  it('T-U-022 another chat, or a caller with no chat, asks even with the same access', () => {
    expect(approvalFor({ installed: { approvedInChat: 'agent:a', access: notes }, chat: 'agent:b', access: notes })).toStrictEqual({ ask: true, added: [] })
    expect(approvalFor({ installed: { approvedInChat: 'agent:a', access: notes }, chat: null, access: notes })).toStrictEqual({ ask: true, added: [] })
    expect(approvalFor({ installed: { approvedInChat: null, access: notes }, chat: null, access: notes })).toStrictEqual({ ask: true, added: [] })
  })
})
