// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { SettingRow, Toggle } from './SettingsComponents'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { useSettingsStore } from '../stores/settingsStore'
import { t } from '../../shared/i18n'
const fixtures = vi.hoisted(() => ({ connectionsLoading:false, finishLoading:()=>{}, snapshot:undefined as any,repo:false, workspace:{ id:'ws',name:'Project',color:'#123456',rootPath:'/project',panels:{} } }))
vi.mock('../stores/appStore', () => ({ useAppStore:create(() => ({workspaces:[fixtures.workspace],selectedWorkspaceId:'ws'})) }))
vi.mock('../nav/useHasRepo', () => ({useHasRepo:()=>fixtures.repo}))
vi.mock('../stores/workspaceConfigStore', () => ({useWorkspaceConfigStore:Object.assign((select: (state: unknown) => unknown) => select({workspaces:{ws:fixtures.snapshot,B:fixtures.snapshot},failures:{},errors:{}}),{getState:()=>({load:vi.fn()})})}))
vi.mock('./GeneralSettings', () => ({GeneralSettings:()=> <SettingRow anchor="warn-before-quit" label={t('settings:general.warnBeforeQuit.label')}><Toggle label={t('settings:general.warnBeforeQuit.label')} checked={false} onChange={value=>useSettingsStore.getState().setSetting('warnBeforeQuit',value)}/></SettingRow>}))
vi.mock('./ConnectionsSettings', () => ({ConnectionsSettings:()=>{
  const [loading,setLoading]=React.useState(fixtures.connectionsLoading)
  fixtures.finishLoading=()=>setLoading(false)
  return <div data-settings-loading={loading||undefined}>
    <button data-test-control>Connections control</button>
    <div data-anchor="voice"><button>Voice control</button></div>
  </div>
}}))
vi.mock('./AppearanceSettings', () => ({AppearanceSettings:()=> <button data-test-control>Appearance control</button>}))
vi.mock('./AiSettings', () => ({AiSettings:()=>null}))
vi.mock('./VoiceSettings', () => ({VoiceSettings:()=>null}))
vi.mock('./CanvasSettings', () => ({CanvasSettings:()=>null}))
vi.mock('./BrowserSettings', () => ({BrowserSettings:()=>null}))
vi.mock('./ExtensionsSettings', () => ({ExtensionsSettings:()=>null}))
vi.mock('./ShortcutSettings', () => ({ShortcutSettings:()=>null,ShortcutResetButton:()=>null}))
vi.mock('./TerminalSettings', () => ({TerminalSettings:()=>null}))
vi.mock('./TerminalAgentsSettings', () => ({TerminalAgentsSettings:()=>null}))
vi.mock('./AdvancedSettings', () => ({AdvancedSettings:()=>null}))
vi.mock('./WorkspaceSettings', () => ({
  WorkspaceSettings:({workspaceId}:{workspaceId:string})=> <>
    <button data-workspace-control data-workspace-id={workspaceId}>Workspace control</button>
    <textarea aria-label="Description" />
  </>,
}))
import { SettingsDialog } from './SettingsDialog'
import type { SettingsTarget } from './settingsSections'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
let host: HTMLDivElement, root: Root
const close=vi.fn()
beforeEach(() => {
  fixtures.snapshot=undefined;fixtures.repo=false
  useAppStore.setState({workspaces:[fixtures.workspace] as never,selectedWorkspaceId:'ws'})
  host=document.createElement('div');document.body.append(host);root=createRoot(host);close.mockClear()
  Object.assign(window,{electronAPI:{workspaceConfigDismissCorrupt:vi.fn(async()=>{}),settingsSet:vi.fn(async()=>{})}})
  HTMLElement.prototype.scrollIntoView=vi.fn()
})
afterEach(() => {act(()=>root.unmount());host.remove();vi.useRealTimers()})
const render=(target?:SettingsTarget,isOpen=true)=>act(()=>root.render(<SettingsDialog isOpen={isOpen} onClose={close} target={target}/>))
const nav=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('.settings-nav button')].find(button=>button.textContent===label)!
const fill=(value:string)=>act(()=>{const input=document.querySelector<HTMLInputElement>('.settings-search input')!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))})
it('phase17 T-I-001 starts in General, keeps exactly one section mounted, and navigates without closing',()=>{
  const listeners=vi.spyOn(HTMLElement.prototype,'addEventListener')
  render();expect(document.querySelector('h2')?.textContent).toBe('General')
  expect(document.activeElement).toBe(document.querySelector('.settings-search input'))
  // React delegates scroll capture on the portal root; no content scroll-spy is allowed.
  const scrollTargets=listeners.mock.calls.flatMap(([event],index)=>event==='scroll'?[listeners.mock.contexts[index]]:[])
  expect(scrollTargets.every(target=>target===document.body || target===host)).toBe(true)
  render({screen:'global',section:'appearance'})
  expect(document.querySelectorAll('[data-section-id]')).toHaveLength(1)
  expect(document.querySelector('[data-section-id]')?.getAttribute('data-section-id')).toBe('appearance')
  expect(document.querySelectorAll('.settings-nav button')).toHaveLength(13)
  expect(nav('External tools')).toBeDefined()
  act(()=>nav('Connections').click())
  expect(document.querySelectorAll('[data-section-id]')).toHaveLength(1)
  expect(document.querySelector('h2')?.textContent).toBe('Connections')
  expect(close).not.toHaveBeenCalled()
})
it('phase17 T-I-016 search clears before the final Escape closes',()=>{
  render();expect(document.activeElement).toBe(document.querySelector('.settings-search input'))
  fill('hooks');expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('hooks')
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('');expect(close).not.toHaveBeenCalled()
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(close).toHaveBeenCalledOnce()
})
it('settings reopening keeps the last Global section and clears search',()=>{
  render();act(()=>nav('Appearance').click());fill('font')
  render(undefined,false);render()
  expect(document.querySelector('h2')?.textContent).toBe('Appearance')
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('')
})
it('settings explicit targets replace the remembered section and unknown anchors keep the section',()=>{
  render({screen:'global',section:'appearance',anchor:'no-such-anchor'})
  expect(document.querySelector('h2')?.textContent).toBe('Appearance')
  render({screen:'global',section:'general'})
  expect(document.querySelector('h2')?.textContent).toBe('General')
})
it('settings search keeps the Developer heading above a filtered Developer section',()=>{
  render();fill('GPU')
  expect(document.querySelector('.settings-developer')?.textContent).toBe('Developer')
  expect(nav('Advanced')).toBeDefined()
  expect(document.querySelector('.settings-nav [aria-current]')).toBeNull()
})

