import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { resolveWorkspaceConfig, type WorkspaceAboutSnapshot } from '../../shared/workspaceConfig'
const fixture = vi.hoisted(() => ({ listener: undefined as ((event: { workspaceId: string; value: WorkspaceAboutSnapshot }) => void) | undefined, load: vi.fn(), save: vi.fn(), select: vi.fn(), rename: vi.fn(), open: vi.fn(()=>'description-panel') }))
vi.mock('../stores/appStore', () => { const state={workspaces:[{id:'ws',name:'Project',rootPath:'/repo'}], selectWorkspace:fixture.select,renamePanelByUser:fixture.rename};return {useAppStore:Object.assign((select:(state:unknown)=>unknown)=>select(state),{getState:()=>state})} })
vi.mock('../stores/workspaceConfigStore', () => ({ useWorkspaceConfig: () => resolveWorkspaceConfig({ version: 1 }), useWorkspaceConfigStore: (select: (state: unknown) => unknown) => select({ change: vi.fn(), failures: {} }) }))
vi.mock('../lib/fs/fileRouting', () => ({ openFileAsPanel: fixture.open }))
vi.mock('./SkillsSettings', () => ({ SkillsSettings: () => null }))
import { WorkspaceSettings } from './WorkspaceSettings'
import { useUIStore } from '../stores/uiStore'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  fixture.select.mockReset().mockResolvedValue(undefined);fixture.rename.mockReset();fixture.open.mockClear()
  fixture.load.mockReset(); fixture.save.mockReset().mockResolvedValue({ ok: true })
  Object.assign(window, { electronAPI: { workspaceAboutOpen:vi.fn(async(_id:string,file?:string)=>file??'/repo/.cooperate/agent/AGENTS.md'), workspaceAboutGet: fixture.load, workspaceAboutSet: fixture.save, onWorkspaceAboutChanged: (listener: typeof fixture.listener) => { fixture.listener = listener; return () => { fixture.listener = undefined } } } })
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test('keeps a newer outside-edit notification when the initial read finishes later', async () => {
  let resolve!: (value: WorkspaceAboutSnapshot) => void
  fixture.load.mockReturnValue(new Promise<WorkspaceAboutSnapshot>(done => { resolve = done }))
  await act(async () => root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
  await act(async () => fixture.listener!({ workspaceId: 'ws', value: { text: 'New outside edit', also: [] } }))
  await act(async () => resolve({ text: 'Older read', also: [] }))
  expect(host.querySelector('textarea')!.value).toBe('New outside edit')
})
test('phase17 T-I-070 keeps dirty typing during an outside edit and flushes it when the section closes', async () => {
  fixture.load.mockResolvedValue({ text: 'Original', also: [] })
  await act(async () => root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
  const field = host.querySelector('textarea')!
  act(() => field.focus())
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'My draft')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => fixture.listener!({ workspaceId: 'ws', value: { text: 'Outside edit', also: [] } }))
  expect(field.value).toBe('My draft')
  act(() => root.render(null))
  expect(fixture.save).toHaveBeenCalledWith('ws', 'My draft')
})

