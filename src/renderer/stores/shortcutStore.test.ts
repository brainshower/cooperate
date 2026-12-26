// Shortcut store — rebinding and persistence
// Test Plans: hotkey-review §4.1, fit-to-contents §1
// NO-TRACE: Existing store coverage predates the hotkey review.
import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, defaultShortcutFor, defaultShortcutsFor, detectShortcutPlatform, normaliseShortcutKey, storedShortcut } from '../../shared/types'

afterEach(() => vi.unstubAllGlobals())

async function loadStores() {
  vi.resetModules()
  const { useSettingsStore } = await import('./settingsStore')
  const shortcuts = await import('./shortcutStore')
  return { useSettingsStore, ...shortcuts }
}

function keyEvent(key: string, mods: Partial<{ meta: boolean; shift: boolean; alt: boolean; ctrl: boolean }> = {}) {
  return {
    key,
    metaKey: mods.meta ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    ctrlKey: mods.ctrl ?? false,
  } as KeyboardEvent
}

describe('shortcutStore', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('toggleTool defaults to Ctrl+Space, not Shift+Space (#371)', async () => {
    const { matchShortcutEvent } = await loadStores()
    expect(matchShortcutEvent(keyEvent(' ', { shift: true }))).toBeNull()
    expect(matchShortcutEvent(keyEvent(' ', { ctrl: true }))).toBe('toggleTool')
  })

  it.each([
    ['darwin', 'ArrowRight', 'ArrowLeft'],
    ['win32', 'ArrowRight', 'ArrowLeft'],
    ['linux', 'PageDown', 'PageUp'],
  ] as const)('%s nextCanvas / previousCanvas use platform navigation keys', async (platform, next, previous) => {
    vi.stubGlobal('location', { search: '?platform=' + platform })
    const primary = platform === 'darwin' ? { meta: true } : { ctrl: true }
    const { matchShortcutEvent } = await loadStores()
    expect(matchShortcutEvent(keyEvent(next, { ...primary, alt: true }))).toBe('nextCanvas')
    expect(matchShortcutEvent(keyEvent(previous, { ...primary, alt: true }))).toBe('previousCanvas')
    // Plain Cmd+Arrow stays panel navigation, not workspace switching.
    expect(matchShortcutEvent(keyEvent('ArrowRight', primary))).not.toBe('nextCanvas')
  })

  it.each(['darwin', 'linux', 'win32'] as const)('%s normalizes recorded arrow keys before matching custom workspace shortcuts', async platform => {
    vi.stubGlobal('location', { search: '?platform=' + platform })
    const primary = platform === 'darwin' ? { meta: true } : { ctrl: true }
    const { useSettingsStore, getResolvedShortcuts, matchShortcutEvent } = await loadStores()
    useSettingsStore.setState({
      customShortcuts: {
        nextCanvas: { ...storedShortcut(normaliseShortcutKey('ArrowRight'), { command: true, shift: true }), platform },
        previousCanvas: { ...storedShortcut(normaliseShortcutKey('ArrowLeft'), { command: true, shift: true }), platform },
      },
    })

    expect(getResolvedShortcuts().nextCanvas.key).toBe('→')
    expect(getResolvedShortcuts().previousCanvas.key).toBe('←')
    expect(matchShortcutEvent(keyEvent('ArrowRight', { ...primary, shift: true }))).toBe('nextCanvas')
    expect(matchShortcutEvent(keyEvent('ArrowLeft', { ...primary, shift: true }))).toBe('previousCanvas')
  })

  it('clearShortcut disables a binding so it never matches (#372)', async () => {
    const { clearShortcut, getResolvedShortcuts, matchShortcutEvent } = await loadStores()
    clearShortcut('toggleTool')
    expect(getResolvedShortcuts().toggleTool.key).toBe('')
    expect(matchShortcutEvent(keyEvent(' ', { ctrl: true }))).toBeNull()
  })

  it('restores the pointer zoom default when the saved owner of primary+3 is moved', async () => {
    const { useSettingsStore, setShortcut, getResolvedShortcuts } = await loadStores()
    useSettingsStore.setState({ customShortcuts: { autoLayout: storedShortcut('3', { command: true }) } })
    expect(getResolvedShortcuts().zoomToPointer.key).toBe('')
    expect(setShortcut('autoLayout', storedShortcut('3', { command: true, shift: true }))).toBe(true)
    expect(getResolvedShortcuts().zoomToPointer).toStrictEqual(storedShortcut('3', { command: true }))
  })

  it('T-U-037 saving a shortcut keeps a context override recorded on another platform, which still resolves there', async () => {
    const { useSettingsStore, setShortcut, clearShortcut, getResolvedShortcuts } = await loadStores()
    const { resolveShortcuts } = await import('../../shared/types')
    const here = detectShortcutPlatform()
    const there = here === 'darwin' ? 'linux' : 'darwin'
    const theirs = storedShortcut('k', { command: true, option: true })
    // A settings file carried from the other platform.
    useSettingsStore.setState({ customShortcuts: { contextReadout: { ...theirs, platform: there } } })
    expect(getResolvedShortcuts().contextReadout).toStrictEqual(defaultShortcutsFor(here).contextReadout)

    // Editing an unrelated shortcut here leaves it in place.
    setShortcut('newTerminal', storedShortcut('t', { command: true, shift: true }))
    expect(resolveShortcuts(useSettingsStore.getState().customShortcuts, there).contextReadout).toStrictEqual(theirs)
    // Rebinding the same action here: both platforms' overrides are kept, and
    // each resolves only its own.
    const mine = storedShortcut('y', { control: true, option: true })
    setShortcut('contextReadout', mine)
    const stored = useSettingsStore.getState().customShortcuts
    expect(resolveShortcuts(stored, here).contextReadout).toStrictEqual(mine)
    expect(resolveShortcuts(stored, there).contextReadout).toStrictEqual(theirs)
    expect(stored.contextReadout).toMatchObject({ ...mine, platform: here, foreign: { [there]: theirs } })
    // Clearing here is an override too; theirs still rides along.
    clearShortcut('contextReadout')
    expect(getResolvedShortcuts().contextReadout).toStrictEqual(storedShortcut(''))
    expect(resolveShortcuts(useSettingsStore.getState().customShortcuts, there).contextReadout).toStrictEqual(theirs)
    // Resetting here to the default removes only this platform's override.
    setShortcut('contextReadout',defaultShortcutFor('contextReadout',here))
    expect(getResolvedShortcuts().contextReadout).toStrictEqual(defaultShortcutsFor(here).contextReadout)
    expect(resolveShortcuts(useSettingsStore.getState().customShortcuts, there).contextReadout).toStrictEqual(theirs)
    expect(useSettingsStore.getState().customShortcuts.contextReadout).toMatchObject({ ...theirs, platform: there })
    expect(useSettingsStore.getState().customShortcuts.contextReadout).not.toHaveProperty('foreign')
  })

  it('persists only diffs from the defaults into settings (#372)', async () => {
    const { useSettingsStore, setShortcut, clearShortcut, resetAllShortcuts, getResolvedShortcuts } = await loadStores()

    setShortcut('newTerminal', storedShortcut('t', { command: true, shift: true }))
    clearShortcut('toggleTool')
    expect(useSettingsStore.getState().customShortcuts).toStrictEqual({
      newTerminal: storedShortcut('t', { command: true, shift: true }),
      toggleTool: storedShortcut(''),
    })

    setShortcut('newTerminal',defaultShortcutFor('newTerminal',detectShortcutPlatform()))
    expect(useSettingsStore.getState().customShortcuts).toStrictEqual({
      toggleTool: storedShortcut(''),
    })

    resetAllShortcuts()
    expect(useSettingsStore.getState().customShortcuts).toStrictEqual({})
    // Defaults are per platform since the Context Service (REQ-022): the two
    // context actions differ from the base table on macOS and Linux.
    expect(getResolvedShortcuts()).toStrictEqual(defaultShortcutsFor(detectShortcutPlatform()))
  })

  it('hydrates overrides from the settings store (settings.json reloads)', async () => {
    const { useSettingsStore, getResolvedShortcuts } = await loadStores()
    useSettingsStore.setState({
      customShortcuts: {
        toggleTool: storedShortcut(''),
        zoomIn: storedShortcut('=', { command: true, shift: true }),
      },
    })
    const shortcuts = getResolvedShortcuts()
    expect(shortcuts.toggleTool.key).toBe('')
    expect(shortcuts.zoomIn).toStrictEqual(storedShortcut('=', { command: true, shift: true }))
    // Untouched actions keep their defaults.
    expect(shortcuts.newTerminal).toStrictEqual(DEFAULT_SHORTCUTS.newTerminal)
  })

  it('ignores malformed hand-edited override entries', async () => {
    const { useSettingsStore, getResolvedShortcuts, matchShortcutEvent } = await loadStores()
    useSettingsStore.setState({
      customShortcuts: {
        toggleTool: { key: 42, command: 'yes' },
        notAnAction: storedShortcut('x', { command: true }),
      } as never,
    })
    const shortcuts = getResolvedShortcuts()
    expect(shortcuts.toggleTool).toStrictEqual(DEFAULT_SHORTCUTS.toggleTool)
    expect(matchShortcutEvent(keyEvent('x', { meta: true }))).toBeNull()
  })

  it('opens shortcut help with the platform primary modifier and honors rebinding', async () => {
    const { useSettingsStore, matchShortcutEvent } = await loadStores()
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'location')
    try {
      for (const [platform, mods] of [
        ['darwin', { meta: true, shift: true }],
        ['linux', { ctrl: true, shift: true }],
        ['win32', { ctrl: true, shift: true }],
      ] as const) {
        Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: `?platform=${platform}` } })
        useSettingsStore.setState({ customShortcuts: {} })
        expect(matchShortcutEvent(keyEvent('h', mods))).toBe('shortcutHelp')
        expect(matchShortcutEvent(keyEvent('h', { shift: true }))).not.toBe('shortcutHelp')
      }
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?platform=linux' } })
      useSettingsStore.setState({ customShortcuts: { shortcutHelp: storedShortcut('j', { command: true, shift: true }) } })
      expect(matchShortcutEvent(keyEvent('h', { ctrl: true, shift: true }))).not.toBe('shortcutHelp')
      expect(matchShortcutEvent(keyEvent('j', { ctrl: true, shift: true }))).toBe('shortcutHelp')
      useSettingsStore.setState({ customShortcuts: { shortcutHelp: storedShortcut('') } })
      expect(matchShortcutEvent(keyEvent('j', { ctrl: true, shift: true }))).toBeNull()
    } finally {
      if (previous) Object.defineProperty(globalThis, 'location', previous)
      else Reflect.deleteProperty(globalThis, 'location')
    }
  })
})

