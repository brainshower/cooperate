import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ItemSourceRow } from '../../../shared/extensionData'
import '../extensionPanelHarness'
import { MissingSourceState } from './SourceStates'
import { ExtensionBand } from '../ExtensionBand'

const file: ItemSourceRow = { id: 'contacts', kind: 'file', title: 'Contacts sheet', meaning: 'its contacts', path: '/data/contacts.xlsx',
  state: 'connected', access: 'read-write', canWrite: true, formats: ['xlsx'], unavailableActions: ['Logging calls'] }
const target = { workspaceId: 'ws', itemId: 'itm_1a2b3c' }
const action = vi.fn(), picker = vi.fn()
let root: Root, element: HTMLDivElement
beforeEach(() => {
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
  ;(window as any).electronAPI = { extensionItemAction: action.mockReset().mockResolvedValue({ ok: true }), chooseSourceFile: picker.mockReset() }
})
afterEach(() => { act(() => root.unmount()); element.remove() })
const render = (ui: React.ReactNode) => act(() => root.render(ui))
const button = (label: string, parent: ParentNode = document) => [...parent.querySelectorAll('button')].find(b => b.textContent === label)!
const click = (label: string, parent?: ParentNode) => act(async () => { button(label, parent).click() })

test('T-U-018 the sole missing file is replaced only on acceptance, with failed replacements and an ambiguous match kept visible', async () => {
  const missing: ItemSourceRow = { ...file, state: 'missing', suggestion: { path: '/data/renamed.xlsx', reason: 'the same file, renamed' } }
  render(<MissingSourceState row={missing} target={target} />)
  expect(element.textContent).toContain("Contacts sheet can't be found")
  expect(element.textContent).toContain('Use renamed.xlsx?')
  expect(action).not.toHaveBeenCalled()
  await click('Use it')
  expect(action).toHaveBeenCalledWith({ ...target, action: 'acceptSourceSuggestion', sourceId: file.id, path: missing.suggestion!.path, access: 'read-write' })
  // A suggestion that's refused (its file is gone, say) is looked for again, so a stale one doesn't stay.
  const lookAgain = vi.fn()
  render(<MissingSourceState row={missing} target={target} onLookAgain={lookAgain} />)
  action.mockResolvedValueOnce({ ok: false, code: 'source-missing', message: "This file can't be found. Locate it again." })
  await click('Use it')
  expect(lookAgain).toHaveBeenCalledOnce()
  render(<MissingSourceState row={{ ...missing, suggestion: undefined }} target={target} />)
  expect(button('Use it')).toBeUndefined()
  picker.mockResolvedValueOnce('/data/wrong.xlsx'); action.mockResolvedValueOnce({ ok: false, code: 'contract', message: 'No Email column.' })
  await click('Choose another file…')
  expect(element.querySelector('[role=alert]')?.textContent).toBe('No Email column.')
  expect(button('Locate…')).toBeDefined()
})

test('T-U-018 a missing-source band names affected actions and locates each missing source in turn', async () => {
  const second = { ...file, id: 'leads', title: 'Leads', path: '/data/leads.xlsx', unavailableActions: ['Adding leads'] }
  render(<ExtensionBand missing={[file, second]} sourceTarget={target} reasons={['archived']} kindLabel="item" extensionName="CRM" />)
  expect(element.querySelector('[data-extension-band]')?.getAttribute('data-extension-band')).toBe('source-missing')
  expect(element.textContent).toContain('Logging calls and Adding leads are unavailable.')
  expect([...element.querySelectorAll('[title]')].map(el => el.getAttribute('title'))).toContain(file.path)
  picker.mockResolvedValueOnce('/new/contacts.xlsx').mockResolvedValueOnce('/new/leads.xlsx')
  await click('Locate…')
  expect(action.mock.calls.map(([a]) => [a.sourceId, a.path])).toStrictEqual([['contacts','/new/contacts.xlsx'],['leads','/new/leads.xlsx']])
})

test('orders a changed layout, open file and file permissions above archived and below missing files', () => {
  const rows: ItemSourceRow[] = [
    {...file, issue:{ code:'read-only-file',message:'The file is read-only.' }},
    {...file, issue:{ code:'open-elsewhere',message:'The file is open elsewhere.' }},
    {...file, issue:{ code:'contract',message:'Column missing: Email.' }},
  ]
  const props = {kindLabel:'item',extensionName:'CRM',sourceTarget:target,reasons:['archived'] as Array<'archived'>}
  render(<ExtensionBand {...props} sources={rows} missing={[file]} />)
  expect(element.querySelector('[data-extension-band]')?.getAttribute('data-extension-band')).toBe('source-missing')
  for (const code of ['contract','open-elsewhere','read-only-file']) {
    render(<ExtensionBand {...props} sources={rows} />)
    expect(element.querySelector('[data-extension-band]')?.getAttribute('data-extension-band')).toBe(code)
    if(code==='contract')expect(element.textContent).toContain('Contacts sheet no longer matches its contract. Column missing: Email.')
    rows.pop()
  }
})

