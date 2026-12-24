// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { FontPicker } from './FontPicker'
import { HostWindowContext } from '../lib/hostWindow'
import { resolveEditorFontFamily } from '../lib/editorFont'
import { resolveTerminalFontFamily } from '../lib/terminal/terminalSettings'
vi.mock(import('../lib/platform'),()=>({IS_MAC:true}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
beforeEach(() => {
  Object.assign(window, { electronAPI: { installedFonts: vi.fn(async () => ['Mono', 'Proportional', 'Symbols', 'Unresolved']) } })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font:'', measureText(this: { font:string }, text: string) {
    // 'Symbols' matches on i and W only, like a symbol font that passes a two-glyph test.
    const width=this.font.includes('Proportional') ? (text[0] === 'i' ? 20 : 60)
      : this.font.includes('Symbols') ? (text[0] === 'm' ? 55 : 40)
        : this.font.includes('Unresolved') && this.font.endsWith('serif') ? 70 : 40
    return { width }
  } } as never)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render(value='Missing',onChange=vi.fn()) { await act(async()=>root.render(<FontPicker value={value} onChange={onChange} label="Editor font"/>));return onChange }
function open(doc=document) { act(()=>host.querySelector('button')!.click());return doc.querySelector<HTMLElement>('[role="menu"]')! }
const items=(menu:HTMLElement)=>[...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
test('phase17 T-I-166 read list marks a missing font, offers Default/monospaced/Other and excludes proportional or unresolved families',async()=>{
  await render()
  expect(host.textContent).toContain('Missing (not installed)')
  const menu=open()
  expect(menu.parentElement).toBe(document.body)
  expect(items(menu).map(n=>n.textContent)).toStrictEqual(['Default (Menlo)','Mono','Missing (not installed)','Other font installed on this Mac…'])
  expect(menu.textContent).not.toContain('Proportional');expect(menu.textContent).not.toContain('Unresolved')
  expect(menu.textContent).not.toContain('Symbols')
  expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(2)
  expect(items(menu)[1].style.fontFamily).toBe('"Mono"')
  expect(items(menu)[2].getAttribute('aria-checked')).toBe('true')
})
test('phase17 pending list keeps the saved name plain and a disabled Looking for installed fonts row',async()=>{
  vi.mocked(window.electronAPI.installedFonts).mockReturnValue(new Promise(()=>{}))
  await render();const menu=open()
  expect(host.textContent).toContain('Missing');expect(host.textContent).not.toContain('not installed')
  const loading=menu.querySelector<HTMLButtonElement>('[role="menuitem"]')!
  expect(loading.textContent).toBe('Looking for installed fonts…');expect(loading.disabled).toBe(true)
})
test.each(['null','rejected'] as const)('phase17 T-I-166 failed %s list never marks a saved family missing and still offers Default and Other',async failure=>{
  if(failure==='null')vi.mocked(window.electronAPI.installedFonts).mockResolvedValue(null)
  else vi.mocked(window.electronAPI.installedFonts).mockRejectedValue(new Error('Cannot enumerate'))
  await render();const menu=open()
  expect(host.textContent).toBe('Missing')
  expect(items(menu).map(n=>n.textContent)).toStrictEqual(['Default (Menlo)','Missing','Other font installed on this Mac…'])
  expect(menu.textContent).not.toContain('Looking for');expect(menu.textContent).not.toContain('not installed')
})
test('phase17 Chromium local fonts are preferred, deduplicated and never call the IPC fallback on success',async()=>{
  const query=vi.fn(async()=>[{family:'Mono'},{family:'Mono'},{family:'Proportional'}])
  vi.stubGlobal('queryLocalFonts',query)
  await render('Mono')
  expect(query).toHaveBeenCalledExactlyOnceWith();expect(window.electronAPI.installedFonts).not.toHaveBeenCalled()
  expect(items(open()).filter(n=>n.textContent==='Mono')).toHaveLength(1)
})
test('phase17 a denied Chromium query falls back to IPC without a false missing mark',async()=>{
  vi.stubGlobal('queryLocalFonts',vi.fn(async()=>{throw new Error('Permission denied')}))
  await render('Mono');expect(window.electronAPI.installedFonts).toHaveBeenCalledExactlyOnceWith()
  expect(host.textContent).toBe('Mono')
})
test('phase17 T-I-166 an empty Chromium list falls back to IPC',async()=>{
  vi.stubGlobal('queryLocalFonts',vi.fn(async()=>[]))
  await render('Mono');expect(window.electronAPI.installedFonts).toHaveBeenCalledExactlyOnceWith()
  expect(host.textContent).toBe('Mono')
})
test('phase17 T-I-166 an empty list from both sources never marks a saved family missing',async()=>{
  vi.stubGlobal('queryLocalFonts',vi.fn(async()=>[]))
  vi.mocked(window.electronAPI.installedFonts).mockResolvedValue([])
  await render('Missing')
  expect(open().textContent).not.toContain('not installed')
})
test('phase17 T-I-166 unavailable measurement keeps only confirmed choices and Other instead of claiming all families are monospace',async()=>{
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
  await render('');expect(items(open()).map(n=>n.textContent)).toStrictEqual(['Default (Menlo)','Other font installed on this Mac…'])
})
test('phase17 keyboard navigation, typeahead, selection and Escape use the host document portal and return focus',async()=>{
  const iframe=document.createElement('iframe');document.body.append(iframe)
  const doc=iframe.contentDocument!,win=iframe.contentWindow!
  Object.assign(win,{electronAPI:window.electronAPI})
  await act(async()=>root.render(<HostWindowContext.Provider value={{win,doc}}><FontPicker value="Mono" onChange={vi.fn()} label="Editor font"/></HostWindowContext.Provider>))
  const menu=open(doc)
  expect(menu.parentElement).toBe(doc.body);expect(document.querySelector('[role="menu"]')).toBeNull()
  const press=(key:string)=>act(()=>win.dispatchEvent(new (win as Window & typeof globalThis).KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})))
  press('Home');expect(doc.activeElement).toBe(items(menu)[0])
  press('ArrowDown');expect(doc.activeElement).toBe(items(menu)[1])
  press('End');expect(doc.activeElement).toBe(items(menu).at(-1))
  press('m');expect(doc.activeElement).toBe(items(menu)[1])
  const outer=vi.fn();win.addEventListener('keydown',outer)
  press('Escape');expect(doc.querySelector('[role="menu"]')).toBeNull();expect(outer).not.toHaveBeenCalled()
  // The trigger remains in the owning React document; its focus returns there.
  expect(document.activeElement).toBe(host.querySelector('button'))
  win.removeEventListener('keydown',outer);iframe.remove()
})
test('phase17 T-I-166 Other entry focuses its field and commits trimmed family on blur and on dialog unmount',async()=>{
  const onChange=await render('Mono')
  let menu=open();act(()=>items(menu).at(-1)!.click())
  const input=host.querySelector('input')!
  expect(document.activeElement).toBe(input)
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
  act(()=>{setter.call(input,'  My installed font  ');input.dispatchEvent(new Event('input',{bubbles:true}))})
  act(()=>input.blur());expect(onChange).toHaveBeenLastCalledWith('My installed font')
  menu=open();act(()=>items(menu).at(-1)!.click())
  const second=host.querySelector('input')!
  act(()=>{setter.call(second,'  Another font  ');second.dispatchEvent(new Event('input',{bubbles:true}))})
  act(()=>root.render(null));expect(onChange).toHaveBeenLastCalledWith('Another font')
})
test('phase17 T-I-166 a chosen font that is not installed still renders with the Menlo default behind it',()=>{
  const fallback='Menlo, Monaco, "Courier New", monospace'
  expect(resolveEditorFontFamily('Missing')).toBe(`Missing, ${fallback}`)
  expect(resolveTerminalFontFamily('Missing')).toBe(`Missing, ${fallback}`)
  expect(resolveEditorFontFamily('')).toBe(fallback)
  expect(resolveTerminalFontFamily('')).toBe(fallback)
})
