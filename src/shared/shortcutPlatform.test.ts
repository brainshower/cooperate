// Platform keys — defaults, formatting and guest forwarding
// NO-TRACE: Additional compatibility checks predate the phased case IDs.
// Test Plans: fit-to-contents §1, hotkey-review §4, context-service §4.1.22, optimization-capture §4.5.1, voice-interface §4.2.1, canvas-keyboard-navigation §4.1.3, window-relations §4.1.1, sections-and-arranging-execution §4.14
import baselineShortcuts from './__snapshots__/phase14-baseline-shortcuts.json'
import { describe, expect, it, test } from 'vitest'
import { shortcutLabel } from './i18n/labels'
import {
  DEFAULT_SHORTCUTS,
  displayString,
  SHORTCUT_ACTIONS,
  storedShortcut,
  type ShortcutAction,
} from './types'
import {
  GUEST_FORWARDED_ACTIONS,
  CONTEXT_ACTIONS,
  FORWARDED_ACTIONS,
  contextKeyLabels,
  defaultShortcutFor,
  defaultShortcutsFor,
  isPerPlatformShortcutAction,
  platformKeyLabel,
  resolveShortcuts,
  shortcutMatches,
} from './shortcutPlatform'

const cmdCtrl = (key: string) => storedShortcut(key, { command: true, control: true })
const ctrlAlt = (key: string) => storedShortcut(key, { control: true, option: true })

