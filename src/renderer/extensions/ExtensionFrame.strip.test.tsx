// @vitest-environment jsdom
// Extensions REQ-055 (Build Spec C-26): the pending strip of an extension
// panel — when it shows, what it says in the extension's kind names, and
// Release → note → Send — with the whole panel rendered.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn() } }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../interrupts/ParticipationRequests', () => ({ default: () => <div data-item-requests /> }))

import type { ItemPendingChanges } from '../../shared/extensionData'
import ExtensionPanel from '../panels/ExtensionPanel'
import { createHost, EXTENSION_ID, extensionView, guest, installBridge, ITEM_ID, itemView, resetWindow, type Bridge } from './extensionPanelHarness'
import { pendingSummary } from './pendingSummary'

const host = createHost()
let bridge: Bridge
const NONE: ItemPendingChanges = { added: [], changed: [], removed: [], item: false }
const TWO_NOTES_AND_A_GROUP: ItemPendingChanges = { ...NONE, added: [{ kind: 'note', count: 2 }, { kind: 'group', count: 1 }] }
const DASHBOARD = extensionView({ id: 'team-dashboard', name: 'Team Dashboard', itemKinds: [{ kind: 'dashboard', label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true, records: [] }], recordKinds: [] })
const TRACKER = extensionView({
  itemKinds: [{ kind: 'pipeline', label: 'pipeline', plural: 'pipelines', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, records: ['deal', 'stage'] }],
  recordKinds: [{ kind: 'deal', label: 'deal', plural: 'deals' }, { kind: 'stage', label: 'stage', plural: 'stages' }, { kind: 'entry', label: 'entry', plural: 'entries' }],
})

async function open(pending?: ItemPendingChanges, item = itemView()) {
  bridge.item = { ...item, ...(pending ? { pending } : {}) }
  await host.render(<ExtensionPanel panelId="panel-1" workspaceId="ws" extensionId={EXTENSION_ID} extensionPanelId="main" extensionItemId={ITEM_ID} />)
  await host.settle()
}
/** As the main process says what is pending changed. */
async function nowPending(pending?: ItemPendingChanges) {
  bridge.item = { ...itemView(), ...(pending ? { pending } : {}) }
  act(() => { bridge.itemChanged('pending') })
  await host.settle()
}
const strip = () => host.element.querySelector<HTMLElement>('[data-pending-strip]')
const summary = () => strip()?.querySelector('[data-pending-summary] span')?.textContent
const button = () => strip()!.querySelector<HTMLButtonElement>('[data-pending-summary] button')!
const note = () => strip()!.querySelector<HTMLInputElement>('input')
const releases = () => bridge.api.extensionItemAction.mock.calls.map(call => call[0] as { action: string }).filter(request => request.action === 'release')
async function type(text: string) {
  const input = note()!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function press(target: Element, init: KeyboardEventInit) { await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) }); await host.settle() }

beforeEach(() => { bridge = installBridge(); resetWindow() })
afterEach(() => { host.reset() })