test('Phase 13 REQ-002: a physical Cmd+Shift+] (key }, code BracketRight) matches nextTab; Cmd+[ alone matches nothing', async () => {
  if (detectShortcutPlatform() !== 'darwin') return
  const { matchShortcutEvent } = await loadStores()
  const bracket = (key: string, code: string, mods: Partial<{ meta: boolean; shift: boolean }>) => ({ ...keyEvent(key, mods), code }) as KeyboardEvent
  expect(matchShortcutEvent(bracket('}', 'BracketRight', { meta: true, shift: true }))).toBe('nextTab')
  expect(matchShortcutEvent(bracket('{', 'BracketLeft', { meta: true, shift: true }))).toBe('previousTab')
  expect(matchShortcutEvent(bracket(']', 'BracketRight', { meta: true, shift: true }))).toBe('nextTab')
  expect(matchShortcutEvent(bracket('[', 'BracketLeft', { meta: true }))).toBeNull()
})

test.each([['}', 'BracketRight'], ['{', 'BracketLeft']])('T-U-002 renderer matches legacy %s override before tab defaults', async (key, code) => {
  const { useSettingsStore, matchShortcutEvent } = await loadStores()
  useSettingsStore.setState({ customShortcuts: { toggleMinimap: storedShortcut(key, { command: true, shift: true }) } })
  const event = { ...keyEvent(key, detectShortcutPlatform() === 'darwin' ? { meta: true, shift: true } : { ctrl: true, shift: true }), code } as KeyboardEvent
  expect(matchShortcutEvent(event)).toBe('toggleMinimap')
})