describe('per-platform shortcut defaults (REQ-022)', () => {
  it('T-U-036 darwin → Cmd+Ctrl+E / Cmd+Ctrl+C; linux → Ctrl+Alt+E / Ctrl+Alt+C; win32 → unbound', () => {
    expect(resolveShortcuts({}, 'darwin').contextReadout).toStrictEqual(cmdCtrl('e'))
    expect(resolveShortcuts({}, 'darwin').contextCopy).toStrictEqual(cmdCtrl('c'))
    expect(resolveShortcuts({}, 'linux').contextReadout).toStrictEqual(ctrlAlt('e'))
    expect(resolveShortcuts({}, 'linux').contextCopy).toStrictEqual(ctrlAlt('c'))
    expect(resolveShortcuts({}, 'win32').contextReadout).toStrictEqual(storedShortcut(''))
    expect(resolveShortcuts({}, 'win32').contextCopy).toStrictEqual(storedShortcut(''))
    expect(shortcutLabel('contextReadout')).toBe('Show Context Capture')
    expect(shortcutLabel('contextCopy')).toBe('Copy Context Reference')
    expect(CONTEXT_ACTIONS.every((action) => isPerPlatformShortcutAction(action))).toBe(true)
    expect(isPerPlatformShortcutAction('newTerminal')).toBe(false)
    expect(contextKeyLabels({}, 'darwin')).toStrictEqual({ readout: '⌃⌘E', copy: '⌃⌘C' })
    expect(contextKeyLabels({}, 'linux')).toStrictEqual({ readout: 'Ctrl+Alt+E', copy: 'Ctrl+Alt+C' })
    expect(contextKeyLabels({}, 'win32')).toStrictEqual({ readout: '', copy: '' })
    expect(platformKeyLabel(storedShortcut('\t', { control: true }), 'linux')).toBe('Ctrl+Tab')
    expect(platformKeyLabel(storedShortcut('h', { command: true, shift: true }), 'darwin')).toBe('⇧⌘H')
    expect(platformKeyLabel(storedShortcut('h', { command: true, shift: true }), 'linux')).toBe('Ctrl+Shift+H')
    expect(platformKeyLabel(storedShortcut('h', { command: true, shift: true }), 'win32')).toBe('Ctrl+Shift+H')
  })

  it('T-U-24.1.40 ships a distinct forwarded Context flag chord on each bound platform', () => {
    expect(CONTEXT_ACTIONS).toContain('contextFlag')
    expect(FORWARDED_ACTIONS).toContain('contextFlag')
    expect(defaultShortcutFor('contextFlag', 'darwin')).toStrictEqual(storedShortcut('e', { command: true, control: true, shift: true }))
    expect(defaultShortcutFor('contextFlag', 'linux')).toStrictEqual(storedShortcut('e', { option: true, control: true, shift: true }))
    expect(defaultShortcutFor('contextFlag', 'win32')).toStrictEqual(storedShortcut(''))
    for (const platform of ['darwin', 'linux'] as const) {
      const defaults = defaultShortcutsFor(platform)
      const chord = platformKeyLabel(defaults.contextFlag, platform)
      const owners = SHORTCUT_ACTIONS.filter(action => platformKeyLabel(defaults[action], platform) === chord)
      expect(owners).toStrictEqual(['contextFlag'])
    }
  })

  it('T-U-037 overrides carry their platform; a darwin override is ignored on linux; reset restores the platform default', () => {
    const darwinOverride = { contextReadout: { ...storedShortcut('k', { command: true, option: true }), platform: 'darwin' } }
    expect(resolveShortcuts(darwinOverride, 'darwin').contextReadout).toStrictEqual(storedShortcut('k', { command: true, option: true }))
    expect(resolveShortcuts(darwinOverride, 'linux').contextReadout).toStrictEqual(ctrlAlt('e'))
    expect(resolveShortcuts(darwinOverride, 'win32').contextReadout).toStrictEqual(storedShortcut(''))
    // An untagged override of a per-platform action is not trusted on any platform.
    expect(resolveShortcuts({ contextReadout: storedShortcut('k', { control: true, option: true }) }, 'linux').contextReadout).toStrictEqual(ctrlAlt('e'))
    // A tagged linux override applies on linux only.
    const linuxOverride = { contextCopy: { ...storedShortcut('y', { control: true, option: true }), platform: 'linux' } }
    expect(resolveShortcuts(linuxOverride, 'linux').contextCopy).toStrictEqual(storedShortcut('y', { control: true, option: true }))
    expect(resolveShortcuts(linuxOverride, 'darwin').contextCopy).toStrictEqual(cmdCtrl('c'))
    // A cleared (disabled) binding is an override too.
    expect(resolveShortcuts({ contextReadout: { ...storedShortcut(''), platform: 'darwin' } }, 'darwin').contextReadout).toStrictEqual(storedShortcut(''))
    // Reset-to-default = the platform default.
    expect(defaultShortcutFor('contextReadout', 'linux')).toStrictEqual(ctrlAlt('e'))
    expect(defaultShortcutFor('contextReadout', 'darwin')).toStrictEqual(cmdCtrl('e'))
    expect(defaultShortcutFor('contextReadout', 'win32')).toStrictEqual(storedShortcut(''))
    // Pre-existing actions keep their untagged overrides on every platform.
    const legacy = { newTerminal: storedShortcut('q', { command: true }) }
    for (const platform of ['darwin', 'linux', 'win32'] as const) expect(resolveShortcuts(legacy, platform).newTerminal).toStrictEqual(storedShortcut('q', { command: true }))
    // One entry can carry another platform's override in `foreign`;
    // each platform resolves only its own.
    const both = { contextReadout: { ...storedShortcut('k', { command: true, option: true }), platform: 'darwin', foreign: { linux: storedShortcut('j', { control: true, option: true }) } } }
    expect(resolveShortcuts(both, 'darwin').contextReadout).toStrictEqual(storedShortcut('k', { command: true, option: true }))
    expect(resolveShortcuts(both, 'linux').contextReadout).toStrictEqual(storedShortcut('j', { control: true, option: true }))
    expect(resolveShortcuts(both, 'win32').contextReadout).toStrictEqual(storedShortcut(''))
  })

  it('T-U-038 on linux neither context action resolves to a binding without Alt; pre-existing defaults are unchanged', () => {
    const linux = resolveShortcuts({}, 'linux')
    for (const action of CONTEXT_ACTIONS) {
      expect(linux[action].option, action).toBe(true)
      expect(linux[action].key, action).not.toBe('')
      expect(linux[action].command, action).toBe(false)
    }
    // Plain Ctrl+C is not a default of anything.
    for (const action of SHORTCUT_ACTIONS) {
      const binding = linux[action]
      expect(binding.key === 'c' && binding.control && !binding.option && !binding.shift && !binding.command, action).toBe(false)
    }
    const expected: Partial<Record<ShortcutAction, ReturnType<typeof storedShortcut>>> = {
      newTerminal: storedShortcut('t', { command: true }),
      newBrowser: storedShortcut('b', { command: true, shift: true }),
      closePanel: storedShortcut('w', { command: true }),
      commandPalette: storedShortcut('k', { command: true }),
      focusNext: storedShortcut('\t', { control: true }),
      saveFile: storedShortcut('s', { command: true }),
      toggleTool: storedShortcut(' ', { control: true }),
      deleteNode: storedShortcut('Backspace', { command: true }),
      undo: storedShortcut('z', { command: true }),
      redo: storedShortcut('z', { command: true, shift: true }),
    }
    for (const [action, binding] of Object.entries(expected)) {
      expect(DEFAULT_SHORTCUTS[action as ShortcutAction], action).toStrictEqual(binding)
      for (const platform of ['darwin', 'linux', 'win32'] as const) {
        expect(defaultShortcutsFor(platform)[action as ShortcutAction], `${action} on ${platform}`).toStrictEqual(binding)
      }
    }
    for (const action of SHORTCUT_ACTIONS) {
      if (isPerPlatformShortcutAction(action)) continue
      expect(defaultShortcutsFor('linux')[action]).toStrictEqual(DEFAULT_SHORTCUTS[action])
    }
  })

  it('T-U-041 gives the three voice actions their exact platform defaults', () => {
    for (const [action, key, label] of [['voiceNew','v','New Voice Conversation'], ['voiceContinue','v','Continue Voice Conversation'], ['dictate','a','Dictate']] as const) {
      expect(shortcutLabel(action)).toBe(label)
      expect(resolveShortcuts({}, 'darwin')[action]).toStrictEqual({ ...cmdCtrl(key), shift: action === 'voiceContinue' })
      expect(resolveShortcuts({}, 'linux')[action]).toStrictEqual({ ...ctrlAlt(key), shift: action === 'voiceContinue' })
      expect(resolveShortcuts({}, 'win32')[action]).toStrictEqual(storedShortcut(''))
    }
  })

  it('T-U-044 only the three voice actions own the reserved voice chords', () => {
    for (const platform of ['darwin','linux'] as const) {
      const resolved = resolveShortcuts({}, platform)
      const owners = SHORTCUT_ACTIONS.filter(action => {
        const binding = resolved[action]
        return (binding.key === 'v' || (!binding.shift && binding.key === 'a')) &&
          (platform === 'darwin' ? binding.command && binding.control && !binding.option : binding.control && binding.option && !binding.command)
      })
      expect(owners.sort()).toStrictEqual(['dictate','voiceContinue','voiceNew'])
    }
  })

  it('shortcutMatches compares key and every modifier exactly', () => {
    const readout = cmdCtrl('e')
    expect(shortcutMatches(readout, { key: 'e', command: true, control: true, option: false, shift: false })).toBe(true)
    expect(shortcutMatches(readout, { key: 'e', command: true, control: false, option: false, shift: false })).toBe(false)
    expect(shortcutMatches(readout, { key: 'e', command: true, control: true, option: false, shift: true })).toBe(false)
    expect(shortcutMatches(storedShortcut(''), { key: '', command: false, control: false, option: false, shift: false })).toBe(false)
  })
})