it('settings navigation is one tab stop and arrow keys move focus past the Developer heading',()=>{
  render();const first=nav('General');act(()=>first.focus())
  act(()=>first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true})))
  expect(document.activeElement).toBe(nav('Connections'))
  expect(document.querySelectorAll('.settings-nav button[tabindex="0"]')).toHaveLength(1)
  expect(document.querySelector('.settings-developer')?.tagName).toBe('DIV')
  expect(document.querySelector('.settings-developer')?.getAttribute('tabindex')).toBeNull()
  const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})
  act(()=>nav('Connections').dispatchEvent(enter));expect(enter.defaultPrevented).toBe(false)
  act(()=>nav('Connections').click());expect(document.querySelector('h2')?.textContent).toBe('Connections')
  const controls=[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].filter(button=>button.tabIndex>=0)
  expect(controls.at(-1)?.getAttribute('aria-label')).toBe('Close')
  const sectionControl=document.querySelector('[data-test-control]')!
  expect(sectionControl.compareDocumentPosition(controls.at(-1)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
it('phase17 T-I-003 swapping screens keeps the dialog root and changes the title/sidebar/content',()=>{
  render();const dialog=document.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('Global Settings')
  const headerTitle=[...dialog!.querySelectorAll('span')].find(span=>span.textContent==='Global Settings')!
  expect(headerTitle).toBeTruthy()
  expect(headerTitle.parentElement?.textContent).not.toContain('Open settings.json')
  render({screen:'workspace',workspaceId:'ws',section:'appearance'})
  expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  expect(dialog?.textContent).toContain('Workspace Configuration')
  expect(dialog?.textContent).toContain('Project')
  const title=[...dialog!.querySelectorAll('span')].find(span=>span.textContent==='Project')!.parentElement!
  expect(title.textContent).toBe('Workspace Configuration:  Project')
  expect(title.querySelector<HTMLElement>('[style]')?.style.background).toBe('rgb(18, 52, 86)')
  expect(title.querySelector('input,button,[contenteditable=true]')).toBeNull()
  expect(nav('About this workspace')).toBeDefined()
  expect(nav('General')).toBeUndefined()
  expect(dialog?.querySelector('[data-workspace-control]')).toBeTruthy()
  expect(document.querySelectorAll('[data-settings-screen]')).toHaveLength(1)
  expect(document.querySelector('[data-settings-screen]')?.getAttribute('data-settings-screen')).toBe('workspace')
})
it('phase17 T-I-007 a live toggle found by search still writes the setting',()=>{
  render();fill('warn')
  act(()=>document.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(window.electronAPI.settingsSet).toHaveBeenCalledWith('warnBeforeQuit',true)
})
it('phase17 T-I-011 an anchored target scrolls, focuses and clears the temporary highlight',async()=>{
  vi.useFakeTimers();render({screen:'global',section:'general',anchor:'warn-before-quit'})
  const row=document.querySelector('[data-anchor="warn-before-quit"]')!
  expect(row.hasAttribute('data-settings-highlight')).toBe(true)
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled()
  expect(document.activeElement).toBe(row.querySelector('button'))
  await act(async()=>vi.advanceTimersByTimeAsync(2300))
  expect(row.hasAttribute('data-settings-highlight')).toBe(false)
})

it('phase17 T-I-011 a target in a section still loading arrives only once loading ends',async()=>{
  fixtures.connectionsLoading=true
  try {
    render({screen:'global',section:'connections',anchor:'voice'})
    const group=document.querySelector('[data-anchor="voice"]')!
    expect(group.hasAttribute('data-settings-highlight')).toBe(false)
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled()
    await act(async()=>fixtures.finishLoading())
    expect(group.hasAttribute('data-settings-highlight')).toBe(true)
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled()
    expect(document.activeElement).toBe(group.querySelector('button'))
  } finally { fixtures.connectionsLoading=false }
})

it('phase17 T-I-008 disables other-screen matches without a workspace and renders the correct empty text',()=>{
  useAppStore.setState({workspaces:[],selectedWorkspaceId:''})
  render();fill('voice log')
  const other=document.querySelector('[data-other-screen]')!
  expect(other.textContent).toContain('Open a workspace to change these')
  expect(other.querySelectorAll('.settings-other-item button')).toHaveLength(0)
  expect(other.querySelector('h3')?.textContent).toBe('In Workspace Configuration')
  expect(document.querySelector<HTMLInputElement>('.settings-search input')?.placeholder).toBe('Search settings…')
  fill('nothing-matches-this-query')
  expect(document.querySelector('.settings-content')?.textContent).toBe('No settings match “nothing-matches-this-query”. Nothing in Workspace Configuration matches either.')
  act(()=>useAppStore.setState({workspaces:[fixtures.workspace] as never,selectedWorkspaceId:'ws'}))
  render({screen:'workspace',workspaceId:'ws',section:'about'})
  expect(document.querySelector<HTMLInputElement>('.settings-search input')?.placeholder).toBe('Search this workspace…')
  fill('nothing-matches-this-query')
  expect(document.querySelector('.settings-content')?.textContent).toBe(t('workspaceConfig:navigation.noWorkspace',{query:'nothing-matches-this-query'}))
})
it('phase17 T-I-010 expands the other-screen results and keeps the query and active screen',()=>{
  render();fill('workspace')
  const other=document.querySelector('[data-other-screen]')!
  expect(other.querySelectorAll('.settings-other-item')).toHaveLength(4)
  const showAll=[...other.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='Show all')!
  expect(showAll).toBeDefined()
  act(()=>showAll.click())
  expect(other.querySelectorAll('.settings-other-item').length).toBeGreaterThan(4)
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('workspace')
  expect(document.querySelector('[data-settings-screen]')?.getAttribute('data-settings-screen')).toBe('global')
})
it('settings search Down arrow focuses the first live result control',()=>{
  render();fill('warn')
  const input=document.querySelector<HTMLInputElement>('.settings-search input')!
  act(()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true})))
  expect(document.activeElement).toBe(document.querySelector('[role="switch"]'))
})
it('phase17 T-I-016 ignores Escape from another document and lets an active menu own Escape before search',()=>{
  render();fill('warn')
  const foreign=document.implementation.createHTMLDocument('other window')
  foreign.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('warn')
  const menu=document.createElement('div');menu.setAttribute('role','menu');document.body.append(menu)
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('warn')
  expect(close).not.toHaveBeenCalled();menu.remove()
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(document.querySelector<HTMLInputElement>('.settings-search input')!.value).toBe('')
  useUIStore.setState({shortcutRecording:false})
})

