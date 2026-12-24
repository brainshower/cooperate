// @vitest-environment jsdom
// Test Plans: external-tools §4.4.4, extension-sources §4.14.1
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ExternalToolActivity } from '../../shared/externalTools/types'
import { useUIStore } from '../../renderer/stores/uiStore'
import { ToolActivityRow } from './ToolActivityRow'
import { ToolCard } from './ChatToolCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const external: ExternalToolActivity = { toolId: 'sample', service: 'Sample', action: 'send_email', group: 'sends', via: 'tool', outcome: 'ok' }
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); useUIStore.getState().closeSettings() })

const render = (patch: Partial<ExternalToolActivity>) => act(() => root.render(<ToolActivityRow msg={{
  type: 'tool', id: 'id', toolCallId: 'id', name: 'unrelated', status: 'success', args: {},
  externalTool: { ...external, ...patch },
}} />))

test('shows MCP diagnostics only when the failed tool row is expanded', () => {
  act(() => root.render(<ToolCard msg={{
    type: 'tool', id: 'id', toolCallId: 'id', name: 'sample_read', status: 'error', args: undefined,
    externalTool: { ...external, outcome: 'failed',
      diagnostic: { stage: 'call', kind: 'http', httpStatus: 404, providerCode: 'NOT_FOUND', reference: 'fixture-reference' } },
  }} />))
  const button = host.querySelector<HTMLButtonElement>('button.activity-chevron')!
  expect(host.querySelector('[data-mcp-failure-details]')).toBeNull()
  act(() => button.click())
  const details = host.querySelector('[data-mcp-failure-details]')
  expect(details?.textContent).toContain('Running the action')
  expect(details?.textContent).toContain('HTTP status 404')
  expect(details?.textContent).toContain('Provider code NOT_FOUND')
  expect(details?.textContent).toContain('fixture-reference')
  act(() => button.click())
  expect(host.querySelector('[data-mcp-failure-details]')).toBeNull()
})

test('T-I-21a.4.08 tool failures give contextual fixes, and Off gets a neutral Change banner', () => {
  render({ outcome: 'failed', fix: { status: 'needs-sign-in' } })
  expect(host.textContent).toContain('Sign in to Sample')
  expect(host.textContent).toContain('Open in External tools')
  render({ outcome: 'failed', fix: { status: 'needs-key' } })
  expect(host.textContent).toContain('Add key')
  render({ outcome: 'failed', fix: { status: 'not-working', reason: { key: 'externalTools:health.missingNode' } } })
  expect(host.textContent).toContain('How to fix')
  render({ outcome: 'refused' })
  expect(host.querySelector('[data-refused]')?.textContent).toContain('Switched off in External tools.')
  expect(host.querySelector('[data-activity-failed]')).toBeNull()
  const change = [...host.querySelectorAll('button')].find(button => button.textContent === 'Change')!
  act(() => change.click())
  expect(useUIStore.getState().settingsTarget).toMatchObject({ section: 'external-tools', anchor: expect.stringContaining('tool:sample') })
})

test('T-I-21a.4.09 approval outcomes show sent, sent with edits and not sent', () => {
  render({ approved: true })
  expect(host.querySelector('[data-activity-meta]')?.textContent).toBe('sent')
  render({ approved: true, edited: ['body'] })
  expect(host.querySelector('[data-activity-meta]')?.textContent).toBe('sent (with your edits)')
  render({ outcome: 'declined' })
  expect(host.querySelector('[data-activity-meta]')?.textContent).toBe('not sent')
})

test('T-U-144 shows the action title, item, short result and link to the named record', async () => {
  const {ActivityNavigationProvider} = await import('./activityNavigation')
  const open = await import('../../renderer/extensions/openExtensionItem')
  const show = vi.spyOn(open,'openExtensionItemAsUser').mockResolvedValue()
  try {
    act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/fixture" sourcePanelId="chat"><ToolActivityRow msg={{
      type:'tool',id:'id',toolCallId:'id',name:'extension_call',status:'success',args:{extension:'crm',action:'add-contact'},
      result:JSON.stringify({ok:true,activity:{title:'Add contact',item:'i_1',itemName:'Clients',summary:'Added Jane Doe.',record:'Jane',icon:'address-book'}})
    }} /></ActivityNavigationProvider>))
    expect(host.textContent).toContain('Add contact in Clients')
    expect(host.textContent).toContain('Added Jane Doe.')
    const jump = Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Jane')
    expect(jump).toBeDefined()
    act(() => jump!.click())
    expect(show).toHaveBeenCalledWith('ws','i_1',{record:'Jane',originPanelId:'chat'})
  } finally {show.mockRestore()}
})

test('T-U-145 displays the refusal code and message; plans and working snapshots never appear', () => {
  const error = {ok:false,code:'source-missing',message:'Reconnect Contacts.',details:{snapshot:'private-source-copy'}}
  act(() => root.render(<ToolActivityRow msg={{type:'tool',id:'id',toolCallId:'id',name:'extension_call',status:'error',args:{action:'list-contacts'},error:JSON.stringify(error)}} />))
  expect(host.textContent).toContain('source-missing: Reconnect Contacts.')
  expect(host.textContent).not.toContain('private-source-copy')
  act(() => root.render(<ToolActivityRow msg={{type:'tool',id:'id',toolCallId:'id',name:'extension_call',status:'success',args:{action:'list-contacts'},
    result:JSON.stringify({plan:{private:'private-plan'},ok:true,activity:{title:'List contacts',itemName:'Clients',summary:'2 results'}})}} />))
  expect(host.textContent).toContain('2 results')
  expect(host.textContent).not.toContain('private-plan')
  expect(host.querySelector('[title="Show on canvas"]')).toBeNull()
})

test('T-U-146 describes a successful extension lookup without a record link', () => {
  act(() => root.render(<ToolActivityRow msg={{
    type:'tool', id:'lookup', toolCallId:'lookup', name:'extension_describe', status:'success',
    args:{extension:'crm'}, result:JSON.stringify({name:'CRM'})
  }} />))
  expect(host.textContent).toContain('Looked up the CRM')
  expect(host.querySelector('a,[data-activity-record]')).toBeNull()
})
