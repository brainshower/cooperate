// Test Plans: cooperate-rename §4.1.13, toolbar-and-sidebar §4.2.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi, test } from 'vitest'
import fs from 'node:fs'
import { applyBrandTokens, BRAND } from '../../shared/brand'
import { swappedBrandModule, swappedApplyBrandTokens, SWAPPED_BRAND, SWAPPED_PINNED } from '../../test/brandSwap'
import { BUILT_IN_THEMES } from '../../shared/themes'
import { useSettingsStore } from '../stores/settingsStore'
vi.mock('./SizeAndTextSettings',()=>({SizeAndTextSettings:()=>null}))
import { AppearanceSettings } from './AppearanceSettings'
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
test('phase17 T-I-028 imports both valid files and reports one invalid file with a single final period',async()=>{
 const previous=useSettingsStore.getState()
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 Object.assign(window,{electronAPI:{settingsSet:vi.fn(async()=>{})}})
 let changed:unknown
 const click=vi.spyOn(HTMLInputElement.prototype,'click').mockImplementation(function(this: HTMLInputElement){
  Object.defineProperty(this,'files',{value:[
   {name:'first.json',text:async()=>JSON.stringify({...BUILT_IN_THEMES[0],id:'imported-first',name:'Imported first'})},
   {name:'broken.json',text:async()=>'null'},
   {name:'second.json',text:async()=>JSON.stringify({...BUILT_IN_THEMES[0],id:'imported-second',name:'Imported second'})},
  ]})
  changed=this.onchange?.call(this,new Event('change'))
 })
 try{
  act(()=>{useSettingsStore.setState({customThemes:[]});root.render(<AppearanceSettings/>)})
  await act(async()=>{[...host.querySelectorAll('button')].find(button=>button.textContent==='Import…')!.click();await changed})
  expect(useSettingsStore.getState().customThemes.map(theme=>theme.id)).toStrictEqual(['imported-first','imported-second'])
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't import broken.json: Theme must be a JSON object.")
 }finally{act(()=>root.unmount());host.remove();click.mockRestore();useSettingsStore.setState(previous)}
})

test('phase17 T-I-025 theme menus use Export and custom Remove while confirmation keeps Remove theme',async()=>{
 const previous=useSettingsStore.getState()
 const custom={...BUILT_IN_THEMES[0],id:'custom-menu',name:'Menu fixture',builtIn:false}
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 Object.assign(window,{electronAPI:{settingsSet:vi.fn(async()=>{})}})
 try{
  act(()=>{useSettingsStore.setState({customThemes:[custom]});root.render(<AppearanceSettings/>)})
  const menus=[...host.querySelectorAll<HTMLButtonElement>('.settings-theme-grid button[aria-label]')]
  act(()=>menus[0].click())
  expect([...document.querySelectorAll('[role="menuitem"]')].map(el=>el.textContent)).toStrictEqual(['Export'])
  act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  act(()=>menus.find(el=>el.getAttribute('aria-label')?.includes('Menu fixture'))!.click())
  expect([...document.querySelectorAll('[role="menuitem"]')].map(el=>el.textContent)).toStrictEqual(['Export','Remove'])
  act(()=>[...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el=>el.textContent==='Remove')!.click())
  expect(document.querySelector('[data-confirm-dialog]')?.textContent).toContain('Remove theme')
 }finally{act(()=>root.unmount());host.remove();useSettingsStore.setState(previous)}
})

const removable = { ...BUILT_IN_THEMES[0], id: 'custom-remove', name: 'Removable', builtIn: false }
type ThemeSlots = { activeThemeId: string; systemDarkThemeId: string; systemLightThemeId: string }
const neutralSlots: ThemeSlots = {
  activeThemeId: 'cooperate-light',
  systemDarkThemeId: 'cooperate-dark',
  systemLightThemeId: 'cooperate-light',
}

/** Renders Appearance with one custom theme and opens its D-6 confirmation from the ⋯ menu. */
function openRemoveDialog(slots: ThemeSlots) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  act(() => {
    useSettingsStore.setState({ customThemes: [removable], ...slots })
    root.render(<AppearanceSettings />)
  })
  const menus = host.querySelectorAll<HTMLButtonElement>('.settings-theme-grid button[aria-label]')
  const menu = [...menus].find((el) => el.getAttribute('aria-label')?.includes('Removable'))!
  act(() => menu.click())
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  act(() => items.find((el) => el.textContent === 'Remove')!.click())
  const dialog = document.querySelector<HTMLElement>('[data-confirm-dialog]')!
  const button = (label: string) =>
    [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!
  const cleanup = () => {
    act(() => root.unmount())
    host.remove()
  }
  return { dialog, button, cleanup }
}