it('phase17 T-I-064 dismisses a corrupt-backup banner when the screen closes',()=>{
  fixtures.snapshot={editable:true,corruptBackup:'workspace-config.json.corrupt-123'}
  render({screen:'workspace',workspaceId:'ws'})
  expect(document.querySelector('[data-settings-dialog]')?.textContent).toContain('workspace-config.json.corrupt-123')
  render({screen:'workspace',workspaceId:'ws'},false)
  expect(window.electronAPI.workspaceConfigDismissCorrupt).toHaveBeenCalledWith('ws')
  fixtures.snapshot={editable:true};render({screen:'workspace',workspaceId:'ws'})
  expect(document.querySelector('[data-settings-dialog]')?.textContent).not.toContain('corrupt-123')
})
it.each(['missing-folder','disconnected'])('phase17 T-I-067 %s disables workspace controls and shows its recovery action',reason=>{
  fixtures.snapshot={editable:false,reason}
  render({screen:'workspace',workspaceId:'ws'})
  expect(document.querySelector('fieldset')?.disabled).toBe(true)
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(reason==='missing-folder'?"Can't find /project":"Can't reach")
  expect([...document.querySelectorAll('button')].some(b=>b.textContent===(reason==='missing-folder'?'Choose folder…':'Reconnect'))).toBe(true)
})
it('phase17 T-I-066 a folderless workspace enables Appearance and reveals the rest after attaching a root',async()=>{
  const setWorkspaceRootPath=vi.fn()
  useAppStore.setState({workspaces:[{...fixtures.workspace,rootPath:''}],setWorkspaceRootPath} as never)
  Object.assign(window.electronAPI,{openFolderDialog:vi.fn(async()=>'/picked')})
  fixtures.snapshot={editable:false,reason:'no-folder'}
  render({screen:'workspace',workspaceId:'ws'})
  expect([...document.querySelectorAll('.settings-nav button')].map(b=>b.textContent)).toStrictEqual(['Appearance'])
  expect(document.querySelector('[data-settings-dialog]')?.textContent).toContain('This workspace has no folder yet.')
  const choose=[...document.querySelectorAll('button')].find(b=>b.textContent==='Choose folder…')!
  await act(async()=>choose.click())
  // The button runs the existing attach-folder action: pick a folder, then set the root.
  expect(window.electronAPI.openFolderDialog).toHaveBeenCalledOnce()
  expect(setWorkspaceRootPath).toHaveBeenCalledWith('ws','/picked')
  fixtures.snapshot={editable:true}
  act(()=>useAppStore.setState({workspaces:[fixtures.workspace] as never}))
  render({screen:'workspace',workspaceId:'ws'})
  expect([...document.querySelectorAll('.settings-nav button')].map(b=>b.textContent)).toStrictEqual(['About this workspace','Appearance','Skills','External tools','Files','Voice','Chats','Terminal agents'])
})
it('phase17 T-I-068 Worktrees appears only after the workspace becomes a git repository',()=>{
  render({screen:'workspace',workspaceId:'ws'});expect(nav('Worktrees')).toBeUndefined()
  fixtures.repo=true;render({screen:'workspace',workspaceId:'ws'})
  expect(nav('Worktrees')).toBeDefined()
  expect(document.querySelector('[data-settings-dialog]')?.textContent).not.toContain('not trusted')
})


