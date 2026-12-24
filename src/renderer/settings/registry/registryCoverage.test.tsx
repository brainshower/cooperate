// Settings registry — section coverage, search and workspace links
// Test Plan: settings-reorg §4
// NO-TRACE: Accessible switch names are also checked across sections.
import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {SettingsDialog} from '../SettingsDialog'
import {GLOBAL_SECTION_IDS,WORKSPACE_SECTION_IDS} from '../settingsSections'
import {SETTINGS_REGISTRY} from './index'
import {SettingsSearchContext} from '../SettingsSearchContext'
import {SettingsWorkspaceContext} from '../SettingsWorkspaceContext'
import {GeneralSettings} from '../GeneralSettings'
import {ConnectionsSettings} from '../ConnectionsSettings'
import {AppearanceSettings} from '../AppearanceSettings'
import {AiSettings} from '../AiSettings'
import {VoiceSettings} from '../VoiceSettings'
import {CanvasSettings} from '../CanvasSettings'
import {BrowserSettings} from '../BrowserSettings'
import {ExtensionsSettings} from '../ExtensionsSettings'
import {ExternalToolsSettings} from '../ExternalToolsSettings'
import {ShortcutSettings} from '../ShortcutSettings'
import {TerminalSettings} from '../TerminalSettings'
import {TerminalAgentsSettings} from '../TerminalAgentsSettings'
import {AdvancedSettings} from '../AdvancedSettings'
import {WorkspaceSettings} from '../WorkspaceSettings'
import {useAppStore} from '../../stores/appStore'
import {useSettingsStore} from '../../stores/settingsStore'
import {useWorkspaceConfigStore} from '../../stores/workspaceConfigStore'
import {resolveWorkspaceConfig} from '../../../shared/workspaceConfig'
import {DEFAULT_OPTIMIZATION_CAPTURE, type CaptureOverview} from '../../../shared/optimizationCapture'
import {emptySkillsConfig} from '../../../shared/skillsResolve'
import {BUILTIN_API_KEY_PROVIDERS} from '../../../shared/connectionProviders'
import type {WorkspaceSectionId} from '../settingsSections'
const h=vi.hoisted(()=>({platform:'mac'}))
vi.mock('../../lib/platform',()=>({get IS_MAC(){return h.platform==='mac'},get IS_WINDOWS(){return h.platform==='windows'},get IS_LINUX(){return h.platform==='linux'}}))
vi.mock('../../nav/useHasRepo',()=>({useHasRepo:()=>true}))
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host:HTMLDivElement,root:Root
const components:Record<string,React.ComponentType>={general:GeneralSettings,connections:ConnectionsSettings,appearance:AppearanceSettings,ai:AiSettings,voice:()=> <VoiceSettings visible={false}/>,canvas:CanvasSettings,browser:BrowserSettings,extensions:ExtensionsSettings,'external-tools':ExternalToolsSettings,'keyboard-shortcuts':ShortcutSettings,terminal:TerminalSettings,'terminal-agents':TerminalAgentsSettings,advanced:AdvancedSettings}
const workspace={id:'coverage',name:'Coverage',rootPath:'/coverage',color:'',panels:{}}
const config=resolveWorkspaceConfig({version:1,appearance:{backgroundImage:'builtin:hillside'}})
const snapshot={editable:true,config}
const captureSettings = { ...DEFAULT_OPTIMIZATION_CAPTURE, enabled: true, folder: '/synthetic/journal' }
const captureSnapshot: CaptureOverview = {
 settings: captureSettings, status: 'recording', notes: [], collected: null,
 lastCleanup: { at: '2026-12-11T12:00:00Z', days: 1, bytes: 2048 },
}
beforeEach(()=>{
 h.platform='mac'
 host=document.createElement('div');document.body.append(host);root=createRoot(host)
 useAppStore.setState({workspaces:[workspace] as never,selectedWorkspaceId:workspace.id})
 useSettingsStore.setState({activeThemeId:'system', optimizationCapture: captureSettings})
 useWorkspaceConfigStore.setState({workspaces:{coverage:snapshot},failures:{},errors:{}})
 const api:Record<string,unknown>={
  actorList:async()=>[],authListProviders:async()=>[...BUILTIN_API_KEY_PROVIDERS.map(provider=>({...provider,kind:'apiKey'})),{id:'anthropic',name:'Claude',kind:'oauth'},{id:'openai-codex',name:'ChatGPT',kind:'oauth'},{id:'github-copilot',name:'GitHub Copilot',kind:'oauth'}],
  authStatus:async()=>[],voiceKeyStatus:async()=>({deepgram:'missing',groq:'missing'}),searchKeyStatus:async()=>({stored:false}),skillsGetToken:async()=>({hasToken:false}),keyHealthStatus:async()=>({}),agentCustomModelsGet:async()=>[],agentListModels:async()=>[],installedFonts:async()=>[],browserResearchGrants:async()=>[],voiceMicAccess:async()=> 'denied',settingsLaunchGpu:async()=>true,
  skillsScopeCheck:async()=>({ok:true,value:{config:emptySkillsConfig(),home:'/home',agents:[],result:{ok:true,skills:[],missingFolders:[]}}}),skillsListSources:async()=>[],workspaceConfigGet:async()=>snapshot,workspaceAboutGet:async()=>({text:'',also:[]}),fsProbe:async()=>({status:'not-found'}),agentHooksInspect:async()=>[],readCanvasBackgroundImage:async()=>null,
  externalTools:{list:async()=>[],onChanged:()=>()=>{}},
  captureGet:async()=>captureSnapshot,
  extensionsList:async()=>[],extensionsSourcesGet:async()=>[],extensionsRefresh:async()=>[],
 }
 Object.assign(window,{electronAPI:new Proxy(api,{get:(target,key)=>key in target?target[key as string]:String(key).startsWith('on')?()=>()=>{}:vi.fn(async()=>[])})})
 HTMLElement.prototype.scrollIntoView=vi.fn()
})
afterEach(()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks()})
function coverage(expected:string[],element:Element){
 const anchors=[...element.querySelectorAll('[data-anchor]')].map(el=>el.getAttribute('data-anchor')!)
 const problems=[...new Set([...expected,...anchors])].filter(anchor=>expected.filter(a=>a===anchor).length!==anchors.filter(a=>a===anchor).length)
 const unindexed=[...element.querySelectorAll('.settings-row button,[data-srow] button,input,select,textarea,[role="switch"],[role="checkbox"],[role="radio"]')].filter(control=>!control.closest('[data-anchor]'))
 return {problems,unindexed:unindexed.map(el=>el.outerHTML.slice(0,160))}
}
it.each(['mac','windows','linux'])('phase17 T-I-005 every real settings section has bidirectional registry coverage on %s',async platform=>{
 h.platform=platform
 Object.defineProperty(navigator,'platform',{configurable:true,value:platform==='mac'?'MacIntel':platform==='windows'?'Win32':'Linux x86_64'})
 const problems:unknown[]=[]
 for(const screen of ['global','workspace'] as const) for(const section of [...new Set(SETTINGS_REGISTRY.filter(e=>e.screen===screen).map(e=>e.section))]){
  const entries=SETTINGS_REGISTRY.filter(e=>e.screen===screen&&e.section===section&&(!e.platforms||e.platforms.includes(platform as never)))
  const Component=components[section]
  await act(async()=>root.render(<SettingsSearchContext.Provider value={{query:'',entries}}><SettingsWorkspaceContext.Provider value={workspace}>{screen==='global'?<Component/>:<WorkspaceSettings workspaceId={workspace.id} section={section as WorkspaceSectionId} hasRepo/>}</SettingsWorkspaceContext.Provider></SettingsSearchContext.Provider>))
  if(section==='connections') await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.startsWith('Show all providers'))?.click())
  // Ordinary preferences save on change; only credential forms may have Save.
  expect([...host.querySelectorAll('button')].filter(button=>button.textContent==='Save'&&!button.closest('.connection-key-form')),`${screen}/${section}: T-I-014`).toHaveLength(0)
  for (const row of host.querySelectorAll('.settings-row')) {
   const description = row.matches('.settings-capture-statistics')
    ? row.firstElementChild?.firstElementChild?.children[1]
    : row.firstElementChild?.children[1]
   expect(description?.textContent?.trim(), `${screen}/${section}: ${row.getAttribute('data-anchor')} T-I-020`).toBeTruthy()
  }
  // This fixture opens a local workspace. Joined capture controls are covered
  // through the dedicated joined Settings test with a server snapshot.
  const localAnchors = entries.map(entry => entry.anchor).filter(anchor => !anchor.startsWith('optimization-capture-server-'))
  const result=coverage(localAnchors,host)
  if(result.problems.length||result.unindexed.length) problems.push({screen,section,...result})
  await act(async()=>root.render(null))
 }
 expect(problems).toStrictEqual([])
})
it('phase17 T-I-006 the coverage guard rejects both unregistered controls and phantom entries',()=>{
 host.innerHTML='<div data-anchor="actual"><input /></div><div class="settings-row"><button>Unregistered</button></div>'
 expect(coverage(['actual'],host).unindexed).toHaveLength(1)
 expect(coverage(['actual','phantom'],host).problems).toStrictEqual(['phantom'])
 expect(coverage([],host).problems).toStrictEqual(['actual'])
})

