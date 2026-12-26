// Phase 13 (Canvas Keyboard Navigation) — REQ-001, REQ-002, REQ-003.
// NO-TRACE: International keyboard and mathematical minus compatibility examples.
// Test Plans: hotkey-review §4, canvas-keyboard-navigation §4.1, remote-works-like-local §4.5.13, agent-ui-redesign §4.7.5
import { shortcutMatches } from './shortcutPlatform'
import { describe, expect, it, test } from 'vitest'
import { shortcutLabel } from './i18n/labels'
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_DEFINITIONS,
  defaultShortcutFor,
  displayString,
  normaliseShortcutKey,
  resolveShortcuts,
  storedShortcut,
} from './types'

describe('REQ-001 relabelled actions', () => {
  it('T-U-001 the seven relabelled actions carry the new labels, and SHORTCUT_DISPLAY_NAMES matches', () => {
    const expected = {
      zoomIn: 'Zoom In',
      zoomOut: 'Zoom Out',
      zoomReset: 'Zoom to 100%',
      zoomToFit: 'Zoom to Fit All Windows',
      zoomToSelection: 'Zoom to Focused Window',
      focusNext: 'Next Window',
      focusPrevious: 'Previous Window',
    } as const
    for (const [action, label] of Object.entries(expected) as Array<[keyof typeof expected, string]>) {
      expect(SHORTCUT_DEFINITIONS[action].labelKey).toBe(`common:actions.${action}`)
      expect(shortcutLabel(action)).toBe(label)
    }
    const labels = SHORTCUT_ACTIONS.map(shortcutLabel)
    for (const old of ['Reset Zoom', 'Zoom to Fit', 'Zoom to Selection', 'Focus Next Panel', 'Focus Previous Panel']) {
      expect(labels).not.toContain(old)
    }
  })

  it('T-U-002 a stored override for zoomToSelection still resolves through resolveShortcuts after the rename (INV-02)', () => {
    const override = storedShortcut('j', { command: true, option: true })
    const resolved = resolveShortcuts({ zoomToSelection: override }, 'darwin')
    expect(resolved.zoomToSelection).toStrictEqual(override)
    expect(shortcutLabel('zoomToSelection')).toBe('Zoom to Focused Window')
  })

  it('T-U-003 defaults of the relabelled actions are unchanged', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(defaultShortcutFor('zoomReset', platform)).toStrictEqual(storedShortcut('0', { command: true }))
      expect(defaultShortcutFor('zoomToFit', platform)).toStrictEqual(storedShortcut('1', { command: true }))
      expect(defaultShortcutFor('zoomToSelection', platform)).toStrictEqual(storedShortcut('2', { command: true }))
      expect(defaultShortcutFor('focusNext', platform)).toStrictEqual(storedShortcut('\t', { control: true }))
      expect(defaultShortcutFor('focusPrevious', platform)).toStrictEqual(storedShortcut('\t', { control: true, shift: true }))
    }
  })
})