it('phase17 T-U-005 groups own search results in sidebar order and keeps other-screen results separate and capped',()=>{
  render();fill('workspace')
  const own=[...document.querySelectorAll('[data-section-id]')].map(section=>section.getAttribute('data-section-id'))
  const sidebar=[...document.querySelectorAll('.settings-nav button')].map(button=>button.textContent)
  expect(own.length).toBeGreaterThan(1)
  const expectedOrder=['general','connections','appearance','ai','voice','canvas','browser','extensions','keyboard-shortcuts','terminal','terminal-agents','advanced'].filter(id=>own.includes(id))
  expect(own).toStrictEqual(expectedOrder)
  expect(sidebar).toHaveLength(own.length)
  expect([...document.querySelectorAll('.settings-result-heading')].map(heading=>heading.childNodes[0].textContent)).toStrictEqual(sidebar)
  const other=document.querySelector('[data-other-screen]')!
  expect(other.querySelectorAll('.settings-other-item')).toHaveLength(4)
  expect(other.querySelector('[data-section-id]')).toBeNull()
  expect(document.querySelectorAll('.settings-content > .settings-other-screen')).toHaveLength(1)
  expect([...other.querySelectorAll('button')].some(button=>button.textContent==='Show all')).toBe(true)
})
it('phase17 T-U-006 drops folder, git and local-only search results when the workspace lacks that capability',()=>{
  render({screen:'workspace',workspaceId:'ws'});fill('system prompt')
  expect(document.querySelector('[data-section-id="about"]')).toBeTruthy()
  act(()=>useAppStore.setState({workspaces:[{...fixtures.workspace,rootPath:''}] as never}))
  expect(document.querySelector('[data-section-id="about"]')).toBeNull()
  act(()=>useAppStore.setState({workspaces:[fixtures.workspace] as never}))
  fill('Link into new worktrees');expect(document.querySelector('[data-section-id="worktrees"]')).toBeNull()
  fixtures.repo=true;render({screen:'workspace',workspaceId:'ws'});fill('Link into new worktrees')
  expect(document.querySelector('[data-section-id="worktrees"]')).toBeTruthy()
  fill('voice log');expect(document.querySelector('[data-section-id="voice"]')).toBeTruthy()
  act(()=>useAppStore.setState({workspaces:[{...fixtures.workspace,connection:{kind:'server',host:'remote'}}] as never}))
  expect(document.querySelector('[data-section-id="voice"]')).toBeNull()
})