test('T-U-008 the Linux label for releaseToCanvas is Ctrl+Esc, and the tab defaults read Ctrl+PageDown / Ctrl+PageUp (Phase 13 REQ-003)', () => {
  const linux = resolveShortcuts({}, 'linux')
  expect(platformKeyLabel(linux.releaseToCanvas, 'linux')).toBe('Ctrl+Esc')
  expect(platformKeyLabel(linux.nextTab, 'linux')).toBe('Ctrl+PageDown')
  expect(platformKeyLabel(linux.previousTab, 'linux')).toBe('Ctrl+PageUp')
  expect(platformKeyLabel(resolveShortcuts({}, 'darwin').releaseToCanvas, 'darwin')).toBe('⌘Esc')
})

test('assigns a platform switcher default and preserves an existing custom owner', () => {
  expect(platformKeyLabel(defaultShortcutsFor('darwin').switchWorkspaceWindow, 'darwin')).toBe('⌃⌘`')
  for (const platform of ['linux', 'win32'] as const) {
    expect(platformKeyLabel(defaultShortcutsFor(platform).switchWorkspaceWindow, platform)).toBe('Ctrl+Alt+W')
    const command = storedShortcut('w', { command: true, option: true })
    expect(resolveShortcuts({ autoLayout: command }, platform)).toMatchObject({
      autoLayout: command,
      switchWorkspaceWindow: storedShortcut(''),
    })
  }
})