test('T-U-004 Show Related matches every modifier exactly', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?platform=darwin' } })
  try {
    const { matchShortcutEvent } = await loadStores()
    expect(matchShortcutEvent(keyEvent('r', { meta: true, ctrl: true }))).toBe('showRelated')
    expect(matchShortcutEvent(keyEvent('r', { meta: true, ctrl: true, shift: true }))).toBeNull()
    expect(matchShortcutEvent(keyEvent('r', { meta: true }))).toBeNull()
  } finally {
    if (previous) Object.defineProperty(globalThis, 'location', previous)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})


test('refuses a conflicting recording and moves every existing owner only after assignment', async () => {
  const { useSettingsStore, findShortcutConflict, setShortcut, assignShortcut, getResolvedShortcuts } = await loadStores()
  const chord = storedShortcut('9', { command: true, option: true })
  useSettingsStore.setState({ customShortcuts: { newTerminal: chord, newEditor: chord } })
  expect(findShortcutConflict('zoomIn', chord)).toBe('newTerminal')
  const before = useSettingsStore.getState().customShortcuts
  expect(setShortcut('zoomIn', chord)).toBe(false)
  expect(useSettingsStore.getState().customShortcuts).toBe(before)
  assignShortcut('zoomIn', chord)
  expect(getResolvedShortcuts().zoomIn).toStrictEqual(chord)
  expect(getResolvedShortcuts().newTerminal.key).toBe('')
  expect(getResolvedShortcuts().newEditor.key).toBe('')
})

