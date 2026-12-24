import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { itemView } from '../extensionPanelHarness'
import { DataSourcesDialog } from './DataSourcesDialog'
import { NeedsFilesState } from './SourceStates'
import { fileManagerLabel } from '../../lib/fileManagerLabel'
import { t } from '../../../shared/i18n'

const file: ItemSourceRow = { id: 'contacts', kind: 'file', title: 'Contacts sheet', meaning: 'its contacts', path: '/data/contacts.xlsx',
  state: 'connected', access: 'read-write', canWrite: true, formats: ['xlsx'], unavailableActions: ['Logging calls'] }
const own: ItemSourceRow = { ...file, id: 'own', kind: 'own', title: 'Preferences', meaning: 'Saved views', path: '/items/Clients' }
const target = { workspaceId: 'ws', itemId: 'itm_1a2b3c' }
const action = vi.fn(), reveal = vi.fn(), picker = vi.fn()
let root: Root, element: HTMLDivElement
beforeEach(() => {
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
  ;(window as any).electronAPI = { extensionItemAction: action.mockReset().mockResolvedValue({ ok: true }), chooseSourceFile: picker.mockReset(), shellShowInFolder: reveal.mockReset() }
})
afterEach(() => { act(() => root.unmount()); element.remove() })
const render = (ui: React.ReactNode) => act(() => root.render(ui))
const button = (label: string, parent: ParentNode = document) => [...parent.querySelectorAll('button')].find(b => b.textContent === label)!
const click = (label: string, parent?: ParentNode) => act(async () => { button(label, parent).click() })
const dialog = (rows: ItemSourceRow[], close = vi.fn()) => <DataSourcesDialog item={itemView({ name: 'Clients', sourceRows: rows })} extensionName="CRM" workspaceId="ws" icon="users" onClose={close} />

test('T-U-024 lists a file and own data in order, reveals the location, and changes file access immediately', async () => {
  const close = vi.fn()
  render(dialog([file, own], close))
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('Data sources · Clients')
  const rows = document.querySelectorAll('[data-source-row]')
  expect([...rows].map(row => row.getAttribute('data-source-row'))).toStrictEqual(['contacts', 'own'])
  expect(rows[0].textContent).toContain('/data/contacts.xlsx')
  expect(rows[1].textContent).toContain("Clients · the CRM's own data")
  expect(rows[1].querySelectorAll('button')).toHaveLength(1)
  await click(fileManagerLabel(t), rows[1]); expect(reveal).toHaveBeenCalledExactlyOnceWith('/items/Clients', 'ws')
  await click('Only read', rows[0])
  expect(action).toHaveBeenCalledExactlyOnceWith({ ...target, action: 'connectSource', sourceId: 'contacts', path: file.path, access: 'read' })
  expect(close).not.toHaveBeenCalled()
  await click('Done'); expect(close).toHaveBeenCalledOnce()
})

test('T-U-025 asks before disconnect, cancellation keeps the connection, and a refused change keeps the old path', async () => {
  render(dialog([file]))
  await click('Disconnect…')
  expect(document.querySelector('[data-confirm-dialog]')?.textContent).toContain("contacts.xlsx isn't changed. Clients will need a file for its contacts before it can show them again.")
  expect(document.activeElement).toBe(button('Cancel'))
  await click('Cancel'); expect(action).not.toHaveBeenCalled()
  picker.mockResolvedValueOnce('/data/other.xlsx')
  action.mockResolvedValueOnce({ ok: false, code: 'contract', message: 'Missing Email column.' })
  await click('Change file…')
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Missing Email column.')
  expect(document.querySelector('.source-path')?.textContent).toBe('/data/contacts.xlsx')
  await click('Disconnect…'); await click('Disconnect')
  expect(action).toHaveBeenLastCalledWith({ ...target, action: 'disconnectSource', sourceId: 'contacts' })
})

test('T-U-024 the new item offers file pickers and the chosen access, and ODS access cannot be raised', async () => {
  const waiting = { ...file, path: null, state: 'unconnected' as const }
  render(<NeedsFilesState rows={[waiting]} itemName="Suppliers" extensionName="CRM" target={target} />)
  expect(element.textContent).toContain('Choose the file for Suppliers')
  await click('Only read'); picker.mockResolvedValueOnce('/data/contacts.xlsx'); await click('Choose file…')
  expect(action).toHaveBeenCalledWith({ ...target, action: 'connectSource', sourceId: file.id, path: '/data/contacts.xlsx', access: 'read' })
  render(dialog([{ ...file, path: '/data/read.ods', access: 'read', canWrite: false }]))
  expect(button('Read and change').disabled).toBe(true)
  expect(button('Only read').getAttribute('aria-checked')).toBe('true')
})
