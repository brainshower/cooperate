import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {resolveWorkspaceConfig} from '../../shared/workspaceConfig'
const h=vi.hoisted(()=>({connection:undefined as any,root:'/repo',config:{} as any,change:vi.fn(),failure:undefined as any,select:vi.fn()}))
vi.mock('../stores/appStore',()=>{
 const state=()=>({workspaces:[{id:'ws',name:'Project',rootPath:h.root,connection:h.connection}],selectWorkspace:h.select,renamePanelByUser:vi.fn()})
 return {useAppStore:Object.assign((select:(s:any)=>unknown)=>select(state()),{getState:state})}
})
vi.mock('../stores/workspaceConfigStore',()=>({useWorkspaceConfig:()=>h.config,useWorkspaceConfigStore:(select:(s:any)=>unknown)=>select({change:h.change,failures:{ws:h.failure}})}))
vi.mock('./SkillsSettings',()=>({SkillsSettings:()=>null}))
vi.mock('../lib/fs/fileRouting',()=>({openFileAsPanel:vi.fn()}))
import {WorkspaceSettings} from './WorkspaceSettings'
import {useUIStore} from '../stores/uiStore'
import {openFileAsPanel} from '../lib/fs/fileRouting'
import {FILE_EXCLUSIONS} from '../../shared/types'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
import {setI18n} from 'react-i18next'
import {i18n} from '../../shared/i18n'
import {SWAPPED_PINNED,swappedBrandModule} from '../../test/brandSwap'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
beforeEach(()=>{
 h.connection=undefined;h.root='/repo';h.config=resolveWorkspaceConfig({version:1});h.change.mockReset();h.failure=undefined;h.select.mockReset().mockResolvedValue(undefined)
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
 Object.assign(window,{electronAPI:{fsProbe:vi.fn(async()=>({status:'not-found'})),agentHooksInspect:vi.fn(async()=>[]),skillsSeed:vi.fn(async()=>({ok:true,installedTargets:2}))}})
})
afterEach(()=>{act(()=>root.unmount());host.remove()})
type Section='about'|'appearance'|'skills'|'voice'|'chats'|'files'|'worktrees'|'terminal-agents'
const render=(section:Section,hasRepo=false)=>act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section={section} hasRepo={hasRepo}/>))
const click=(text:string)=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)!.click())
function input(value:string){const field=host.querySelector('input')!;act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}))})}
it('phase17 T-I-085 refuses invalid or duplicate exclusions and adds a valid workspace-only name',async()=>{
 await render('files');input('../private');await click('Add');expect(h.change).not.toHaveBeenCalled();expect(host.querySelector('[aria-invalid="true"]')).toBeTruthy()
 input('build');await click('Add');expect(h.change).toHaveBeenCalledWith('ws',{section:'files',value:{excluded:[...h.config.files.excluded,'build']}})
})
it('phase17 T-I-090 disables absent logs and keeps remote log actions absent',async()=>{
 await render('voice');const open=[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='Open log')!
 expect(open.disabled).toBe(true);expect(host.textContent).toContain('No voice log yet. It appears after your first voice turn.');expect(host.textContent).not.toContain('Git ignores it')
 h.root='cooperate-runtime://srv-test/repo';await render('voice',true)
 expect(host.textContent).toContain("Voice logs aren't kept for workspaces on another machine.".replace("aren't","aren't"))
 expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Open log')).toBe(false)
})
it('phase17 T-I-093 terminal agents texts, Global link, git sentences in a repo only, and Reinstall results',async()=>{
 // Off and Auto-waiting texts, and Pi's row label in them.
 window.electronAPI.agentHooksInspect=vi.fn(async()=>[{agent:{id:'pi'},folderPresent:false}]) as any
 h.config=resolveWorkspaceConfig({version:1,terminalAgents:{status:{codex:'off'}}})
 await render('terminal-agents',true)
 const codex=host.querySelector('[data-anchor="codex"]')!
 expect(codex.querySelector('[aria-checked="true"]')?.textContent).toBe('Off')
 expect(codex.textContent).toContain("CoOperate removes the status file it added for Codex and won't add one.")
 expect(host.textContent).toContain("Not set up yet: Auto is waiting for Agent (in a terminal)'s folder in this repo.")
 expect(host.textContent).toContain('Agent (in a terminal)')
 expect(host.textContent).not.toContain('PI Agent')
 // Set to On, the same missing folder shows no waiting warning.
 h.config=resolveWorkspaceConfig({version:1,terminalAgents:{status:{codex:'off',pi:'on'}}})
 await render('terminal-agents',true)
 expect(host.textContent).not.toContain('Not set up yet: Auto is waiting for Pi')
 h.config=resolveWorkspaceConfig({version:1,terminalAgents:{status:{codex:'off'}}})
 await render('terminal-agents',true)
 await act(async()=>[...codex.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='On')!.click())
 expect(h.change).toHaveBeenCalledWith('ws',{section:'terminalAgents',value:{status:{codex:'on'}}})

 // The Global link and the when-it-applies sentence.
 expect(host.textContent).toContain('Changes apply to terminals opened after you change them.')
 const openSettings=vi.fn(),original=useUIStore.getState().openSettings
 useUIStore.setState({openSettings} as never)
 try{await click('Global Settings → Terminal agents')}
 finally{useUIStore.setState({openSettings:original})}
 expect(openSettings).toHaveBeenCalledWith({screen:'global',section:'terminal-agents',anchor:undefined})

 // Git sentences only in a repo.
 h.config=resolveWorkspaceConfig({version:1})
 await render('terminal-agents',true)
 expect(host.textContent).toContain("Git ignores it, so it's never committed.")
 expect(host.textContent).toContain('unless your .gitignore covers that folder')
 await render('terminal-agents',false)
 expect(host.textContent).not.toContain("Git ignores it, so it's never committed.")
 expect(host.textContent).not.toContain('unless your .gitignore covers that folder')
 expect(host.textContent).toContain("Not set up yet: Auto is waiting for Agent (in a terminal)'s folder in this workspace.")
 expect(host.textContent).toContain('Lets CoOperate show what the agent is doing on its terminal')
 h.config=resolveWorkspaceConfig({version:1,terminalAgents:{teachCateCommand:false}})
 await render('terminal-agents',true)
 expect(host.textContent).toContain('stops adding the skill; copies already in the repo stay.')
 expect(host.textContent).not.toContain('unless your .gitignore covers that folder')

 // Reinstall reports the failure, then "Reinstalled for N agents" on Try again.
 h.config=resolveWorkspaceConfig({version:1})
 const reinstall=vi.fn().mockResolvedValueOnce({ok:false,messageRef:{key:'settings:ai.skills.errors.failed'}}).mockResolvedValueOnce({ok:true,installedTargets:2})
 window.electronAPI.skillsReinstallCateCli=reinstall
 await render('terminal-agents',true);await click('Reinstall skill')
 expect(host.querySelector('[role="alert"]')).toBeTruthy()
 expect(host.textContent).not.toContain(`can't write to this workspace's ${TEST_PROJECT_DIR} folder`)
 await click('Try again')
 expect(host.textContent).toContain('Reinstalled for 2 agents')
 expect(reinstall).toHaveBeenCalledWith('/repo','ws')
})
it('phase17 T-I-098 rejects escaping worktree links',async()=>{
 await render('worktrees',true);input('../outside');await click('Add');expect(h.change).not.toHaveBeenCalled();expect(host.querySelector('[role="alert"]')).toBeTruthy()
})