it('phase17 dialog shell: disables the About description while its remote workspace is disconnected',()=>{
 fixtures.snapshot={editable:false,reason:'disconnected'}
 render({screen:'workspace',workspaceId:'ws',section:'about'})
 expect(document.querySelector('textarea')?.matches(':disabled')).toBe(true)
})

it('phase17 T-I-011 section-only targets highlight their title and intro and focus the title',()=>{
 vi.useFakeTimers()
 render({screen:'global',section:'appearance'})
 const block=document.querySelector('[data-settings-section-arrival]')!
 expect(block.hasAttribute('data-settings-highlight')).toBe(true)
 expect(block.querySelector('h2')).toBe(document.activeElement)
 expect(block.querySelector('.settings-section-intro')).toBeTruthy()
 act(()=>vi.advanceTimersByTime(2300))
 expect(block.hasAttribute('data-settings-highlight')).toBe(false)
})

it('phase17 T-I-064 shows the last-good notice before a backup and appends the filename only after a write', () => {
  fixtures.snapshot = { editable: true, corruptKeepingValues: true }
  render({ screen: 'workspace', workspaceId: 'ws' })
  const notice = () => document.querySelector('.settings-notice-screen')!.textContent
  expect(notice()).toBe("This workspace's configuration file couldn't be read, so its last good settings are in use.")
  fixtures.snapshot = { ...fixtures.snapshot, corruptBackup: 'workspace-config.json.corrupt-456' }
  render({ screen: 'workspace', workspaceId: 'ws' })
  expect(notice()).toBe("This workspace's configuration file couldn't be read, so its last good settings are in use. The old file was kept as workspace-config.json.corrupt-456.")
})

it('phase17 T-U-009 resolves unknown sections to General and ignores unknown anchors', () => {
  render({ screen: 'global', section: 'removed-section' as never, anchor: 'removed-anchor' })
  expect(document.querySelector('h2')?.textContent).toBe('General')
  expect(document.querySelector('[data-settings-highlight]')).toBeNull()
})

it('phase17 T-U-013 the settings window title is Global Settings', () => {
  render({ screen: 'global' })
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Global Settings')
})

it.each([true, false])('phase17 dialog shell: shows the About intro wording, git folder=%s', (repo) => {
  fixtures.repo = repo
  render({ screen: 'workspace', workspaceId: 'ws', section: 'about' })
  expect(document.querySelector('h2')?.textContent).toBe('About this workspace')
  expect(document.querySelector('.settings-section-intro')?.textContent).toBe(
    'Describe what this workspace is for: the project, your goals, and anything the AI ' +
      'should always know. The agent reads this at the start of every request, whichever AI model ' +
      "you use. Keep it focused: it's included with every request.",
  )
})