const body = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('p')].map((paragraph) => paragraph.textContent)
const removeBody =
  'The theme is removed from CoOperate. You can import it again later if you still have the file.'

test.each([
  ['active', { ...neutralSlots, activeThemeId: 'custom-remove' }, 'CoOperate switches to System.'],
  [
    "System's dark slot",
    { ...neutralSlots, activeThemeId: 'system', systemDarkThemeId: 'custom-remove' },
    'System will use CoOperate Dark in dark mode.',
  ],
  [
    "System's light slot",
    { ...neutralSlots, activeThemeId: 'system', systemLightThemeId: 'custom-remove' },
    'System will use CoOperate Light in light mode.',
  ],
  ['unused', neutralSlots, null],
] as const)('phase17 T-I-026 D-6 body for a %s theme, with Cancel focused', (_, slots, extra) => {
  const previous = useSettingsStore.getState()
  const { dialog, button, cleanup } = openRemoveDialog(slots)
  try {
    expect(dialog.querySelector('h3')?.textContent).toBe('Remove “Removable”?')
    expect(body(dialog)).toStrictEqual(extra ? [removeBody, extra] : [removeBody])
    expect([...dialog.querySelectorAll('button')].map((b) => b.textContent)).toStrictEqual([
      'Cancel',
      'Remove theme',
    ])
    expect(document.activeElement).toBe(button('Cancel'))
  } finally {
    cleanup()
    useSettingsStore.setState(previous)
  }
})

test.each([
  [
    'active',
    { ...neutralSlots, activeThemeId: 'custom-remove' },
    { ...neutralSlots, activeThemeId: 'system' },
  ],
  [
    "System's dark slot",
    { ...neutralSlots, activeThemeId: 'system', systemDarkThemeId: 'custom-remove' },
    { ...neutralSlots, activeThemeId: 'system', systemDarkThemeId: 'cooperate-dark' },
  ],
  [
    "System's light slot",
    { ...neutralSlots, activeThemeId: 'system', systemLightThemeId: 'custom-remove' },
    { ...neutralSlots, activeThemeId: 'system', systemLightThemeId: 'cooperate-light' },
  ],
] as const)(
  'phase17 T-I-027 confirming removes a %s theme and falls back; Cancel keeps it',
  (_case, slots, fallback) => {
    const previous = useSettingsStore.getState()
    const slotsOf = () => {
      const { activeThemeId, systemDarkThemeId, systemLightThemeId } = useSettingsStore.getState()
      return { activeThemeId, systemDarkThemeId, systemLightThemeId }
    }
    const cancelled = openRemoveDialog(slots)
    try {
      act(() => cancelled.button('Cancel').click())
      expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
      expect(useSettingsStore.getState().customThemes.map((theme) => theme.id)).toStrictEqual([
        'custom-remove',
      ])
      expect(slotsOf()).toStrictEqual(slots)
    } finally {
      cancelled.cleanup()
    }
    const confirmed = openRemoveDialog(slots)
    try {
      act(() => confirmed.button('Remove theme').click())
      expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
      expect(useSettingsStore.getState().customThemes).toStrictEqual([])
      expect(slotsOf()).toStrictEqual(fallback)
    } finally {
      confirmed.cleanup()
      useSettingsStore.setState(previous)
    }
  }
)

test('phase17 T-I-025 removes an unselected theme, opens the theme guide and bounds Sidebar opacity', () => {
  const previous = useSettingsStore.getState()
  const { button, cleanup } = openRemoveDialog(neutralSlots)
  try {
    act(() => button('Remove theme').click())
    expect(useSettingsStore.getState().customThemes).toStrictEqual([])
    const { activeThemeId, systemDarkThemeId, systemLightThemeId } = useSettingsStore.getState()
    expect({ activeThemeId, systemDarkThemeId, systemLightThemeId }).toStrictEqual(neutralSlots)
  } finally {
    cleanup()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const openExternalUrl = vi.fn(async () => {})
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}), openExternalUrl } })
  try {
    act(() => {
      useSettingsStore.setState({ customThemes: [] })
      root.render(<AppearanceSettings />)
    })
    const create = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Create your own')
    act(() => create!.click())
    // T-U-20.1.27: the link's skill-folder token is filled before it is opened.
    expect(openExternalUrl).toHaveBeenCalledWith(applyBrandTokens(BRAND.links.themeGuide))
    expect(applyBrandTokens(BRAND.links.themeGuide)).not.toContain('{{')
    expect(host.querySelector('[data-anchor="sidebar-opacity"]')).toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
    useSettingsStore.setState(previous)
  }
})

