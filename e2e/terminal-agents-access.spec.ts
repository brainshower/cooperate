// Terminal agents — disabling terminal commands leaves the built-in agent's workspace reads available — Phase 17 (REQ-017)
// Test Plan: settings-reorg §4.2.10
// The built-in agent and terminal each act against a synthetic workspace.
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import {test,expect} from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import {launchBoardFixture} from './fixtures/board'
import {installFauxResponder,startPiPanel} from './fixtures/faux-pi'
import {cate,runInCateTerminal} from './fixtures/workspace-cli-terminal'
import {CLI_PERMISSIONS} from '../src/shared/cliPermissions'

let fixture: Awaited<ReturnType<typeof launchBoardFixture>> | undefined

test.afterEach(async () => {
  await fixture?.close()
  fixture = undefined
})

test('T-E-007 disabling terminal commands refuses terminal calls and allows the built-in agent to read', {
  annotation: [
    { type: 'requirement', description: 'REQ-017: While terminal controls are disabled, the app shall refuse a command from the terminal.' },
    { type: 'requirement', description: 'REQ-017: While terminal controls are disabled, the app shall permit the built-in agent to read a workspace file.' },
  ],
}, async () => {
  const f = fixture = await launchBoardFixture({ env: { CATE_E2E_AUTH_FILE: '' } })
   const file=path.join(f.workspace,'settings-access.txt');await fs.writeFile(file,'phase17-full-access-canary')
   await installFauxResponder(f,`context => {
     const result=context.messages.find(m=>m.role==='toolResult')
     return result ? fauxAssistantMessage(JSON.stringify(result).includes('phase17-full-access-canary') ? 'Built-in agent read verified.' : 'Unexpected tool refusal.') : fauxAssistantMessage([fauxToolCall('workspace_read',{path:${JSON.stringify(file)}},{id:'read-settings-fixture'})])
   }`)
   const keys=CLI_PERMISSIONS.flatMap(surface=>[surface.read,surface.navigate,surface.control].filter(Boolean).map(cell=>cell!.key))
   await f.page.evaluate(async keys=>{await window.electronAPI.settingsSet('cliEnabled',false);for(const key of keys)await window.electronAPI.settingsSet(key,false)},keys)
   const chat=await startPiPanel(f,{x:600,y:100},'Read the fixture')
   await expect(chat.surface).toContainText('Built-in agent read verified.',{timeout:E2E_TIMEOUT_30000_MS})
   const denied=await runInCateTerminal(f.page,f.terminal,cate('panel','list','--json'))
   expect(denied.code).not.toBe(0)
   expect(denied.output).toContain('cli-disabled')
})