describe('when the strip shows (REQ-055.1, .4, .5)', () => {
  it('uses the shared Dismiss button and retries a failed dismissal with the displayed cursor', async () => {
    const cursor = '2026-12-07T14:00:00.000Z'
    await open(TWO_NOTES_AND_A_GROUP, itemView({ pendingCursor: cursor }))
    const dismiss = strip()!.querySelector<HTMLButtonElement>('button[title="Keep edits and clear this reminder"]')!
    expect(dismiss.textContent).toBe('Dismiss')
    bridge.api.extensionItemAction.mockResolvedValueOnce({ ok: false })
    await host.click(dismiss)
    expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe("Couldn't dismiss the reminder. Try again.")
    bridge.item = itemView()
    bridge.api.extensionItemAction.mockResolvedValueOnce({ ok: true })
    await host.click(dismiss)
    expect(bridge.api.extensionItemAction).toHaveBeenLastCalledWith({
      action: 'dismissPendingChanges', workspaceId: 'ws', itemId: ITEM_ID, cursor,
    })
    expect(releases()).toHaveLength(0)
    expect(strip()).toBeNull()
  })

  it('T-U-138 after the user’s changes it says what they were in the extension’s kind names, with Release, under the extension’s content', async () => {
    await open(TWO_NOTES_AND_A_GROUP)
    expect(summary()).toBe('You added two notes and a group.')
    expect(button().textContent).toBe('Release')
    expect(button().style.background).toBe('var(--panel-extension)')
    expect(button().style.color).toBe('var(--text-on-accent)')
    expect(strip()!.querySelectorAll('button')).toHaveLength(1)
    expect(note()).toBeNull()
    // Part of the frame: after the extension's page and outside it, inside the panel's own section.
    const page = guest(host.element)!
    const content = host.element.querySelector('[data-extension-content]')!
    expect(content.contains(strip())).toBe(false)
    expect(page.compareDocumentPosition(strip()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(strip()!.closest('section')).toBe(host.element.querySelector('[data-extension-frame]'))
  })

  it('T-U-138 a change made through another extension names that extension', async () => {
    resetWindow({ installed: [TRACKER, DASHBOARD] })
    await open({ ...NONE, changed: [{ kind: 'deal', count: 1 }], moved: { record: 'Northwind renewal', to: 'Closed won' }, through: 'team-dashboard' }, itemView({ kind: 'pipeline' }))
    expect(summary()).toBe('You moved Northwind renewal to Closed won, through Team Dashboard.')
    expect(button().textContent).toBe('Release')
  })

  it('T-U-138 it appears when the user changes the item, follows what they change, and goes once the agent has looked', async () => {
    await open()
    expect(strip()).toBeNull()
    await nowPending({ ...NONE, added: [{ kind: 'note', count: 1 }] })
    expect(summary()).toBe('You added a note.')
    await nowPending(TWO_NOTES_AND_A_GROUP)
    expect(summary()).toBe('You added two notes and a group.')
    await nowPending()
    expect(strip()).toBeNull()
  })

  it('T-U-138 the frame draws no strip when it is given no pending changes, whatever the item\'s kind', async () => {
    // Whether an item has pending changes is the main process's to say: none with no controlling agent, none
    // for a single kind with no records (the T-U-138 cases of src/main/extensionData/release.test.ts). The frame only draws what it is given.
    await open(undefined)
    expect(strip()).toBeNull()
    host.reset()
    resetWindow({ installed: [extensionView({ itemKinds: [{ kind: 'dashboard', label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true, records: [] }], recordKinds: [] })] })
    await open(undefined, itemView({ kind: 'dashboard' }))
    expect(guest(host.element)).not.toBeNull()
    expect(strip()).toBeNull()
  })

  it('T-U-138 none where the frame shows no content: a removed extension, an item that is gone', async () => {
    resetWindow({ installed: [extensionView({ removed: true })] })
    await open(TWO_NOTES_AND_A_GROUP)
    expect(guest(host.element)).toBeNull()
    expect(strip()).toBeNull()
    host.reset()
    resetWindow()
    await open(TWO_NOTES_AND_A_GROUP, itemView({ missing: true }))
    expect(strip()).toBeNull()
  })
})

describe('the summary’s wording', () => {
  const names = { view: TRACKER, itemKind: 'pipeline', extensionName: (id: string) => (id === 'team-dashboard' ? 'Team Dashboard' : undefined) }
  it.each<[string, Partial<ItemPendingChanges>]>([
    ['You added a deal.', { added: [{ kind: 'deal', count: 1 }] }],
    ['You added an entry.', { added: [{ kind: 'entry', count: 1 }] }],
    ['You added ten deals, two stages and an entry.', { added: [{ kind: 'deal', count: 10 }, { kind: 'stage', count: 2 }, { kind: 'entry', count: 1 }] }],
    ['You added 11 deals.', { added: [{ kind: 'deal', count: 11 }] }],
    ['You added two deals and changed a deal.', { added: [{ kind: 'deal', count: 2 }], changed: [{ kind: 'deal', count: 1 }] }],
    ['You added a deal, changed three stages and removed two entries.', { added: [{ kind: 'deal', count: 1 }], changed: [{ kind: 'stage', count: 3 }], removed: [{ kind: 'entry', count: 2 }] }],
    ['You changed the pipeline.', { item: true }],
    ['You removed a stage and changed the pipeline.', { removed: [{ kind: 'stage', count: 1 }], item: true }],
    ['You changed two deals, through Team Dashboard.', { changed: [{ kind: 'deal', count: 2 }], through: 'team-dashboard' }],
    // An extension the installed list no longer names, and a kind the extension no longer declares, keep their ids.
    ['You changed a deal, through old-dashboard.', { changed: [{ kind: 'deal', count: 1 }], through: 'old-dashboard' }],
    ['You removed a task and two tasks.', { removed: [{ kind: 'task', count: 1 }, { kind: 'task', count: 2 }] }],
  ])('T-U-138 %s', (sentence, pending) => {
    expect(pendingSummary({ ...NONE, ...pending }, names)).toBe(sentence)
  })
})

describe('Release → note → Send (REQ-055.2)', () => {
  it('T-U-138 Release opens the note field and turns into Send; Send hands the item and the note to the main process', async () => {
    await open(TWO_NOTES_AND_A_GROUP)
    await host.click(button())
    expect(button().textContent).toBe('Send')
    expect(note()!.getAttribute('placeholder')).toBe('Anything to add? (optional)')
    expect(strip()!.querySelector('kbd')!.textContent).toBe('⌘⇧⏎')
    expect(document.activeElement).toBe(note())
    expect(releases()).toHaveLength(0)
    await type('  The two new ones came out of today’s call.  ')
    await host.click(button())
    await host.settle()
    expect(releases()).toStrictEqual([{ action: 'release', workspaceId: 'ws', itemId: ITEM_ID, note: 'The two new ones came out of today’s call.' }])
    // Sent: the main process says nothing is pending, and the strip goes.
    await nowPending()
    expect(strip()).toBeNull()
    // The next changes start over: Release, and no note left from before.
    await nowPending({ ...NONE, added: [{ kind: 'note', count: 1 }] })
    expect(button().textContent).toBe('Release')
    expect(note()).toBeNull()
  })

  it('T-U-138 ⌘⇧⏎ in the panel releases, then sends; with no note none is sent; Escape closes the note', async () => {
    await open(TWO_NOTES_AND_A_GROUP)
    const frame = host.element.querySelector('[data-extension-frame]')!
    await press(frame, { key: 'Enter', metaKey: true, shiftKey: true })
    expect(button().textContent).toBe('Send')
    await press(note()!, { key: 'Escape' })
    expect(note()).toBeNull()
    expect(button().textContent).toBe('Release')
    await press(frame, { key: 'Enter', ctrlKey: true, shiftKey: true })
    await press(frame, { key: 'Enter', ctrlKey: true, shiftKey: true })
    expect(releases()).toStrictEqual([{ action: 'release', workspaceId: 'ws', itemId: ITEM_ID }])
  })

  it('T-U-138 while a Send is on its way a second one is not sent', async () => {
    await open(TWO_NOTES_AND_A_GROUP)
    let arrive: (result: unknown) => void = () => {}
    bridge.api.extensionItemAction.mockReturnValue(new Promise(resolve => { arrive = resolve }))
    await host.click(button())
    await host.click(button())
    expect(button().disabled).toBe(true)
    await host.click(button())
    await press(note()!, { key: 'Enter' })
    expect(releases()).toHaveLength(1)
    await act(async () => { arrive({ ok: true }) })
    expect(button().disabled).toBe(false)
  })

  it.each([
    ['no-chat', "Couldn't send your changes. The agent's chat couldn't be reached. Try again."],
    ['delivery-failed', "Couldn't send your changes. The agent's chat couldn't be reached. Try again."],
    ['no-agent', "Couldn't send your changes. No agent is working on this any more."],
  ])('T-U-138 a Send that fails (%s) says why, keeps the note, and can be sent again', async (code, message) => {
    await open(TWO_NOTES_AND_A_GROUP)
    bridge.actionResult = { ok: false, code, message: 'not for the user' }
    await host.click(button())
    await type('From the call')
    await host.click(button())
    await host.settle()
    expect(strip()!.querySelector('[role="alert"]')!.textContent).toBe(message)
    expect(note()!.value).toBe('From the call')
    expect(button().textContent).toBe('Send')
    bridge.actionResult = { ok: true }
    await host.click(button())
    await host.settle()
    expect(strip()!.querySelector('[role="alert"]')).toBeNull()
    expect(releases()).toHaveLength(2)
  })

  it('T-U-138 a Send that is thrown back says so; one with nothing left to send says nothing', async () => {
    await open(TWO_NOTES_AND_A_GROUP)
    bridge.api.extensionItemAction.mockRejectedValueOnce(new Error('ipc closed'))
    await host.click(button())
    await host.click(button())
    await host.settle()
    expect(strip()!.querySelector('[role="alert"]')!.textContent).toBe("Couldn't send your changes. The agent's chat couldn't be reached. Try again.")
    bridge.actionResult = { ok: false, code: 'no-changes', message: 'There are no changes to send' }
    await host.click(button())
    await host.settle()
    expect(strip()!.querySelector('[role="alert"]')).toBeNull()
  })
})