async function everyFramedSection(check:(section:Element,label:string)=>Promise<void>|void){
 for(const screen of ['global','workspace'] as const) for(const section of screen==='global'?GLOBAL_SECTION_IDS:WORKSPACE_SECTION_IDS){
  const target=screen==='global'?{screen,section:section as typeof GLOBAL_SECTION_IDS[number]}:{screen,workspaceId:workspace.id,section:section as WorkspaceSectionId}
  await act(async()=>root.render(<SettingsDialog isOpen onClose={()=>{}} target={target}/>))
  const frame=document.querySelector(`[data-section-id="${section}"]`)!
  expect(frame,`${screen}/${section}`).toBeTruthy()
  await check(frame,`${screen}/${section}`)
  await act(async()=>root.render(null))
 }
}
it('phase17 T-I-014 every section saves ordinary preferences immediately and permits Save only in credential creation forms',async()=>{
 await everyFramedSection(async(section,label)=>{
  if(label==='global/connections'){
   await act(async()=>section.querySelector<HTMLButtonElement>('[data-endpoint-add] button')!.click())
   expect(section.querySelector('.connection-endpoint-form')).toBeTruthy()
  }
  for(const button of section.querySelectorAll('button')) if(button.textContent?.trim()==='Save') expect(button.closest('.connection-key-form,.connection-endpoint-form'),`${label}: ${button.outerHTML}`).not.toBeNull()
 })
})
it('phase17 T-I-020 every section has an intro and each settings row has a nonempty description',async()=>{
 useSettingsStore.setState({terminalContrast:1})
 await everyFramedSection((section,label)=>{
  expect(section.querySelector('.settings-section-intro')?.textContent?.trim(),label).toBeTruthy()
  for(const row of section.querySelectorAll('.settings-row')){
   const description=row.firstElementChild?.children[1]
   expect(description?.textContent?.trim(),`${label}/${row.getAttribute('data-anchor')}`).toBeTruthy()
   expect(description?.textContent).not.toBe(row.firstElementChild?.children[0]?.textContent)
   expect(description?.textContent,label).not.toMatch(/^Choose (?:scroll speed|text contrast)\.$/)
   if(row.getAttribute('data-anchor')==='scroll-speed') expect(description?.textContent).toContain('Higher values scroll farther')
   if(row.getAttribute('data-anchor')==='text-contrast'){
    expect(description?.textContent).toContain('dim terminal text')
    expect(row.firstElementChild?.textContent).toContain('Off. Theme colors shown exactly.')
   }
  }
 })
})

