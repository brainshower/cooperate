// Test Plan: extension-sources §4.11.5
import { expect, vi, test } from 'vitest'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { askAgentToFixSource } from './askAgentToFixSource'
import { deliverToBuildChat } from '../askAgentToFixExtension'

vi.mock(import('../askAgentToFixExtension'), () => ({ deliverToBuildChat: vi.fn(async () => true) }))

test('T-U-136 sends the source, contract and actual row or shape error to the building chat', async () => {
  const target = { name:'Library', workspaceId:'workspace', buildChat:'builder' }
  const source: ItemSourceRow = {id:'books',kind:'file',title:'Books file',meaning:'Library holdings',path:'/Library.json',
    access:'read-write',canWrite:true,state:'connected',formats:['json'],unavailableActions:[],contract:'{"identifier":"isbn"}',
    issue:{code:'contract',message:'Missing books array'}}
  await expect(askAgentToFixSource(target,source)).resolves.toBe(true)
  expect(deliverToBuildChat).toHaveBeenLastCalledWith(target,expect.stringContaining('Missing books array'))
  await askAgentToFixSource(target,source,{id:'3',problem:'ISBN is empty',error:'An ISBN is required'})
  const [,text] = vi.mocked(deliverToBuildChat).mock.lastCall!
  for (const detail of ['Library','Books file','Row 3','ISBN is empty','An ISBN is required',source.contract!,'approval']) expect(text).toContain(detail)
})
