// Phase 22, REQ-031 criterion 9 (board 19): after the user's Refresh, a sheet added to a connected
// workbook that looks like the one in use is offered in the change notice's place; a Switch whose
// tests failed says why until Dismiss. Discuss with the agent tells the extension's chat everything
// it needs, and the other buttons work whether or not that chat can be reached.
// Test Plan: extension-sources §4.6.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ItemSourceRow, SourceMessage } from '../../../shared/extensionData'
import { englishT } from '../../../shared/i18n'
import '../extensionPanelHarness'
import { useTransientNoticeStore } from '../../ui/transientNoticeStore'
import { DISMISS, FIX } from '../UpgradeFailedNotice'
import { ChangeNotice } from './ChangeNotice'
import { LookAlikeNotice } from './LookAlikeNotice'

const deliver = vi.hoisted(() => vi.fn())
vi.mock('../askAgentToFixExtension', async importOriginal => ({ ...await importOriginal<typeof import('../askAgentToFixExtension')>(), deliverToBuildChat: deliver }))

const NOV = 'Contacts Nov 2026', DEC = 'Contacts Dec 2026'
const SHEETS = [NOV, 'Contacts (old)', DEC]
const file: ItemSourceRow = { id: 'contacts', kind: 'file', title: 'Contacts sheet', meaning: 'its contacts', path: '/data/clients.xlsx',
  state: 'connected', access: 'read-write', canWrite: true, formats: ['xlsx'], unavailableActions: [] }
const offered: ItemSourceRow = { ...file, lookAlike: { sheet: DEC, current: NOV, sheets: SHEETS } }
// The check's reason, as main sends it: the example that failed and why, keys all the way down.
const REASON: SourceMessage = { key: 'sources:examples.exampleFailed', params: { action: 'count', meaning: 'Counts the contacts',
  reason: { key: 'sources:examples.expectedGot', params: { expected: 'ok', got: 'invalid-value' } } } }
const failed: ItemSourceRow = { ...file, lookAlike: { sheet: DEC, current: NOV, sheets: SHEETS, failure: REASON } }
const item = { id: 'itm_1a2b3c', name: 'Clients' }
const chat = { workspaceId: 'ws', name: 'CRM', buildChat: 'cate-agent:ws:cate-direct:c1', originPanelId: 'panel-1' }
const action = vi.fn()
let root: Root, element: HTMLDivElement
beforeEach(() => {
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { extensionItemAction: action.mockReset().mockResolvedValue({ ok: true }) }
  deliver.mockReset().mockResolvedValue(true)
  useTransientNoticeStore.setState({ notice: null } as never)
})
afterEach(() => { act(() => root.unmount()); element.remove() })
const render = (ui: React.ReactNode) => act(() => root.render(ui))
const notice = (rows: ItemSourceRow[], hidden?: boolean) => render(<LookAlikeNotice rows={rows} workspaceId="ws" item={item} chat={chat} hidden={hidden} />)
const button = (name: string) => [...element.querySelectorAll('button')].find(b => b.textContent === name)
const click = (name: string) => act(async () => { button(name)!.click() })
const buttons = () => [...element.querySelectorAll('button')].map(b => b.textContent)
const target = { workspaceId: 'ws', itemId: item.id, sourceId: 'contacts', sheet: DEC }

test('T-U-160 offers the new sheet in the exact words with Switch to it, Keep using and Discuss with the agent, laid out like the two-button notice', async () => {
  notice([offered])
  const card = element.querySelector<HTMLElement>('[data-look-alike-notice]')!
  expect(card.getAttribute('role')).toBe('status')
  expect(englishT('extensions:lookAlike.offer', { sheet: DEC, current: NOV })).toBe('Contacts Dec 2026 looks like the same kind of information as Contacts Nov 2026.')
  expect(card.querySelector('span')?.textContent).toBe('Contacts Dec 2026 looks like the same kind of information as Contacts Nov 2026.')
  expect(buttons()).toStrictEqual(['Switch to it', 'Keep using Contacts Nov 2026', 'Discuss with the agent'])
  // The shipped notice's buttons: the first as its fix button, the others as its dismiss; they wrap.
  expect(button('Switch to it')!.className).toContain(FIX)
  expect(button('Keep using Contacts Nov 2026')!.className).toContain(DISMISS)
  expect(button('Discuss with the agent')!.className).toContain(DISMISS)
  expect(button('Switch to it')!.parentElement!.className).toMatch(/\bflex-wrap\b/)
  // At the bottom of the panel, where the change notice was, and the card the board draws.
  expect(card.className).toMatch(/\babsolute\b.*\bbottom-3\b/)
  expect(card.className).toMatch(/\bflex-col\b/)
  expect(card.className).toContain('w-[345px]')
  expect(card.querySelector('svg')).toBeNull()
  expect(action).not.toHaveBeenCalled()
})

test('T-U-160 Switch to it and Keep using answer for that sheet; the buttons wait while a Switch runs its tests', async () => {
  let finish = (_value: unknown) => {}
  action.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  notice([offered])
  await click('Switch to it')
  expect(action).toHaveBeenCalledExactlyOnceWith({ action: 'switchToLookAlikeSheet', ...target })
  expect(button('Switch to it')!.disabled).toBe(true)
  expect(button('Keep using Contacts Nov 2026')!.disabled).toBe(true)
  await act(async () => { finish({ ok: true }) })
  expect(button('Switch to it')!.disabled).toBe(false)
  await click('Keep using Contacts Nov 2026')
  expect(action).toHaveBeenLastCalledWith({ action: 'keepSheet', ...target })
})