it.each(['voice','agent'])('phase17 T-I-007 real search results for %s keep controls and omit section-only notices and diagnostics',async query=>{
 await act(async()=>root.render(<SettingsDialog isOpen onClose={()=>{}} target={{screen:'global',section:'general'}}/>))
 const input=document.querySelector<HTMLInputElement>('.settings-search input')!
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query);input.dispatchEvent(new Event('input',{bubbles:true}))})
 const connections=document.querySelector('[data-section-id="connections"]')
 expect(connections?.querySelector('.connections-summary')).toBeFalsy()
 expect(connections?.querySelector('.connections-group > h4,.connections-group > p')).toBeFalsy()
 if(query==='voice'){
  expect(connections?.querySelector('[data-anchor=groq]')).toBeTruthy()
  expect(connections?.querySelector('[data-anchor=deepgram]')).toBeTruthy()
  for(const anchor of ['openai','github-token'])expect(connections?.querySelector(`[data-anchor=${anchor}]`)).toBeNull()
 }
 const voice=document.querySelector('[data-section-id="voice"]')
 expect(voice,query).toBeTruthy()
 expect(voice?.querySelector('[data-voice-diagnostics]')).toBeNull()
 expect(voice?.querySelector('.settings-notice')).toBeNull()
 expect(voice?.textContent).not.toContain('Change these in Keyboard shortcuts.')
 expect(document.querySelectorAll('[data-settings-results] .settings-row').length).toBeGreaterThan(0)
})