it('phase17 T-I-041 the Canvas intro links to Workspace Appearance only with a workspace', () => {
  const openSettings = vi.fn()
  const previousOpen = useUIStore.getState().openSettings
  useUIStore.setState({ openSettings })
  try {
    render({ screen: 'global', section: 'canvas' })
    const intro = () => document.querySelector('.settings-section-intro')!
    const linkText = 'Workspace Configuration (Project) → Appearance'
    const link = [...intro().querySelectorAll('button')].find((b) => b.textContent === linkText)!
    act(() => link.click())
    expect(openSettings).toHaveBeenCalledWith({
      screen: 'workspace',
      workspaceId: 'ws',
      section: 'appearance',
      anchor: undefined,
    })
    act(() => root.unmount())
    root = createRoot(host)
    act(() => useAppStore.setState({ workspaces: [], selectedWorkspaceId: null } as never))
    render({ screen: 'global', section: 'canvas' })
    expect(document.querySelector('h2')?.textContent).toBe('Canvas')
    expect(intro().querySelector('button')).toBeNull()
    expect(intro().textContent).not.toContain('Workspace Configuration')
  } finally {
    useUIStore.setState({ openSettings: previousOpen })
  }
})

it('phase17 T-I-065 for a non-current workspace: its sections and id, back from Global, closes with it', () => {
  const beta = { id: 'B', name: 'Beta', color: '#654321', rootPath: '/beta', panels: {} }
  const both = [fixtures.workspace, beta] as never
  act(() => useAppStore.setState({ workspaces: both, selectedWorkspaceId: 'ws' }))
  fixtures.repo = true
  fixtures.snapshot = { editable: true }
  render({ screen: 'workspace', workspaceId: 'B' })
  expect([...document.querySelectorAll('.settings-nav button')].map((b) => b.textContent)).toStrictEqual([
    'About this workspace', 'Appearance', 'Skills', 'External tools', 'Files', 'Voice', 'Chats', 'Terminal agents', 'Worktrees',
  ])
  const control = document.querySelector('[data-workspace-control]')
  expect(control?.getAttribute('data-workspace-id')).toBe('B')
  // A cross-link to Global and the link back return to Beta, not the selected workspace.
  const openSettings = vi.fn()
  const previousOpen = useUIStore.getState().openSettings
  useUIStore.setState({ openSettings })
  try {
    render({ screen: 'global', section: 'canvas' })
    const back = [...document.querySelectorAll<HTMLButtonElement>('.settings-section-intro button')]
      .find((b) => b.textContent?.includes('Workspace Configuration (Beta)'))!
    act(() => back.click())
    expect(openSettings).toHaveBeenCalledWith({
      screen: 'workspace', workspaceId: 'B', section: 'appearance', anchor: undefined,
    })
  } finally {
    useUIStore.setState({ openSettings: previousOpen })
  }
  render({ screen: 'workspace', workspaceId: 'B' })
  expect(close).not.toHaveBeenCalled()
  act(() => useAppStore.setState({ workspaces: [fixtures.workspace] as never }))
  expect(close).toHaveBeenCalled()
})

it('phase17 dialog shell: the Appearance intro says new workspaces start with grid lines', () => {
  fixtures.snapshot = { editable: true }
  render({ screen: 'workspace', workspaceId: 'ws', section: 'appearance' })
  expect(document.querySelector('.settings-section-intro')?.textContent).toBe(
    'Choose the background for every canvas in this workspace. New workspaces start with grid lines.',
  )
})

it('keeps Voice, search results and workspace sections in flow with canvas styles loaded', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync(resolve(__dirname, '../canvas/sections.css'), 'utf8')
  document.head.append(style)
  try {
    render({ screen: 'global', section: 'voice' })
    const section = (id: string) => document.querySelector(`.settings-content [data-section-id="${id}"]`)!
    expect(getComputedStyle(section('voice')).position).not.toBe('absolute')
    fill('workspace')
    const results = document.querySelectorAll('.settings-content [data-settings-results]')
    expect(results.length).toBeGreaterThan(1)
    for (const result of results) expect(getComputedStyle(result).position).not.toBe('absolute')
    render({ screen: 'workspace', workspaceId: 'ws', section: 'about' })
    expect(getComputedStyle(section('about')).position).not.toBe('absolute')
  } finally {
    style.remove()
  }
})
