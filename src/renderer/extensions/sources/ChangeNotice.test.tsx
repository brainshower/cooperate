// Phase 22, REQ-031 and REQ-032: the notice an outside edit brings, at the bottom of the panel.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { englishT } from '../../../shared/i18n'
import '../extensionPanelHarness'
import { ChangeNotice } from './ChangeNotice'

const file: ItemSourceRow = { id: 'contacts', kind: 'file', title: 'Contacts sheet', meaning: 'its contacts', path: '/data/contacts.xlsx',
  state: 'connected', access: 'read-write', canWrite: true, formats: ['xlsx'], unavailableActions: [] }
const target = { workspaceId: 'ws', itemId: 'itm_1a2b3c' }
const action = vi.fn()
let root: Root, element: HTMLDivElement
beforeEach(() => {
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { extensionItemAction: action.mockReset().mockResolvedValue({ ok: true }) }
})
afterEach(() => { act(() => root.unmount()); element.remove() })
const render = (ui: React.ReactNode) => act(() => root.render(ui))
const notice = () => element.querySelector<HTMLElement>('[data-source-change-notice]')
const refreshButton = () => [...element.querySelectorAll('button')].find(b => b.textContent === englishT('extensions:sourceChange.refresh'))

test('T-U-082 shows "Contacts sheet has changed." with Refresh at the bottom of the panel, and fetches nothing until Refresh', () => {
  render(<ChangeNotice rows={[{ ...file, outsideChange: true }]} {...target} />)
  expect(englishT('extensions:sourceChange.one', { name: 'Contacts sheet' })).toBe('Contacts sheet has changed.')
  expect(notice()?.getAttribute('role')).toBe('status')
  expect(notice()?.textContent).toBe('Contacts sheet has changed.' + 'Refresh')
  expect(notice()?.className).toMatch(/\babsolute\b/)
  expect(notice()?.className).toMatch(/\bbottom-3\b/)
  expect(refreshButton()).toBeTruthy()
  expect(action).not.toHaveBeenCalled()
})

test('T-U-082 shows nothing when no connected source changed outside, or the changed one is missing', () => {
  render(<ChangeNotice rows={[file, { ...file, id: 'gone', title: 'Call log', state: 'missing', outsideChange: true }]} {...target} />)
  expect(notice()).toBeNull()
})

test('T-U-082 T-U-084 names every changed source in one notice; its Refresh asks for one refresh of the item', async () => {
  const rows: ItemSourceRow[] = [{ ...file, outsideChange: true }, { ...file, id: 'calls', title: 'Call log', outsideChange: true },
    { ...file, id: 'gone', title: 'Missing', state: 'missing', outsideChange: true }]
  render(<ChangeNotice rows={rows} {...target} />)
  expect(element.querySelectorAll('[role=status]')).toHaveLength(1)
  expect(notice()?.textContent).toContain(englishT('extensions:sourceChange.many', { names: 'Contacts sheet and Call log' }))
  expect(element.textContent).not.toContain('Missing')
  expect(action).not.toHaveBeenCalled()
  await act(async () => { refreshButton()!.click() })
  expect(action).toHaveBeenCalledExactlyOnceWith({ ...target, action: 'refreshSources' })
  render(<ChangeNotice rows={rows.map(row => ({ ...row, outsideChange: false }))} {...target} />)
  expect(element.querySelector('[role=status]')).toBeNull()
})

test('T-U-082 a refresh that fails says so in the notice', async () => {
  action.mockResolvedValue({ ok: false })
  render(<ChangeNotice rows={[{ ...file, outsideChange: true }]} {...target} />)
  await act(async () => { refreshButton()!.click() })
  expect(notice()?.textContent).toContain(englishT('extensions:sourceChange.failed'))
})

test('T-U-083 a hand edit to own records brings the notice with the plural record label', () => {
  render(<ChangeNotice rows={[{ ...file, id: 'own', kind: 'own', title: 'Notes', outsideChange: true }]} {...target} />)
  expect(notice()?.textContent).toContain(englishT('extensions:sourceChange.many', { names: 'Notes' }))
})