describe('REQ-002 new actions', () => {
  it('T-U-004 releaseToCanvas defaults to Escape + command; on darwin nextTab / previousTab are ] / [ + command + shift', () => {
    expect(shortcutLabel('releaseToCanvas')).toBe('Back to the Canvas')
    expect(shortcutLabel('nextTab')).toBe('Next Tab')
    expect(shortcutLabel('previousTab')).toBe('Previous Tab')
    expect(defaultShortcutFor('releaseToCanvas', 'darwin')).toStrictEqual(storedShortcut('Escape', { command: true }))
    expect(defaultShortcutFor('releaseToCanvas', 'linux')).toStrictEqual(storedShortcut('Escape', { command: true }))
    expect(defaultShortcutFor('nextTab', 'darwin')).toStrictEqual(storedShortcut(']', { command: true, shift: true }))
    expect(defaultShortcutFor('previousTab', 'darwin')).toStrictEqual(storedShortcut('[', { command: true, shift: true }))
    // They resolve as ordinary actions and appear in the generated tables.
    const resolved = resolveShortcuts({}, 'darwin')
    expect(resolved.releaseToCanvas.key).toBe('Escape')
    expect(resolved.nextTab.key).toBe(']')
    expect(SHORTCUT_ACTIONS).toStrictEqual(expect.arrayContaining(['releaseToCanvas', 'nextTab', 'previousTab']))
  })

  it('T-U-005 on Linux nextTab / previousTab are PageDown / PageUp + Ctrl with no shift, never [ / ] (Monaco folding untouched)', () => {
    const next = defaultShortcutFor('nextTab', 'linux')
    const previous = defaultShortcutFor('previousTab', 'linux')
    expect(next.key).toBe('pagedown')
    expect(previous.key).toBe('pageup')
    expect(next.control || next.command).toBe(true)
    expect(previous.control || previous.command).toBe(true)
    expect(next.shift).toBe(false)
    expect(previous.shift).toBe(false)
    expect([next.key, previous.key]).not.toContain('[')
    expect([next.key, previous.key]).not.toContain(']')
  })
})

describe('REQ-002 bracket keys match a physical press', () => {
  it('a shifted bracket (key } / {, code BracketRight / BracketLeft) normalises to the unshifted default key', () => {
    expect(normaliseShortcutKey('}', 'BracketRight')).toBe(']')
    expect(normaliseShortcutKey(']', 'BracketRight')).toBe(']')
    expect(normaliseShortcutKey('{', 'BracketLeft')).toBe('[')
    expect(normaliseShortcutKey('[', 'BracketLeft')).toBe('[')
    // Without a code (stored values, other callers) nothing changes.
    expect(normaliseShortcutKey('}')).toBe('}')
    expect(normaliseShortcutKey('Tab', 'Tab')).toBe('\t')
  })
})

describe('REQ-003 Escape in labels', () => {
  it('T-U-007 displayString gives ⌘Esc for Cmd+Escape, and still ⌃Tab, ⇧⌘] and ⌘2', () => {
    expect(displayString(storedShortcut('Escape', { command: true }), 'darwin')).toBe('⌘Esc')
    expect(displayString(storedShortcut('\t', { control: true }), 'darwin')).toBe('⌃Tab')
    expect(displayString(storedShortcut(']', { command: true, shift: true }), 'darwin')).toBe('⇧⌘]')
    expect(displayString(storedShortcut('2', { command: true }), 'darwin')).toBe('⌘2')
    expect(displayString(storedShortcut('\r'), 'darwin')).toBe('↩')
    expect(displayString(storedShortcut('Escape', { command: true }), 'darwin')).not.toContain('ESCAPE')
  })
})

test.each([['}', ']', 'BracketRight'], ['{', '[', 'BracketLeft']])('T-U-002 legacy %s override matches its physical bracket chord', (legacy, key, code) => {
  const binding = resolveShortcuts({ toggleMinimap: storedShortcut(legacy, { command: true, shift: true }) }, 'darwin').toggleMinimap
  expect(binding).toStrictEqual(storedShortcut(key, { command: true, shift: true }))
  expect(shortcutMatches(binding, { key: normaliseShortcutKey(legacy, code), command: true, shift: true, option: false, control: false })).toBe(true)
})

test.each([['}', 'Digit9'], ['{', 'Digit8']])('unshifted %s override survives and matches a non-US chord', (key, code) => {
  const override = storedShortcut(key, { command: true, option: true })
  const binding = resolveShortcuts({ toggleMinimap: override }, 'darwin').toggleMinimap
  expect(binding).toStrictEqual(override)
  expect(shortcutMatches(binding, { key: normaliseShortcutKey(key, code), command: true, shift: false, option: true, control: false })).toBe(true)
})

test('phase17 shortcut display: minus uses the mathematical glyph while the stored shortcut remains ASCII',()=>{
 const shortcut=storedShortcut('-', {command:true,option:true})
 expect(displayString(shortcut, 'darwin')).toBe('\u2325\u2318\u2212')
 expect(shortcut.key).toBe('-')
})