test('phase17 T-I-029 confirming D-6 after another window removed the theme closes quietly', () => {
  const previous = useSettingsStore.getState()
  const slots = { ...neutralSlots, activeThemeId: 'custom-remove' }
  const { button, cleanup } = openRemoveDialog(slots)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const settingsSet = vi.mocked(window.electronAPI.settingsSet)
    // Another window removed the theme and picked a different one; the broadcast lands here.
    act(() => useSettingsStore.setState({ customThemes: [], activeThemeId: 'cooperate-dark' }))
    settingsSet.mockClear()
    act(() => button('Remove theme').click())
    expect(document.querySelector('[data-confirm-dialog]')).toBeNull()
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(settingsSet).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().activeThemeId).toBe('cooperate-dark')
    expect(errors).not.toHaveBeenCalled()
  } finally {
    errors.mockRestore()
    cleanup()
    useSettingsStore.setState(previous)
  }
})

test('phase17 T-I-025 System selected shows Light and Dark appearance as plain rows and marks its card by ring only', () => {
  const previous = useSettingsStore.getState()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  try {
    act(() => {
      useSettingsStore.setState({ customThemes: [], activeThemeId: 'system' })
      root.render(<AppearanceSettings />)
    })
    for (const [anchor, text] of [
      ['light-appearance', 'The theme used when your system uses a light appearance.'],
      ['dark-appearance', 'The theme used when your system uses a dark appearance.'],
    ]) {
      const row = host.querySelector(`.settings-row[data-anchor="${anchor}"]`)!
      expect(row.textContent).toContain(text)
      expect(row.parentElement!.classList.contains('border')).toBe(false)
    }
    const selected = host.querySelector('.settings-theme-grid [aria-pressed="true"]')!
    expect(selected.className).toContain('shadow-[0_0_0_1px_var(--focus-blue)]')
    expect(selected.querySelector('svg')).toBeNull()
    act(() => useSettingsStore.setState({ activeThemeId: BUILT_IN_THEMES[0].id }))
    expect(host.querySelector('[data-anchor="light-appearance"]')).toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
    useSettingsStore.setState(previous)
  }
})

/** Appearance loaded with the registry swapped (Phase 20 Test Plan §1.2), and its own settings store. */
async function swappedAppearance() {
  vi.resetModules()
  vi.doMock('../../shared/brand', () => swappedBrandModule())
  const [{ AppearanceSettings: Swapped }, { useSettingsStore: store }] = await Promise.all([import('./AppearanceSettings'), import('../stores/settingsStore')])
  return { Swapped, store }
}

function unswap() {
  vi.doUnmock('../../shared/brand')
  vi.resetModules()
}

/** Export a theme from its ⋯ menu and return the file name the download was given. */
function exportedFileName(host: HTMLElement, themeName: string): string {
  const names: string[] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  const createObjectURL = vi.fn(() => 'blob:theme')
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
  try {
    const menu = [...host.querySelectorAll<HTMLButtonElement>('.settings-theme-grid button[aria-label]')].find(el => el.getAttribute('aria-label')?.includes(themeName))!
    act(() => menu.click())
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === 'Export')!.click())
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  } finally {
    click.mockRestore()
  }
  return names[0]
}

test('T-U-20.1.27 export downloads <id>.<themeFileSuffix>.json', async () => {
  const custom = { ...BUILT_IN_THEMES[0], id: 'custom-export', name: 'Export fixture', builtIn: false }
  const host = document.createElement('div'); document.body.append(host)
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  const { Swapped, store } = await swappedAppearance()
  const previous = store.getState()
  const root = createRoot(host)
  try {
    act(() => { store.setState({ customThemes: [custom] }); root.render(<Swapped />) })
    const name = exportedFileName(host, 'Export fixture')
    expect(name).toBe(`custom-export.${SWAPPED_PINNED.themeFileSuffix}.json`)
    expect(name).not.toContain('cooperate-theme')
  } finally {
    act(() => root.unmount()); host.remove(); store.setState(previous); unswap()
  }
})