it('every rendered settings switch has a plain accessible name',async()=>{
 await everyFramedSection((section,label)=>{
  for(const control of section.querySelectorAll('[role="switch"]')){
   const name=control.getAttribute('aria-label')?.trim()
   expect(name,`${label}: ${control.outerHTML}`).toBeTruthy()
   expect(name).not.toMatch(/<[^>]+>/)
  }
 })
})

it('phase17 T-I-021 the global navigation places External tools after Extensions and Developer before Terminal', async () => {
  await act(async () => root.render(<SettingsDialog isOpen onClose={() => {}} target={{ screen: 'global' }} />))
  const nav = document.querySelector('.settings-nav')!
  expect([...nav.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['General', 'Connections', 'Appearance', 'AI', 'Voice', 'Canvas', 'Browser', 'Extensions', 'External tools', 'Keyboard shortcuts', 'Terminal', 'Terminal agents', 'Advanced'])
  const children = [...nav.children]
  const developer = nav.querySelector('.settings-developer')!
  expect(developer.textContent).toBe('Developer')
  expect(children[children.indexOf(developer) + 1]?.textContent).toBe('Terminal')
})

it('phase17 T-I-022 without a workspace every Global section renders and omits workspace cross-links', async () => {
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: '' })
  for (const section of GLOBAL_SECTION_IDS) {
    await act(async () => root.render(<SettingsDialog isOpen onClose={() => {}} target={{ screen: 'global', section }} />))
    expect(document.querySelector(`[data-section-id="${section}"]`), section).not.toBeNull()
    // The shortcut name remains configurable even without an open workspace.
    const dialog = document.querySelector('[data-settings-dialog]')!.cloneNode(true) as HTMLElement
    dialog.querySelector('[data-shortcut-action="workspaceConfiguration"]')?.remove()
    expect(dialog.textContent, section).not.toMatch(/Workspace [Cc]onfiguration|this workspace|for “Coverage”/)
  }
})

it('phase17 T-I-054 credential inputs are confined to Connections', async () => {
  await everyFramedSection((section, label) => {
    if (label !== 'global/connections') expect(section.querySelector('input[type="password"],input[autocomplete="new-password"]'), label).toBeNull()
  })
})
it('T-U-025 the toolbar-position row is registered, and a search for "toolbar" keeps it and hides the other Appearance rows',async()=>{
 const entry=SETTINGS_REGISTRY.find(e=>e.anchor==='toolbar-position')
 expect(entry).toMatchObject({screen:'global',section:'appearance',kind:'row',group:'layout',labelKey:'settings:appearance.toolbarPosition.label',descriptionKey:'settings:appearance.toolbarPosition.description'})
 await act(async()=>root.render(<SettingsDialog isOpen onClose={()=>{}} target={{screen:'global',section:'appearance'}}/>))
 const input=document.querySelector<HTMLInputElement>('.settings-search input')!
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'toolbar');input.dispatchEvent(new Event('input',{bubbles:true}))})
 const appearance=document.querySelector('[data-section-id="appearance"]')!
 expect(appearance.querySelector('.settings-row[data-anchor="toolbar-position"] [role="radiogroup"][aria-label="Toolbar position"]')).toBeTruthy()
 // Rows that do not match a search are not rendered at all.
 expect([...appearance.querySelectorAll('.settings-row')].map(r=>r.getAttribute('data-anchor'))).toStrictEqual(['toolbar-position'])
})