test('compares Command and Control as the same effective primary modifier on Linux', async () => {
  const { useSettingsStore, findShortcutConflict } = await loadStores()
  useSettingsStore.setState({ customShortcuts: { newTerminal: storedShortcut('9', { command: true }) } })
  expect(findShortcutConflict('zoomIn', storedShortcut('9', { control: true }), 'linux')).toBe('newTerminal')
  expect(findShortcutConflict('zoomIn', storedShortcut('9', { control: true }), 'darwin')).toBeUndefined()
  expect(findShortcutConflict('zoomIn', storedShortcut(''), 'linux')).toBeUndefined()
})


test('interface size shortcuts match macOS Option-transformed physical key characters', async () => {
  vi.stubGlobal('location', { search: '?platform=darwin' })
  const { matchShortcutEvent } = await loadStores()
  for (const [key, code, expected] of [['≠','Equal','interfaceBigger'],['–','Minus','interfaceSmaller'],['º','Digit0','interfaceReset']] as const) {
    expect(matchShortcutEvent({ ...keyEvent(key,{meta:true,alt:true}),code } as KeyboardEvent)).toBe(expected)
  }
})

test.each(['win32', 'linux'] as const)(
  'phase17 interface size shortcuts match Shift-transformed physical keys on %s',
  async platform => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { search: '?platform=' + platform },
    })
    try {
      const { matchShortcutEvent } = await loadStores()
      const cases = [
        ['+', 'Equal', 'interfaceBigger'],
        ['_', 'Minus', 'interfaceSmaller'],
        [')', 'Digit0', 'interfaceReset'],
      ] as const
      for (const [key, code, expected] of cases) {
        const event = { ...keyEvent(key, { ctrl: true, shift: true }), code } as KeyboardEvent
        expect(matchShortcutEvent(event), key).toBe(expected)
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'location', previous)
      else Reflect.deleteProperty(globalThis, 'location')
    }
  },
)

test('phase17 an unmodified layout character on the minus key keeps its own meaning', async () => {
  const { matchShortcutEvent } = await loadStores()
  const event = { ...keyEvent('ß', { meta: true }), code: 'Minus' } as KeyboardEvent
  expect(matchShortcutEvent(event)).not.toBe('zoomOut')
  expect(matchShortcutEvent(event)).not.toBe('interfaceSmaller')
})