test('T-U-20.1.27 with the registry as shipped, export uses its suffix', () => {
  const previous = useSettingsStore.getState()
  const custom = { ...BUILT_IN_THEMES[0], id: 'custom-export', name: 'Export fixture', builtIn: false }
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  try {
    act(() => { useSettingsStore.setState({ customThemes: [custom] }); root.render(<AppearanceSettings />) })
    expect(exportedFileName(host, 'Export fixture')).toBe(`custom-export.${BRAND.pinned.themeFileSuffix}.json`)
  } finally {
    act(() => root.unmount()); host.remove(); useSettingsStore.setState(previous)
  }
})

test('T-U-20.1.27 under a registry swap, an old *.cooperate-theme.json export still imports and an unreadable one is reported', async () => {
  const example = applyBrandTokens(fs.readFileSync('resources/skills/cooperate-theme/examples/midnight-ember.cooperate-theme.json', 'utf8'))
  const host = document.createElement('div'); document.body.append(host)
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  const { Swapped, store } = await swappedAppearance()
  const previous = store.getState()
  const root = createRoot(host)
  let changed: unknown
  const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { value: [
      { name: 'midnight-ember.cooperate-theme.json', text: async () => example },
      { name: 'broken.cooperate-theme.json', text: async () => '{ not json' },
    ] })
    changed = this.onchange?.call(this, new Event('change'))
  })
  try {
    act(() => { store.setState({ customThemes: [] }); root.render(<Swapped />) })
    const input = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Import…')!
    await act(async () => { input().click(); await changed })
    expect(store.getState().customThemes.map(theme => theme.id)).toStrictEqual(['midnight-ember'])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't import broken.cooperate-theme.json")
  } finally {
    act(() => root.unmount()); host.remove(); click.mockRestore(); store.setState(previous); unswap()
  }
})

test('T-U-20.1.27 under a registry swap, the theme guide opened is the link filled from that registry', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const openExternalUrl = vi.fn(async (_url: string) => {})
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}), openExternalUrl } })
  const { Swapped, store } = await swappedAppearance()
  const previous = store.getState()
  const root = createRoot(host)
  try {
    act(() => { store.setState({ customThemes: [] }); root.render(<Swapped />) })
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Create your own')!.click())
    const opened = openExternalUrl.mock.calls[0][0]
    expect(opened).toBe(swappedApplyBrandTokens(SWAPPED_BRAND.links.themeGuide))
    expect(opened).toContain(`/skills/${SWAPPED_PINNED.skillPrefix}theme/`)
    expect(opened).not.toContain('{{')
  } finally {
    act(() => root.unmount()); host.remove(); store.setState(previous); unswap()
  }
})

test('T-U-024 a Layout group after Theme holds the Toolbar position row, which reflects and sets the setting', () => {
  const previous = useSettingsStore.getState()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const settingsSet = vi.fn(async () => {})
  Object.assign(window, { electronAPI: { settingsSet } })
  try {
    act(() => {
      useSettingsStore.setState({ customThemes: [], toolbarPosition: 'bottom' })
      root.render(<AppearanceSettings />)
    })
    const headings = [...host.querySelectorAll('h4.settings-subheading')].map((h) => h.textContent)
    expect(headings.indexOf('Layout')).toBe(headings.indexOf('Theme') + 1)
    const layout = host.querySelector('section[data-anchor="layout"]')!
    const row = layout.querySelector('.settings-row[data-anchor="toolbar-position"]')!
    expect(row.textContent).toContain('Toolbar position')
    expect(row.textContent).toContain(
      "Where the toolbar's buttons sit: the canvas tools, new windows, Voice and zoom. Bottom of canvas floats the bar over the canvas. Right sidebar puts the same buttons in a column at the right edge, so the bar never covers your windows. Hide that sidebar when you don't need it. Applies to every workspace."
    )
    const group = row.querySelector('[role="radiogroup"]')!
    expect(group.getAttribute('aria-label')).toBe('Toolbar position')
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(radios.map((r) => [r.textContent, r.getAttribute('aria-checked')])).toStrictEqual([
      ['Bottom of canvas', 'true'],
      ['Right sidebar', 'false'],
    ])
    act(() => radios[1].click())
    expect(useSettingsStore.getState().toolbarPosition).toBe('right')
    expect(settingsSet).toHaveBeenCalledWith('toolbarPosition', 'right')
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toStrictEqual(['false', 'true'])
  } finally {
    act(() => root.unmount())
    host.remove()
    useSettingsStore.setState(previous, true)
  }
})