describe('T-U-23.4.29 the shortcut rows (Remote Works Like Local REQ-033 AC2, AC4; Build Spec C-48)', () => {
  it('New Workspace (⌘N) and Open Workspace (⌘O) are rebindable rows, first of the workspace actions; New File and Open Folder are gone', () => {
    expect(shortcutLabel('newWorkspace')).toBe('New Workspace')
    expect(shortcutLabel('openWorkspace')).toBe('Open Workspace')
    expect(defaultShortcutFor('newWorkspace', 'darwin')).toMatchObject({ key: 'n', command: true, shift: false, option: false })
    expect(defaultShortcutFor('openWorkspace', 'linux')).toMatchObject({ key: 'o', command: true, shift: false, option: false })
    expect(SHORTCUT_ACTIONS).not.toContain('newFile')
    expect(SHORTCUT_ACTIONS).not.toContain('openFolder')
    const workspaceActions = SHORTCUT_ACTIONS.filter(action => /Workspace|workspace/.test(action))
    expect(workspaceActions.slice(0, 2)).toStrictEqual(['newWorkspace', 'openWorkspace'])
    // Rebound like any other row.
    const rebound = resolveShortcuts({ openWorkspace: { ...storedShortcut('o', { command: true, shift: true }), platform: 'darwin' } }, 'darwin')
    expect(rebound.openWorkspace).toMatchObject({ key: 'o', command: true, shift: true })
  })

  it('a stored binding for the removed New File is ignored, and ⌘N is New Workspace\'s', () => {
    const resolved = resolveShortcuts({ newFile: { ...storedShortcut('n', { command: true }), platform: 'darwin' } }, 'darwin') as Record<string, unknown>
    expect(resolved.newFile).toBeUndefined()
    expect(resolved.newWorkspace).toMatchObject({ key: 'n', command: true })
  })
})

describe('Quick Chat on This Window', () => {
  // Requirement: REQ-037: A "Quick chat on this window" shortcut shall default to ⌃⌘K on macOS and Ctrl+Alt+K on Linux, be unbound on Windows, and be listed and changeable in Settings › Keyboard shortcuts.
  it('T-U-26.2.24 defaults to ⌃⌘K on macOS and Ctrl+Alt+K on Linux, is unbound on Windows and is listed in Settings', () => {
    expect(SHORTCUT_ACTIONS).toContain('quickChat')
    expect(defaultShortcutFor('quickChat', 'darwin')).toStrictEqual(storedShortcut('k', { command: true, control: true }))
    expect(defaultShortcutFor('quickChat', 'linux')).toStrictEqual(storedShortcut('k', { control: true, option: true }))
    expect(defaultShortcutFor('quickChat', 'win32')).toStrictEqual(storedShortcut(''))
    expect(shortcutLabel('quickChat')).toBe('Quick Chat on This Window')
    expect(displayString(defaultShortcutFor('quickChat', 'darwin'), 'darwin')).toBe('⌃⌘K')
  })
})

// Requirement: REQ-001 AC1. Linux workspace navigation shall use Ctrl+Alt+PageDown and PageUp.
test('T-U-27A.1.06 Linux uses page keys without Mac modifiers', () => {
  const keys = resolveShortcuts({}, 'linux')
  expect(keys.nextCanvas).toStrictEqual(storedShortcut('pagedown', { control: true, option: true }))
  expect(keys.previousCanvas).toStrictEqual(storedShortcut('pageup', { control: true, option: true }))
  expect(Object.values(keys).some(key => key.command && key.control)).toBe(false)
})