test.each(['darwin','win32','linux'] as const)('phase17 T-U-056 conflict finder covers every bound action on %s and assignment clears its owner',async platform=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'location')
 Object.defineProperty(globalThis,'location',{configurable:true,value:{search:'?platform='+platform}})
 try {
  const {useSettingsStore,findShortcutConflict,assignShortcut,getResolvedShortcuts}=await loadStores()
  const defaults=defaultShortcutsFor(platform)
  // The Interface size actions are bound on every platform, so the loop below checks them.
  for(const action of ['interfaceBigger','interfaceSmaller','interfaceReset'] as const){
   expect(defaults[action].key,action).not.toBe('')
  }
  for(const owner of SHORTCUT_ACTIONS){
   const chord=defaults[owner]
   const target=owner==='newBrowser'?'newTerminal':'newBrowser'
   if(!chord.key){expect(findShortcutConflict(target,chord,platform),owner).toBeUndefined();continue}
   useSettingsStore.setState({customShortcuts:{}})
   const found=findShortcutConflict(target,chord,platform)
   expect(found,owner).toBe(owner)
   const before=getResolvedShortcuts()
   assignShortcut(target,chord)
   const after=getResolvedShortcuts()
   expect(after[target],owner).toStrictEqual(chord)
   expect(after[found!].key,owner).toBe('')
   // An unrelated binding is never erased by this explicit move.
   for(const action of SHORTCUT_ACTIONS)if(action!==target&&action!==found&&before[action].key!==chord.key)expect(after[action],action).toStrictEqual(before[action])
  }
  useSettingsStore.setState({customShortcuts:{}})
  expect(findShortcutConflict('newBrowser',storedShortcut(''),platform)).toBeUndefined()
 } finally {
  if(previous)Object.defineProperty(globalThis,'location',previous)
  else Reflect.deleteProperty(globalThis,'location')
 }
})
test.each([
 ['+', 'Equal',true,false,'='],['_','Minus',true,false,'-'],[')','Digit0',true,false,'0'],
 ['≠','Equal',false,true,'='],['–','Minus',false,true,'-'],['º','Digit0',false,true,'0'],
 ['é','Equal',false,false,'é'],['ß','Minus',false,false,'ß'],['à','Digit0',false,false,'à'],
] as const)('phase17 physical shortcut equivalence for %s (%s), Shift=%s, Option=%s', (key,code,shiftKey,altKey,expected)=>{
 expect(normaliseShortcutKey(key,code,{shiftKey,altKey})).toBe(expected)
})

// Requirement: REQ-001 AC2. Holding Super on Linux shall prevent matching any shortcut.
test('T-U-27A.1.08 Super blocks an otherwise matching Linux shortcut', async () => {
  vi.stubGlobal('location', { search: '?platform=linux' })
  const { matchShortcutEvent } = await loadStores()
  expect(matchShortcutEvent(keyEvent('t', { ctrl: true }))).toBe('newTerminal')
  expect(matchShortcutEvent(keyEvent('t', { ctrl: true, meta: true }))).toBeNull()
})

// Requirement: REQ-004 AC2. Saving another shortcut shall tag legacy workspace keys for the current platform.
test('T-U-27A.4.03 saving does not migrate a retired workspace key to canvas cycling', async () => {
  vi.stubGlobal('location', { search: '?platform=linux' })
  const { useSettingsStore, clearShortcut } = await loadStores()
  const legacy = storedShortcut('j', { command: true })
  useSettingsStore.setState({ customShortcuts: { nextWorkspace: legacy } as never })
  clearShortcut('newTerminal')
  expect(useSettingsStore.getState().customShortcuts.nextCanvas).toBeUndefined()
})

// Requirement: REQ-009 AC2. Shifted Equal shall resize the interface with Option Command on Mac and Control on Linux.
test.each(['darwin', 'linux'] as const)('T-U-27A.9.03 shifted interface plus on %s', async platform => {
  vi.stubGlobal('location', { search: '?platform=' + platform })
  const { matchShortcutEvent } = await loadStores()
  const mac = platform === 'darwin'
  const event = { ...keyEvent('+', { ctrl: !mac, meta: mac, alt: mac, shift: true }), code: 'Equal' } as KeyboardEvent
  expect(matchShortcutEvent(event)).toBe('interfaceBigger')
})

// Requirement: REQ-002. Saving another key shall preserve the platform of a former section binding.
test('T-U-27F.1.02 an unrelated edit keeps a legacy fit shortcut on its original platform', async () => {
  vi.stubGlobal('location', { search: '?platform=darwin' })
  const { useSettingsStore, clearShortcut, getResolvedShortcuts } = await loadStores()
  const key = storedShortcut('j', { command: true, shift: true })
  const profile = { ...useSettingsStore.getState().customShortcuts, fitSection: { ...key, platform: 'darwin' } }
  useSettingsStore.setState({ customShortcuts: profile })
  clearShortcut('newTerminal')
  expect(getResolvedShortcuts().fitToContents).toStrictEqual(key)
  vi.stubGlobal('location', { search: '?platform=linux' })
  expect(getResolvedShortcuts().fitToContents).toStrictEqual(storedShortcut('4', { command: true }))
})