describe('Phase 14 Show Related', () => {
  it('T-U-001 defaults', () => {
    expect(defaultShortcutsFor('darwin').showRelated).toStrictEqual(storedShortcut('r', { command: true, control: true }))
    expect(defaultShortcutsFor('linux').showRelated).toStrictEqual(storedShortcut('r', { control: true, option: true }))
    expect(defaultShortcutsFor('win32').showRelated).toStrictEqual(storedShortcut(''))
  })
  it('T-U-002 platform labels', () => {
    expect(displayString(defaultShortcutsFor('darwin').showRelated, 'darwin')).toBe('⌃⌘R')
    expect(platformKeyLabel(defaultShortcutsFor('linux').showRelated, 'linux')).toBe('Ctrl+Alt+R')
  })
  it('T-U-003 pre-existing defaults retain their baseline except the new Zoom Toward Pointer chord', () => {
    const { tidyUp:_tidy,showRelated: _added, contextFlag: _flag, interfaceBigger: _bigger, interfaceSmaller: _smaller, interfaceReset: _reset, zoomToPointer: _pointer, fitToContents: _fit, switchWorkspaceWindow: _window, openWorkspace: _open, quickChat: _quick, closeWorkspace: _close, newWorkspaceWindow: _view, nextCanvas, previousCanvas, ...existing } = DEFAULT_SHORTCUTS
    expect({ ...existing, nextWorkspace: nextCanvas, previousWorkspace: previousCanvas }).toMatchSnapshot()
    // Expected values generated from daa3bc1e, before Show Related existed.
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const { tidyUp:_tidy,showRelated: _newAction, contextFlag: _flag, interfaceBigger: _bigger, interfaceSmaller: _smaller, interfaceReset: _reset, switchWorkspaceWindow: _window, newWorkspace, openWorkspace, quickChat: _quick, ...resolved } = defaultShortcutsFor(platform)
      // New File's ⌘N went to New Workspace, beside Open Workspace's ⌘O (Remote Works Like Local REQ-033).
      const { newFile, nextWorkspace, previousWorkspace, ...baseline } = baselineShortcuts[platform] as typeof baselineShortcuts[typeof platform] & { newFile: unknown }
      expect(newWorkspace).toStrictEqual(newFile)
      expect(openWorkspace).toStrictEqual(storedShortcut('o', { command: true }))
      expect(resolved).toStrictEqual({
        ...baseline,
        newCanvas: storedShortcut('n', { command: true, shift: true }),
        toggleFileExplorer: storedShortcut(''),
        markdownPreview: storedShortcut('v', { command: true, shift: true }),
        toggleOutline: storedShortcut('o', { command: true, shift: true }),
        workspaceConfiguration: storedShortcut(',', { command: true, option: true }),
        voiceNew: platform === 'win32' ? storedShortcut('') : platform === 'darwin' ? cmdCtrl('v') : ctrlAlt('v'),
        voiceContinue: platform === 'win32' ? storedShortcut('') : { ...(platform === 'darwin' ? cmdCtrl('v') : ctrlAlt('v')), shift: true },
        closeWorkspace: storedShortcut(''), newWorkspaceWindow: storedShortcut(''),
        nextCanvas: platform === 'linux' ? ctrlAlt('pagedown') : nextWorkspace,
        previousCanvas: platform === 'linux' ? ctrlAlt('pageup') : previousWorkspace,
        autoLayout: storedShortcut(''),
        zoomToPointer: storedShortcut('3', { command: true }),
        fitToContents: storedShortcut('4', { command: true }),
      })
    }
  })

  it('preserves saved owners of primary+3 and explicit pointer zoom bindings', () => {
    const autoLayout = storedShortcut('3', { command: true })
    const zoomToPointer = storedShortcut('3', { command: true, shift: true })
    expect(resolveShortcuts({ autoLayout }, 'darwin')).toMatchObject({ autoLayout, zoomToPointer: storedShortcut('') })
    expect(resolveShortcuts({ autoLayout, zoomToPointer }, 'darwin')).toMatchObject({ autoLayout, zoomToPointer })
    const linuxOwner = storedShortcut('3', { control: true })
    expect(resolveShortcuts({ autoLayout: linuxOwner }, 'linux')).toMatchObject({ autoLayout: linuxOwner, zoomToPointer: storedShortcut('') })
  })

  it.each([['darwin', { command: true }], ['linux', { control: true }]] as const)('preserves a saved owner of primary+4 on %s', (platform, modifier) => {
    const autoLayout = storedShortcut('4', modifier)
    const fitToContents = storedShortcut('h', { ...modifier, shift: true })
    expect(resolveShortcuts({ autoLayout }, platform)).toMatchObject({ autoLayout, fitToContents: storedShortcut('') })
    expect(resolveShortcuts({ autoLayout, fitToContents }, platform)).toMatchObject({ autoLayout, fitToContents })
  })
})

