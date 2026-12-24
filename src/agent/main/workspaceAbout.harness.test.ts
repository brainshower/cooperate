import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
import {startPi,type PiHarness} from '../../test/piHarness/harness'
vi.mock('electron',()=>({ipcMain:{handle:vi.fn()}}))
vi.mock('../../main/workspaceManager',()=>({getWorkspaceInfo:()=>undefined}))
vi.mock('../../main/windowRegistry',()=>({broadcastToAll:vi.fn(),windowFromEvent:()=>undefined}))
vi.mock('../../main/grantedPathStore',()=>({recordPersistentGrant:vi.fn()}))
vi.mock('../../main/ipc/pathValidation',()=>({grantFileAccess:vi.fn()}))
vi.mock('../../main/workspaceFileRuntime',()=>({workspaceFileRuntime:vi.fn()}))
import {mirrorWorkspaceAbout,releaseWorkspaceAbout} from '../../main/workspaceAbout'
import { makeTestTemp } from '../../test/testTempFolder'
let temp='',base='',pi:PiHarness|undefined

afterEach(async()=>{await pi?.stop();pi=undefined;releaseWorkspaceAbout(base);if(temp)await fs.rm(temp,{recursive:true,force:true})})
test.each([false,true])('phase17 T-I-077 real Pi receives managed About instructions in project context (worktree=%s)',async worktree=>{
 temp=makeTestTemp('about-harness-');base=path.join(temp,'project');await fs.mkdir(path.join(base,'.cooperate/agent'),{recursive:true})
 const protectedFiles=['AGENTS.md','CLAUDE.md','AGENTS.override.md']
 for(const file of protectedFiles) await fs.writeFile(path.join(base,file),`Project-owned ${file}`)
 const about='PHASE17_MANAGED_ABOUT_CANARY: keep the sapphire project focused.'
 await fs.writeFile(path.join(base,'.cooperate/agent/AGENTS.md'),about)
 const cwd=worktree?path.join(base,'.cooperate/worktrees/check'):base
 if(worktree){await fs.mkdir(cwd,{recursive:true});await mirrorWorkspaceAbout(base,cwd)}
 pi=await startPi([{type:'message',text:'Context received.'}],{rootDir:cwd,noContextFiles:false})
 await pi.client.getState()
 await pi.client.prompt('Acknowledge the context.')
 await pi.waitFor('agent_settled')
 const prompt=await fs.readFile(path.join(cwd,'faux-system-prompt.txt'),'utf8')
 expect(prompt).toContain(about)
 for(const file of protectedFiles) await expect(fs.readFile(path.join(base,file),'utf8')).resolves.toBe(`Project-owned ${file}`)
 expect(pi.consumerErrors).toStrictEqual([])
},20000)
test('phase17 T-I-077 real Pi loads the changed About text after /cooperate-skills-reload', async () => {
  temp = makeTestTemp('about-harness-')
  base = path.join(temp, 'project')
  const file = path.join(base, '.cooperate/agent/AGENTS.md')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, 'PHASE17_ABOUT_FIRST: the amber project.')
  const reload = path.resolve(__dirname, '../extensions/cooperate-skills-reload/index.ts')
  pi = await startPi(
    [{ type: 'message', text: 'First.' }, { type: 'message', text: 'Second.' }],
    { rootDir: base, noContextFiles: false, args: ['-e', reload] },
  )
  const captured = () => fs.readFile(path.join(base, 'faux-system-prompt.txt'), 'utf8')
  await pi.client.prompt('First question.')
  await pi.waitFor('agent_settled')
  await expect(captured()).resolves.toContain('PHASE17_ABOUT_FIRST')
  await fs.writeFile(file, 'PHASE17_ABOUT_SECOND: the jade project.')
  await pi.client.prompt('/cooperate-skills-reload')
  await pi.client.getState()
  const settled = pi.events.filter((event) => event.type === 'agent_settled').length
  await pi.client.prompt('Second question.')
  await vi.waitFor(() => {
    expect(pi!.events.filter((event) => event.type === 'agent_settled').length).toBeGreaterThan(settled)
  }, { timeout: 15000 })
  const prompt = await captured()
  expect(prompt).toContain('PHASE17_ABOUT_SECOND')
  expect(prompt).not.toContain('PHASE17_ABOUT_FIRST')
  expect(pi.consumerErrors).toStrictEqual([])
}, 30000)