// Requirement: REQ-011 Retired workspace keys shall not become custom canvas keys.
test('T-U-23.4.301 ignores retired workspace overrides on every platform', () => {
  const legacy = { nextWorkspace: storedShortcut('j', { command: true }), previousWorkspace: storedShortcut('k', { command: true }) }
  for (const platform of ['darwin','linux','win32'] as const) {
    const resolved = resolveShortcuts(legacy, platform)
    expect(resolved).toStrictEqual(resolveShortcuts({}, platform))
    expect(resolved).not.toHaveProperty('nextWorkspace')
    expect(resolved).not.toHaveProperty('previousWorkspace')
    expect(resolved.closeWorkspace.key).toBe('')
    expect(resolved.newWorkspaceWindow.key).toBe('')
  }
})

// Requirement: REQ-004 AC1. A foreign workspace binding shall not replace the local default.
test('T-U-27A.4.05 ignores workspace keys recorded on another platform', () => {
  const nextCanvas = { ...storedShortcut('j', { control: true }), platform: 'linux' }
  expect(resolveShortcuts({ nextCanvas }, 'darwin').nextCanvas)
    .toStrictEqual(storedShortcut('→', { command: true, option: true }))
})

// Write the effective chords independently of presentation or the catalog's
// primary-modifier encoding. A shared command binding means Ctrl on Linux.
function chords(platform: 'darwin' | 'linux', overrides = {}) {
  return Object.fromEntries(Object.entries(resolveShortcuts(overrides, platform)).map(([action, binding]) => {
    const ctrl = binding.control || (binding.command && platform === 'linux')
    const modifiers = (ctrl ? '⌃' : '') + (binding.option ? '⌥' : '') +
      (binding.shift ? '⇧' : '') + (binding.command && platform === 'darwin' ? '⌘' : '')
    return [action, modifiers + binding.key]
  }))
}

const macKeys = {
  newTerminal: '⌘t', newBrowser: '⇧⌘b', newEditor: '⇧⌘e', newAgent: '⇧⌘a',
  quickChat: '⌃⌘k', newCanvas: '⇧⌘n', newWorkspace: '⌘n', openWorkspace: '⌘o',
  closePanel: '⌘w', toggleSidebar: '⌘b', toggleFileExplorer: '', toggleSearch: '⇧⌘f',
  toggleMinimap: '⇧⌘m', commandPalette: '⌘k', shortcutHelp: '⇧⌘h',
  closeWorkspace: '', newWorkspaceWindow: '', nextCanvas: '⌥⌘→', previousCanvas: '⌥⌘←', switchWorkspaceWindow: '⌃⌘`',
  zoomIn: '⌘=', zoomOut: '⌘-', zoomReset: '⌘0',
  interfaceBigger: '⌥⌘=', interfaceSmaller: '⌥⌘-', interfaceReset: '⌥⌘0',
  focusNext: '⌃\t', focusPrevious: '⌃⇧\t', releaseToCanvas: '⌘Escape', showRelated: '⌃⌘r',
  nextTab: '⇧⌘]', previousTab: '⇧⌘[', saveFile: '⌘s', zoomToFit: '⌘1',
  zoomToSelection: '⌘2', zoomToPointer: '⌘3', fitToContents: '⌘4', tidyUp: '⌘g',
  fitSection: '⇧⌘g', autoLayout: '', undo: '⌘z', redo: '⇧⌘z', deleteNode: '⌘Backspace',
  toggleTool: '⌃ ', navigateUp: '⌘↑', navigateDown: '⌘↓', navigateLeft: '⌘←', navigateRight: '⌘→',
  panUp: '⇧↑', panDown: '⇧↓', panLeft: '⇧←', panRight: '⇧→',
  contextReadout: '⌃⌘e', contextCopy: '⌃⌘c', contextFlag: '⌃⇧⌘e', voiceNew: '⌃⌘v',
  voiceContinue: '⌃⇧⌘v', dictate: '⌃⌘a', markdownPreview: '⇧⌘v', toggleOutline: '⇧⌘o',
  workspaceConfiguration: '⌥⌘,',
}

// Requirement: REQ-001 AC1. Every Mac action shall resolve to its §7.1 chord.
test('T-U-27A.1.01 Mac catalog defaults', () => {
  expect(chords('darwin')).toStrictEqual(macKeys)
})