test('T-U-160 a failed Switch shows the warning, "Couldn\'t switch to", the check\'s reason, "keeps using", Discuss with the agent and Dismiss', async () => {
  notice([failed])
  const card = element.querySelector<HTMLElement>('[data-look-alike-failed]')!
  expect(card.getAttribute('role')).toBe('status')
  expect(card.querySelector('svg')?.getAttribute('class')).toContain('text-[var(--status-failed)]')
  const [title, line] = [...card.querySelectorAll('p')].map(p => p.textContent)
  expect(title).toBe('Couldn\'t switch to Contacts Dec 2026.')
  expect(line).toBe('count — Counts the contacts: Expected ok, got invalid-value. Clients keeps using Contacts Nov 2026.')
  expect(card.querySelector('p')!.className).toContain('font-semibold')
  expect(buttons()).toStrictEqual(['Discuss with the agent', 'Dismiss'])
  expect(button('Discuss with the agent')!.className).toContain(FIX)
  expect(button('Dismiss')!.className).toContain(DISMISS)
  // Dismiss keeps the sheet in use: the same answer as Keep using.
  await click('Dismiss')
  expect(action).toHaveBeenCalledExactlyOnceWith({ action: 'keepSheet', ...target })
})

test('T-U-160 the reason is joined to "keeps using" with one full stop, whether or not it ends with one', () => {
  notice([{ ...file, lookAlike: { sheet: DEC, current: NOV, sheets: SHEETS, failure: { key: 'extensions:itemSources.lookAlikeReason', params: { reason: 'Email is empty in row 12.' } } } }])
  expect(element.querySelectorAll('p')[1]!.textContent).toBe('Email is empty in row 12. Clients keeps using Contacts Nov 2026.')
  notice([{ ...file, lookAlike: { sheet: DEC, current: NOV, sheets: SHEETS, failure: { key: 'extensions:itemSources.lookAlikeReason', params: { reason: 'Email is empty in row 12' } } } }])
  expect(element.querySelectorAll('p')[1]!.textContent).toBe('Email is empty in row 12. Clients keeps using Contacts Nov 2026.')
})

test('T-U-160 Discuss with the agent sends the extension\'s chat the item, both sheets, the reason and every look-alike sheet, and leaves the offer open', async () => {
  notice([offered])
  await click('Discuss with the agent')
  expect(deliver).toHaveBeenCalledOnce()
  const [to, text] = deliver.mock.calls[0]!
  expect(to).toStrictEqual(chat)
  expect(text).toBe(englishT('extensions:lookAlike.discussRequest', { item: 'Clients', source: 'Contacts sheet', file: 'clients.xlsx', current: NOV, sheet: DEC,
    failure: '', sheets: 'Contacts Nov 2026, Contacts (old), and Contacts Dec 2026', itemId: item.id, sourceId: 'contacts' }))
  for (const part of ['Clients', 'Contacts sheet', 'clients.xlsx', NOV, DEC, 'Contacts (old)', item.id, 'contacts']) expect(text).toContain(part)
  // Nothing is answered: a switch agreed in the chat goes through Switch's route.
  expect(action).not.toHaveBeenCalled()
  expect(element.querySelector('[data-look-alike-notice]')).not.toBeNull()
  // From the failure notice, the reason goes too.
  notice([failed])
  await click('Discuss with the agent')
  expect(deliver.mock.calls[1]![1]).toContain('Switching to Contacts Dec 2026 didn\'t work: count — Counts the contacts: Expected ok, got invalid-value.')
})

test('T-U-160 with the chat unreachable, the notice says so, and Switch, Keep using and Dismiss still work', async () => {
  deliver.mockResolvedValue(false)
  notice([offered])
  await click('Discuss with the agent')
  expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', what: englishT('extensions:menu.failed.fixFailed') })
  await click('Switch to it')
  await click('Keep using Contacts Nov 2026')
  notice([failed])
  await click('Discuss with the agent')
  await click('Dismiss')
  expect(action.mock.calls.map(([request]) => request.action)).toStrictEqual(['switchToLookAlikeSheet', 'keepSheet', 'keepSheet'])
})

test('T-U-160 a Switch refused without a check (a read-only item) says why in the notice; a failed check comes back on the row instead', async () => {
  action.mockResolvedValueOnce({ ok: false, code: 'read-only', message: 'Clients is read-only.' })
  notice([offered])
  await click('Switch to it')
  expect(element.querySelector('[data-look-alike-notice] span')?.textContent).toBe('Clients is read-only.')
  action.mockResolvedValueOnce({ ok: false, code: 'connector-untested', message: 'Couldn\'t switch', reason: REASON })
  await click('Switch to it')
  expect(element.querySelector('[data-look-alike-notice] span')?.textContent).toBe(englishT('extensions:lookAlike.offer', { sheet: DEC, current: NOV }))
})

test('T-U-160 the change notice comes first with no agent button; the offer waits for it, and shows only for a connected source', () => {
  render(<>
    <ChangeNotice rows={[{ ...offered, outsideChange: true }]} workspaceId="ws" itemId={item.id} />
    <LookAlikeNotice rows={[{ ...offered, outsideChange: true }]} workspaceId="ws" item={item} chat={chat} hidden />
  </>)
  expect(element.querySelector('[data-source-change-notice]')).not.toBeNull()
  expect(element.querySelector('[data-look-alike-notice]')).toBeNull()
  expect(buttons()).toStrictEqual(['Refresh'])
  notice([{ ...offered, state: 'missing' }])
  expect(element.innerHTML).toBe('')
  notice([file])
  expect(element.innerHTML).toBe('')
})