// Requirement: REQ-002. A saved window key shall take precedence over the former section key on this platform.
test('T-U-27F.1.01 inherits a platform section binding only without a window override', () => {
  const key = storedShortcut('j', { command: true, shift: true })
  const legacy = { fitSection: { ...key, platform: 'darwin' } }
  expect(resolveShortcuts(legacy, 'darwin')).not.toHaveProperty('fitSection')
  expect(resolveShortcuts(legacy, 'darwin').fitToContents).toStrictEqual(key)
  expect(resolveShortcuts(legacy, 'linux').fitToContents).toStrictEqual(storedShortcut('4', { command: true }))
  expect(resolveShortcuts({ ...legacy, fitToContents: storedShortcut('') }, 'darwin').fitToContents.key).toBe('')
})

test('T-U-016 resolves tidy and fit independently on macOS and Linux and respects a displaced default', () => {
  const mac=resolveShortcuts({},'darwin'),linux=resolveShortcuts({},'linux')
  expect(platformKeyLabel(mac.tidyUp,'darwin')).toBe('⌘G')
  expect(platformKeyLabel(linux.tidyUp,'linux')).toBe('Ctrl+G')
  expect(platformKeyLabel(mac.fitToContents,'darwin')).toBe('⌘4')
  expect(platformKeyLabel(linux.fitToContents,'linux')).toBe('Ctrl+4')
  expect(resolveShortcuts({autoLayout:mac.tidyUp},'darwin').tidyUp.key).toBe('')
  expect(resolveShortcuts({autoLayout:linux.fitToContents},'linux').fitToContents.key).toBe('')
})

// Requirement: REQ-001 AC6. Pages shall forward the complete set of anywhere shortcuts.
test('T-U-27A.1.07 forwards the complete guest catalog', () => {
  expect([...GUEST_FORWARDED_ACTIONS].sort()).toStrictEqual([
    'contextReadout', 'contextCopy', 'contextFlag', 'voiceNew', 'voiceContinue', 'dictate',
    'showRelated', 'releaseToCanvas', 'focusNext', 'focusPrevious', 'nextTab', 'previousTab',
    'zoomToPointer', 'fitToContents', 'quickChat', 'switchWorkspaceWindow', 'toggleTool', 'closePanel',
  ].sort())
})

// Requirement: REQ-012 AC1. Mac labels shall use ordered modifiers and readable key names.
test('T-U-27B.2.01 displays Mac command labels', () => {
  const bindings = defaultShortcutsFor('darwin')
  expect([bindings.commandPalette, bindings.toggleSearch, bindings.voiceContinue, bindings.releaseToCanvas, bindings.deleteNode,
    bindings.zoomIn, bindings.interfaceBigger, bindings.zoomOut, bindings.workspaceConfiguration].map(key => platformKeyLabel(key, 'darwin')))
    .toStrictEqual(['⌘K', '⇧⌘F', '⌃⇧⌘V', '⌘Esc', '⌘⌫', '⌘+', '⌥⌘+', '⌘−', '⌥⌘,'])
})

// Requirement: REQ-012 AC1. Linux labels shall spell out modifiers, including literal plus keys.
test('T-U-27B.2.02 displays Linux command labels', () => {
  const bindings = defaultShortcutsFor('linux')
  expect([bindings.commandPalette, bindings.voiceContinue, bindings.releaseToCanvas, bindings.deleteNode,
    storedShortcut('pagedown', { control: true }), bindings.zoomIn, bindings.interfaceBigger].map(key => platformKeyLabel(key, 'linux')))
    .toStrictEqual(['Ctrl+K', 'Ctrl+Alt+Shift+V', 'Ctrl+Esc', 'Ctrl+Backspace', 'Ctrl+PageDown', 'Ctrl++', 'Ctrl+Shift++'])
})

// Requirement: REQ-012 AC2. Every label shall use only its platform's notation.
test.each(['darwin', 'linux'] as const)('T-U-27B.2.03 formats the entire %s catalogue', platform => {
  const labels = Object.values(defaultShortcutsFor(platform)).map(key => platformKeyLabel(key, platform))
  expect(labels.join(' ')).not.toMatch(platform === 'darwin' ? /=|Ctrl\+/ : /[=⌘⌥⇧⌃]/)
})

// Requirement: REQ-012 AC3. An unbound shortcut shall yield an empty label.
test.each(['darwin', 'linux'] as const)('T-U-27B.2.04 omits unbound labels on %s', platform => {
  expect(platformKeyLabel(storedShortcut(''), platform)).toBe('')
})