// Requirement: REQ-001 AC1. Every Linux action shall resolve to its §7.1 chord.
test('T-U-27A.1.02 Linux catalog defaults', () => {
  const common = Object.fromEntries(Object.entries(macKeys).map(([id, key]) => [
    id, key.replace('⌃⇧⌘', '⌃⌥⇧').replace('⌃⌘', '⌃⌥').replace('⇧⌘', '⌃⇧').replace('⌥⌘', '⌃⌥').replace('⌘', '⌃'),
  ]))
  expect(chords('linux')).toStrictEqual({
    ...common, nextCanvas: '⌃⌥pagedown', previousCanvas: '⌃⌥pageup', switchWorkspaceWindow: '⌃⌥w',
    nextTab: '⌃pagedown', previousTab: '⌃pageup', interfaceBigger: '⌃⇧=', interfaceSmaller: '⌃⇧-', interfaceReset: '⌃⇧0',
  })
})

// Requirement: REQ-001 AC2. Effective defaults shall be unique.
test.each(['darwin', 'linux'] as const)('T-U-27A.1.03 unique %s defaults', platform => {
  const keys = Object.values(chords(platform)).filter(Boolean)
  expect(new Set(keys).size).toBe(keys.length)
})

// Requirement: REQ-001 AC3. Retired keys shall remain free.
test('T-U-27A.1.04 leaves old keys and Linux terminal copy free', () => {
  const mac = Object.values(chords('darwin'))
  const linux = Object.values(chords('linux'))
  expect(mac.filter(key => ['⌃⌘g', '⌃⌘s', '⌃⌘x', '⌃⌘\\', '⇧⌘x'].includes(key))).toStrictEqual([])
  expect(linux.filter(key => ['⌃⌥g', '⌃⌥s', '⌃⌥x', '⌃⌥\\', '⌃⇧x', '⌃⇧c'].includes(key))).toStrictEqual([])
})

// Requirement: REQ-001 AC5. Files shall be unbound and rebindable.
test.each(['darwin', 'linux'] as const)('T-U-27A.1.05 Files accepts a shortcut on %s', platform => {
  const toggleFileExplorer = storedShortcut('j', { control: true })
  expect(chords(platform).toggleFileExplorer).toBe('')
  expect(resolveShortcuts({ toggleFileExplorer }, platform).toggleFileExplorer).toStrictEqual(toggleFileExplorer)
})

// Requirement: REQ-004 AC1. Every action shall retain its saved binding on its own platform.
test.each(['darwin', 'linux'] as const)('T-U-27A.4.01 saved %s shortcuts survive catalog changes', platform => {
  const binding = storedShortcut('j', { control: true, shift: true })
  const saved = SHORTCUT_ACTIONS.map(action => resolveShortcuts({ [action]: { ...binding, platform } }, platform)[action])
  expect(saved).toStrictEqual(SHORTCUT_ACTIONS.map(() => binding))
})

// Requirement: REQ-004 AC3. A saved key shall displace the new default without duplicating it.
test.each(['newCanvas', 'markdownPreview', 'toggleOutline', 'workspaceConfiguration', 'voiceNew', 'voiceContinue', 'showRelated', 'fitSection'] as const)(
  'T-U-27A.4.04 a saved owner displaces %s', action => {
    const key = macKeys[action]
    const newTerminal = storedShortcut(key.slice(-1), {
      command: true, control: key.includes('⌃'), shift: key.includes('⇧'), option: key.includes('⌥'),
    })
    const resolved = chords('darwin', { newTerminal })
    expect(resolved.newTerminal).toBe(key)
    expect(resolved[action]).toBe('')
    expect(Object.values(resolved).filter(value => value === key)).toHaveLength(1)
  },
)

// Requirement: REQ-011 AC6. Renaming actions shall preserve all action IDs.
test('T-U-27B.1.04 preserves the full set of shortcut identifiers', () => {
  expect([...SHORTCUT_ACTIONS].sort()).toStrictEqual(Object.keys(macKeys).sort())
})