function type(value:string){const field=host.querySelector('textarea')!;act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}))})}
test('phase17 T-I-069 debounces a description for 500ms and shows Saved for two seconds',async()=>{
  vi.useFakeTimers()
  try{
    fixture.load.mockResolvedValue({text:'',also:[]})
    await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
    type('New description')
    await act(async()=>vi.advanceTimersByTimeAsync(499));expect(fixture.save).not.toHaveBeenCalled()
    await act(async()=>vi.advanceTimersByTimeAsync(1));expect(fixture.save).toHaveBeenCalledExactlyOnceWith('ws','New description')
    expect([...host.querySelectorAll('span')].some(el=>el.textContent==='Saved')).toBe(true)
    await act(async()=>vi.advanceTimersByTimeAsync(2000));expect([...host.querySelectorAll('span')].some(el=>el.textContent==='Saved')).toBe(false)
  }finally{vi.useRealTimers()}
})
test('phase17 T-I-070 shows the long-description line only over 8000 characters',async()=>{
  fixture.load.mockResolvedValue({text:'',also:[]})
  await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
  type('a'.repeat(8000));expect(host.textContent).not.toContain('This is long.')
  type('a'.repeat(8001));expect(host.textContent).toContain('This is long.')
})
test('phase17 T-I-070 identifies the override before the editable description and lists effective files',async()=>{
  fixture.load.mockResolvedValue({text:'About',override:'/repo/.cooperate/agent/AGENTS.override.md',also:['/repo/AGENTS.md','/fixture/remote-account/projects/CLAUDE.md','/fixture/remote-account/AGENTS.md'],home:'/fixture/remote-account'})
  await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
  expect(host.textContent).toContain("The agent isn't reading this description.")
  expect(host.textContent).toContain('Also in effect')
  expect(host.textContent).toContain('CLAUDE.md')
  expect(host.textContent).toContain('~/projects')
  expect(host.textContent).toContain('~ · your home folder, so it applies to every workspace inside it')
  expect(host.querySelector('code')?.textContent).toBe('.cooperate/agent/AGENTS.override.md')
  const warning=[...host.querySelectorAll('div')].find(el=>el.textContent?.startsWith("The agent isn't reading this description.")&&el.querySelector('button'))!
  expect(warning.compareDocumentPosition(host.querySelector('textarea')!)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(warning.querySelector('button')?.textContent).toBe('Open that file')
})

test.each([false,true])('phase17 T-I-070 accepts an outside edit when clean, focused=%s',async focused=>{
 fixture.load.mockResolvedValue({text:'Original',also:[]})
 await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
 const field=host.querySelector('textarea')!
 if(focused)act(()=>field.focus())
 await act(async()=>fixture.listener!({workspaceId:'ws',value:{text:'Outside edit',also:[]}}))
 expect(field.value).toBe('Outside edit')
 expect(fixture.save).not.toHaveBeenCalled()
})
test('phase17 T-I-069 puts Open before the box and opens the ensured file after closing settings',async()=>{
 fixture.load.mockResolvedValue({text:'',also:[]})
 await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
 const button=host.querySelector('button')!
 expect(button.textContent).toBe('Open in editor')
 const label=host.querySelector('label')!
 expect(label.textContent).toBe('Description')
 expect(label.htmlFor).toBe(host.querySelector('textarea')!.id)
 expect(button.compareDocumentPosition(host.querySelector('textarea')!)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
 useUIStore.setState({showSettings:true,settingsTarget:{screen:'workspace',workspaceId:'ws',section:'about'}})
 await act(async()=>button.click())
 expect(window.electronAPI.workspaceAboutOpen).toHaveBeenCalledWith('ws')
 expect(fixture.open).toHaveBeenCalledWith('ws','/repo/.cooperate/agent/AGENTS.md')
 // The file is created first, the workspace selected and the dialog closed, then the panel opens.
 const opened=fixture.open.mock.invocationCallOrder[0]
 expect(vi.mocked(window.electronAPI.workspaceAboutOpen).mock.invocationCallOrder[0]).toBeLessThan(opened)
 expect(fixture.select.mock.invocationCallOrder[0]).toBeLessThan(opened)
 expect(useUIStore.getState().showSettings).toBe(false)
 type('Temporary')
 type('')
 act(()=>root.render(null))
 expect(fixture.save).toHaveBeenCalledWith('ws','')
})
test('phase17 T-I-071 names the description panel and leaves a project AGENTS.md title alone',async()=>{
 fixture.load.mockResolvedValue({text:'About',also:['/repo/AGENTS.md']})
 await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
 const buttons=[...host.querySelectorAll('button')]
 await act(async()=>buttons[0].click())
 expect(fixture.rename).toHaveBeenCalledWith('ws','description-panel','About this workspace · Project')
 fixture.rename.mockClear()
 await act(async()=>buttons.at(-1)!.click())
 expect(fixture.open).toHaveBeenLastCalledWith('ws','/repo/AGENTS.md')
 expect(fixture.rename).not.toHaveBeenCalled()
})

test('phase17 T-I-072 displays decoded home-relative places for remote instructions',async()=>{
 fixture.load.mockResolvedValue({text:'',also:['cooperate-runtime://server/home/user/Projects%20Here/AGENTS.md','cooperate-runtime://server/home/user/AGENTS.md'],home:'cooperate-runtime://server/home/user'})
 await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
 expect(host.textContent).toContain('~/Projects Here')
 expect(host.textContent).toContain('~ · your home folder')
 expect(host.textContent).not.toContain('cooperate-runtime://')
})

const ABOUT_FOOTER_START =
  "Only the agent reads this. Agent tools you run in terminals, like Claude Code or Codex, don't. "
const ABOUT_FOOTER_END = 'You can use Markdown.'
test.each([
  [true, `${ABOUT_FOOTER_START}Saved in .cooperate/agent/AGENTS.md, which git ignores. ${ABOUT_FOOTER_END}`],
  [false, `${ABOUT_FOOTER_START}Saved in .cooperate/agent/AGENTS.md. ${ABOUT_FOOTER_END}`],
])('phase17 T-I-069 shows the example prompts, long line and footer, git folder=%s', async (
  hasRepo,
  footer,
) => {
  fixture.load.mockResolvedValue({ text: '', also: [] })
  await act(async () =>
    root.render(<WorkspaceSettings workspaceId="ws" section="about" hasRepo={hasRepo} />),
  )
  expect(host.querySelector('textarea')!.placeholder).toBe(
    'What is this workspace for?\nWhat are you working on right now?\n' +
      'Anything the AI should always keep in mind?',
  )
  const paragraph = (start: string) =>
    [...host.querySelectorAll('p')].find((p) => p.textContent?.startsWith(start))
  expect(paragraph('Only the agent reads this.')?.textContent).toBe(footer)
  expect(host.textContent?.includes('which git ignores')).toBe(hasRepo)
  type('a'.repeat(8001))
  expect(paragraph('This is long.')?.textContent).toBe(
    'This is long. The agent includes all of it with every request.',
  )
})
test('the override warning leads with a bold sentence and keeps "Open that file" as its trailing action',async()=>{
  fixture.load.mockResolvedValue({text:'About',override:'/repo/.cooperate/agent/AGENTS.override.md',also:[]})
  await act(async()=>root.render(<WorkspaceSettings workspaceId="ws" section="about" />))
  const notice=host.querySelector('.settings-notice')!
  expect(notice.querySelector('strong')?.textContent).toBe("The agent isn't reading this description.")
  const action=[...notice.children].at(-1)!
  expect(action.tagName).toBe('BUTTON')
  expect(action.textContent).toBe('Open that file')
  expect(notice.querySelector('.flex-1')?.querySelector('button')).toBeNull()
})