it('phase17 T-I-085 preserves separate path, wildcard and named duplicate errors', async()=>{
 await render('files')
 expect(host.textContent).toContain('Hidden from the file tree')
 for(const [name,message] of [['a/b','Enter a single folder or file name, not a path.'],['*.log','Names cannot contain wildcard characters like * ? [ ] { } ( ) !.'],['node_modules','"node_modules" is already excluded.']]){
  input(name);await click('Add');expect(host.querySelector('[role="alert"]')?.textContent).toBe(message)
 }
 expect(h.change).not.toHaveBeenCalled()
})
it('phase17 T-I-098 names the duplicate linked path',async()=>{
 h.config.worktrees.links=['node_modules'];await render('worktrees',true)
 expect(host.textContent).toContain('Link into new worktrees')
 input('node_modules');await click('Add')
 expect(host.querySelector('[role="alert"]')?.textContent).toBe('"node_modules" is already in the list.')
 expect(h.change).not.toHaveBeenCalled()
})
it('phase17 T-I-080 Appearance names a missing image and emphasizes only its lead',async()=>{
 h.config.appearance.backgroundImage='/missing.png'
 window.electronAPI.readCanvasBackgroundImage=vi.fn(async()=>null)
 await render('appearance')
 expect(host.textContent).toContain("Can't find /missing.png, so the default grid is shown.")
 expect([...host.querySelectorAll('strong')].map(el=>el.textContent)).toContain("Can't find /missing.png,")
})
it('Always-On Server T-I-23.2.25 (GAP-032) joined: no image picked from this computer, its full path not called missing, "Change this at home-mac."',async()=>{
 h.connection={kind:'server',runtimeId:'srv_home',host:'home-mac',user:'',serverId:'srv_home_id'}
 h.config.appearance.backgroundImage='/Users/server/Library/canvas-backgrounds/abc.png'
 window.electronAPI.readCanvasBackgroundImage=vi.fn(async()=>null)
 await render('appearance')
 expect(host.querySelector('[data-served-change-at]')?.textContent).toBe('Change this at home-mac.')
 expect(host.querySelector<HTMLButtonElement>('[data-choose-image]')?.disabled).toBe(true)
 expect(host.textContent).not.toContain("Can't find")
})
it('Remote Works Like Local T-U-23.4.31 joined to a server that keeps wallpapers: marked "On {server}"; the screen in control changes them there, a watching screen can\'t',async()=>{
 const {useSettingsStore}=await import('../stores/settingsStore')
 const {useControlStore}=await import('../lib/workspace/workspaceControl')
 h.root='cooperate-runtime://srv_studio/srv/website-redesign'
 h.connection={kind:'server',runtimeId:'srv_studio',host:'home-mac.local',user:'sam',serverId:'srv_studio_id'}
 h.config.appearance.backgroundImage='/Users/sam/Library/canvas-backgrounds/abc.png'
 window.electronAPI.readCanvasBackgroundImage=vi.fn(async()=>'data:image/png;base64,AAAA')
 useSettingsStore.setState({_served:{workspaceId:'ws',serverId:'srv_studio_id',serverName:'Studio Mac',values:{},overrides:{},reachable:true,serves:{wallpapers:true,signIns:true}}} as never)
 try{
  await render('appearance')
  const row=host.querySelector('[data-anchor="background-image"]')!
  expect(row.querySelector('[data-side-mark="server"]')?.textContent).toBe('On Studio Mac')
  expect(host.querySelector('[data-served-change-at]')).toBeNull()
  const tiles=[...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
  expect(tiles.some(tile=>tile.disabled)).toBe(false)
  expect(host.querySelector<HTMLButtonElement>('[data-choose-image]')?.disabled).toBe(false)
  await act(async()=>tiles.find(tile=>tile.textContent==='Hillside')!.click())
  expect(h.change).toHaveBeenCalledWith('ws',{section:'appearance',value:{backgroundImage:'builtin:hillside'}})
  // Another screen in control: shown, not changed here.
  act(()=>useControlStore.getState().set(h.root,{inControl:false,holderName:'Laptop'} as never))
  await render('appearance')
  expect([...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].every(tile=>tile.disabled)).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('[data-choose-image]')?.disabled).toBe(true)
 }finally{useSettingsStore.setState({_served:null} as never);useControlStore.setState({views:{}})}
})
it('Always-On Server T-I-23.2.25 joined: every background-image option shows the server\'s choice and none changes here; local ones still change',async()=>{
 h.connection={kind:'server',runtimeId:'srv_home',host:'home-mac',user:'',serverId:'srv_home_id'}
 h.config.appearance.backgroundImage='/Users/server/Library/canvas-backgrounds/abc.png'
 window.electronAPI.readCanvasBackgroundImage=vi.fn(async()=>null)
 await render('appearance')
 const tiles=[...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
 expect(tiles.map(tile=>tile.textContent)).toStrictEqual(['None','Hillside','abc.png'])
 expect(tiles.every(tile=>tile.disabled)).toBe(true)
 expect(tiles.find(tile=>tile.getAttribute('aria-pressed')==='true')?.textContent).toBe('abc.png')
 expect(host.querySelector('[data-served-change-at]')?.textContent).toBe('Change this at home-mac.')
 for(const tile of tiles) await act(async()=>tile.click())
 expect(h.change).not.toHaveBeenCalled()
 h.connection=undefined;h.config=resolveWorkspaceConfig({version:1})
 await render('appearance')
 expect(host.querySelector('[data-served-change-at]')).toBeNull()
 const local=[...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
 expect(local.some(tile=>tile.disabled)).toBe(false)
 await act(async()=>local.find(tile=>tile.textContent==='Hillside')!.click())
 expect(h.change).toHaveBeenCalledWith('ws',{section:'appearance',value:{backgroundImage:'builtin:hillside'}})
})

const button=(text:string)=>
 [...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent===text)
it('phase17 T-I-078 a new workspace has grid lines, no image and 40% strength; only Hillside built in',
async()=>{
 await render('appearance')
 const grid=host.querySelector('[role="radiogroup"][aria-label="Grid style"]')!
 expect(grid.querySelector('[aria-checked="true"]')?.textContent).toBe('Grid lines')
 const tiles=[...host.querySelectorAll('button[aria-pressed]')]
 expect(tiles.map(tile=>tile.textContent)).toStrictEqual(['None','Hillside'])
 expect(tiles.find(tile=>tile.getAttribute('aria-pressed')==='true')?.textContent).toBe('None')
 // No image: the strength row is hidden; it shows the 40% default once Hillside is picked.
 expect(host.textContent).not.toContain('Image strength')
 h.config=resolveWorkspaceConfig({version:1,appearance:{backgroundImage:'builtin:hillside'}})
 await render('appearance')
 expect(host.textContent).toContain('Image strength')
 expect(host.textContent).toContain('40%')
})
it('phase17 T-I-083 Workspace Skills links to Global Settings → AI',async()=>{
 const openSettings=vi.fn(),original=useUIStore.getState().openSettings
 useUIStore.setState({openSettings} as never)
 try{await render('skills');await click('Manage global skills in Global Settings → AI')}
 finally{useUIStore.setState({openSettings:original})}
 expect(openSettings).toHaveBeenCalledWith({screen:'global',section:'ai',anchor:'global-skills'})
})
it('phase17 T-I-085 starts with the built-in list; remove, Restore defaults, empty text, intro',
async()=>{
 await render('files')
 expect([...host.querySelectorAll('code')].map(code=>code.textContent)).toStrictEqual([...FILE_EXCLUSIONS])
 expect(host.textContent).toContain('These names are hidden from the file tree, search and file watching.')
 expect(button('Restore defaults')!.disabled).toBe(true)
 const remove=host.querySelector<HTMLButtonElement>(`[aria-label="Remove ${FILE_EXCLUSIONS[0]}"]`)!
 await act(async()=>remove.click())
 expect(h.change).toHaveBeenLastCalledWith('ws',{section:'files',value:{excluded:FILE_EXCLUSIONS.slice(1)}})
 h.config=resolveWorkspaceConfig({version:1,files:{excluded:[]}})
 await render('files')
 expect(host.textContent).toContain('No exclusions. Every file and folder is shown.')
 expect(button('Restore defaults')!.disabled).toBe(false)
 await click('Restore defaults')
 expect(h.change).toHaveBeenLastCalledWith('ws',{section:'files',value:{excluded:[...FILE_EXCLUSIONS]}})
})
it('phase17 T-I-090 an existing log keeps Open log enabled with the switch off; Open log ' +
  'selects the workspace, closes and opens the log; the git sentence shows only in a repo',
async()=>{
 h.config=resolveWorkspaceConfig({version:1,voice:{keepLog:false}})
 window.electronAPI.fsProbe=vi.fn(async()=>({status:'ok',isFile:true})) as never
 // In a repo: Open log stays enabled, says the dialog closes, and the git sentence shows.
 await render('voice',true)
 expect(button('Open log')!.disabled).toBe(false)
 expect(host.querySelector('[data-anchor="open-log"]')?.textContent)
  .toContain('Workspace Configuration closes when it opens.')
 expect(host.textContent).toContain("Git ignores it, so it isn't committed.")
 // Outside a repo: the same, without the git sentence; Open log then opens the file.
 const target={screen:'workspace' as const,workspaceId:'ws',section:'voice' as const}
 useUIStore.setState({showSettings:true,settingsTarget:target})
 await render('voice')
 expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
 expect(host.textContent).toContain('Workspace Configuration closes when it opens.')
 expect(host.textContent).not.toContain('Git ignores it')
 const open=button('Open log')!
 expect(open.disabled).toBe(false)
 await act(async()=>open.click())
 expect(h.select).toHaveBeenCalledWith('ws')
 expect(useUIStore.getState().showSettings).toBe(false)
 expect(openFileAsPanel).toHaveBeenCalledWith('ws',`/repo/${TEST_PROJECT_DIR}/voice/turns.jsonl`)
 // The workspace is selected before the panel opens.
 const opened=vi.mocked(openFileAsPanel).mock.invocationCallOrder.at(-1)!
 expect(h.select.mock.invocationCallOrder[0]).toBeLessThan(opened)
 // Remote: the switch is disabled (its message is checked in the test above).
 h.root='cooperate-runtime://srv-test/repo';await render('voice')
 expect(host.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true)
})
it('phase17 T-I-098 starts empty and shows each rejected entry its message without saving',async()=>{
 await render('worktrees',true)
 expect(host.textContent).toContain('Nothing linked.')
 expect(host.querySelectorAll('code')).toHaveLength(0)
 const rejected:[string,string][]=[
  ['/abs','Use a path inside this repo, like node_modules.'],
  ['~/x','Use a path inside this repo, like node_modules.'],
  ['C:\\x','Use a path inside this repo, like node_modules.'],
  ['a/../b','Links must stay inside this repo. Remove the “..”.'],
  ['.git','This can\'t be linked into a worktree.'],
  [`${TEST_PROJECT_DIR}/x`,'This can\'t be linked into a worktree.'],
 ]
 for(const [entry,message] of rejected){
  input(entry);await click('Add');expect(host.querySelector('[role="alert"]')?.textContent).toBe(message)
 }
 expect(h.change).not.toHaveBeenCalled()
 input('node_modules/');await click('Add')
 expect(h.change).toHaveBeenCalledWith('ws',{section:'worktrees',value:{links:['node_modules']}})
})
it('phase17 T-I-068 a folder that is not a git repo shows no git sentence in any section', async () => {
  Object.assign(window.electronAPI, {
    fsProbe: vi.fn(async () => ({ status: 'ok', isFile: true })),
    workspaceAboutGet: vi.fn(async () => ({ text: '', also: [] })),
    onWorkspaceAboutChanged: () => () => {},
  })
  const gitSentence = /git ignores|committed|\.gitignore|git tracks/i
  const sections: Section[] = ['about', 'appearance', 'skills', 'files', 'voice', 'terminal-agents']
  for (const section of sections) {
    await render(section, true)
    // The same pattern finds the git sentence in a repo, so its absence below means something.
    if (section === 'about' || section === 'voice' || section === 'terminal-agents')
      expect(host.textContent, `${section} in a repo`).toMatch(gitSentence)
    if (section === 'voice') expect(host.textContent).toContain('Git ignores it')
    await render(section, false)
    expect(host.textContent, section).not.toMatch(gitSentence)
  }
})
it('Terminal agents explains Auto, On and Off as a list of terms under the Show status sub-intro',async()=>{
 await render('terminal-agents',true)
 const section=host.querySelector('[data-anchor="show-status"]')!
 expect([...section.querySelectorAll('dt')].map(el=>el.textContent)).toStrictEqual(['Auto','On','Off'])
 expect(section.querySelector('dd')?.textContent).toBe("Only if the repo already has that agent's folder.")
 expect(section.querySelector('h4 + p')?.textContent).toContain("Git ignores it, so it's never committed.")
})
it('a missing image shows its warning in the control slot, before the tiles',async()=>{
 h.config.appearance.backgroundImage='/missing.png'
 window.electronAPI.readCanvasBackgroundImage=vi.fn(async()=>null)
 await render('appearance')
 const control=host.querySelector('[data-anchor="background-image"] > .settings-row-control')!
 expect(control.firstElementChild?.classList.contains('settings-notice')).toBe(true)
 expect(control.querySelector('.settings-notice button')?.textContent).toBe('Choose image…')
})
it('with no log the Open log row is marked disabled while its button keeps its own disabled state',async()=>{
 await render('voice')
 const row=host.querySelector('[data-anchor="open-log"]')!
 expect(row.parentElement?.classList.contains('workspace-row-disabled')).toBe(true)
 expect(button('Open log')!.disabled).toBe(true)
})
it('Add turns primary only while the field has text, and a rejected name marks the field',async()=>{
 await render('files')
 expect(button('Add')!.className).not.toContain('bg-primary-fill')
 input('node_modules')
 expect(button('Add')!.className).toContain('bg-primary-fill')
 await click('Add')
 expect(host.querySelector('input')!.className).toContain('border-status-failed')
 expect(host.querySelector('input')!.getAttribute('aria-invalid')).toBe('true')
})

it('T-U-030: the Chats section explains the setting and its switch changes it', async () => {
  await render('chats')
  const row = host.querySelector('[data-anchor="agents-can-search-past-chats"]')!
  expect(row.textContent).toContain('Agents can search past chats')
  expect(row.textContent).toContain('Private chats are always left out')
  expect(row.textContent).toContain('Make private')
  const toggle = row.querySelector<HTMLElement>('[role="switch"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  await act(async () => toggle.click())
  expect(h.change).toHaveBeenCalledWith('ws', { section: 'chats', value: { agentSearch: false } })
  h.config = resolveWorkspaceConfig({ version: 1, chats: { agentSearch: false } })
  await render('chats')
  expect(host.querySelector('[data-anchor="agents-can-search-past-chats"] [role="switch"]')!.getAttribute('aria-checked')).toBe('false')
})

// A registry swap needs a fresh i18n instance: the default variables are read
// from the registry when the instance is created (src/test/i18nSetup.ts made
// the shared one before this file ran). Re-importing the component after
// resetModules + doMock re-runs src/renderer/i18n.ts, which builds a new
// instance from the swapped registry and hands it to react-i18next; afterEach
// gives react-i18next the real instance back. The vi.mock stores above still apply.
describe('with the registry swapped',()=>{
 afterEach(()=>{vi.doUnmock('../../shared/brand');vi.resetModules();setI18n(i18n)})
 async function renderSwapped(section:Section,hasRepo=false){
  vi.resetModules()
  vi.doMock('../../shared/brand',()=>swappedBrandModule())
  const {WorkspaceSettings:Swapped}=await import('./WorkspaceSettings')
  await act(async()=>root.render(<Swapped workspaceId="ws" section={section} hasRepo={hasRepo}/>))
 }
 const old=(name:string)=>new RegExp(`(?<![\\w-])${name.replace('.','\\.')}(?![\\w-])`)
 const {cliCommand,projectDirName,agentDirName}=SWAPPED_PINNED

 it('T-U-20.1.30 Terminal agents teaches the swapped command in the label, switch name and description',async()=>{
  await renderSwapped('terminal-agents',true)
  const row=host.querySelector('[data-anchor="teach-agents-the-cate-command"]')!
  expect(row.textContent).toContain(`Teach agents the ${cliCommand} command`)
  expect(row.querySelector('code')?.textContent).toBe(cliCommand)
  expect(row.querySelector('[role="switch"]')!.getAttribute('aria-label')).toBe(`Teach agents the ${cliCommand} command`)
  expect(row.textContent).toContain(`Install the ${cliCommand} skill for terminal agents.`)
  expect(host.textContent).not.toMatch(old(BRAND.pinned.cliCommand))
 })

 it('T-U-20.1.30 Chats names the swapped command',async()=>{
  await renderSwapped('chats')
  expect(host.textContent).toContain(`agents using the ${cliCommand} command`)
  expect(host.textContent).not.toMatch(old(BRAND.pinned.cliCommand))
 })

 it('T-U-20.1.30 About: the save error, the override notice and the footer name the swapped folders',async()=>{
  vi.useFakeTimers()
  try{
   Object.assign(window.electronAPI,{
    workspaceAboutGet:vi.fn(async()=>({text:'',also:[],override:`/repo/${projectDirName}/${agentDirName}/AGENTS.override.md`})),
    workspaceAboutSet:vi.fn(async()=>({ok:false})),
    onWorkspaceAboutChanged:()=>()=>{},
   })
   await renderSwapped('about')
   expect(host.querySelector('code')?.textContent).toBe(`${projectDirName}/${agentDirName}/AGENTS.override.md`)
   expect(host.textContent).toContain(`Saved in ${projectDirName}/${agentDirName}/AGENTS.md.`)
   const field=host.querySelector('textarea')!
   act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'New');field.dispatchEvent(new Event('input',{bubbles:true}))})
   await act(async()=>vi.advanceTimersByTimeAsync(500))
   expect(host.textContent).toContain(`Couldn't save. ${BRAND.name} can't write to this workspace's ${projectDirName} folder.`)
   expect(host.textContent).not.toMatch(old(BRAND.pinned.projectDirName))
   // The agent folder's value can be a plain word ('agent'): look for it as a path segment.
   expect(host.textContent).not.toContain(`/${BRAND.pinned.agentDirName}/`)
  }finally{vi.useRealTimers()}
 })
})