test('T-U-026 shows and changes a connected server grant without opening the source picker', async () => {
  const { McpSourceRow } = await import('./McpSourceRow')
  const server = {serverId:'s', serverName:'Sheets', dataset:'list://deals', dataName:'Deals', access:'read-write' as const}
  const row = {...file, kind:'mcp' as const, server}
  const disconnect = vi.fn()
  action.mockResolvedValueOnce([{id:'s',name:'Sheets', datasets:[{id:server.dataset,name:'Deals'}],settings:[]}]).mockResolvedValue({ok:true})
  await act(async () => root.render(<McpSourceRow target={target} row={row} extensionName="CRM" onDisconnect={disconnect}/>))
  expect(element.textContent).toContain('Deals · on Sheets')
  expect(element.textContent).toContain("A connected MCP server. Changes made there can't be undone")
  expect([...element.querySelectorAll('[role=radio]')].map(r => r.textContent)).toStrictEqual(['Read and change', 'Only read'])
  await click('Only read')
  expect(action).toHaveBeenLastCalledWith({...target,action:'connectMcpSource',sourceId:row.id,selection:{serverId:'s',dataset:server.dataset,access:'read'}})
  await click('Disconnect…')
  expect(disconnect).toHaveBeenCalledWith(row)
  await click('Change…')
  expect(element.textContent).toContain('Sheets')
  expect([...element.querySelectorAll('fieldset')].at(-1)!.textContent).toBe('Access Read and change Only read')
})

test('one band names each server that can’t be reached, below what the user can fix or dismiss and above file problems', async () => {
  const deals: ItemSourceRow = { ...file, id: 'deals', kind: 'mcp', title: 'Deals', path: null, serverProblem: { message: 'Sheets is offline.' },
    server: { serverId: 's', serverName: 'Sheets', dataset: 'd', dataName: 'Deals', access: 'read' } }
  const leads: ItemSourceRow = { ...deals, id: 'leads', title: 'Leads', serverProblem: { message: 'Tables needs you to sign in.', reselect: true } }
  const choose = vi.fn()
  const props = { kindLabel: 'item', extensionName: 'CRM', sourceTarget: target, reasons: ['archived'] as Array<'archived'>, sources: [{ ...file, issue: { code: 'contract' as const, message: 'Column missing: Email.' } }],
    unreachable: [deals, leads], onChooseServer: choose }
  const band = () => [...element.querySelectorAll<HTMLElement>('[data-extension-band]')].map(b => b.dataset.extensionBand)
  render(<ExtensionBand {...props} missing={[file]} />)
  expect(band()).toStrictEqual(['source-missing'])
  render(<ExtensionBand {...props} interrupted={[{ change: 'chg_1', files: ['contacts.xlsx'], putBack: false }]} onDismissInterrupted={async () => true} />)
  expect(band()).toStrictEqual(['interrupted-change'])
  render(<ExtensionBand {...props} />)
  expect(band()).toStrictEqual(['unreachable'])
  expect([...element.querySelectorAll('[data-server-unreachable]')].map(r => r.querySelector('div')!.textContent)).toStrictEqual(["Deals can't be reachedSheets is offline.", "Leads can't be reachedTables needs you to sign in."])
  expect([...element.querySelectorAll('strong')].map(s => [s.textContent, s.className])).toStrictEqual([['Deals', 'font-semibold text-primary'], ['Leads', 'font-semibold text-primary']])
  expect(element.querySelector('[data-extension-band]')!.className).toContain('leading-[18px]')
  await click('Change…')
  expect(choose).toHaveBeenCalledOnce()
  render(<ExtensionBand {...props} unreachable={[]} />)
  expect(band()).toStrictEqual(['contract'])
})

test('names the dataset, server and item in the MCP disconnect confirmation', async () => {
  const { disconnectText } = await import('./disconnectText')
  const row = { ...file, kind:'mcp' as const, title:'Deal register', meaning:'its deals',
    server:{ serverId:'s', serverName:'Sheets', dataset:'list://deals', dataName:'Deals', access:'read' as const } }
  expect(disconnectText('Clients',row)).toStrictEqual({title:'Disconnect Deals?',body:'Nothing on Sheets is changed. Clients will need its deals connected again before it can show them.'})
})

