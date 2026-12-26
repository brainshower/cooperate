// Watching mode — shortcut permissions
// =============================================================================
// The declared list of shortcuts that change nothing (Always-On Server Fixes
// REQ-014 AC4; Research §6 PQ-1). Test Plan T-U-23.3.13 (PV).
// Every action is sorted once, the list is by action (a rebinding keeps its
// side), and each platform's resolved bindings map to it: ⌘ on macOS, Ctrl on
// Linux.
// Test Plans: hotkey-review §4.1, always-on-server-fixes §4.6.4, agent-ui-redesign §4.7.5
// =============================================================================
import { describe, expect, it, test } from 'vitest'
import { SHORTCUT_ACTIONS, resolveShortcuts, storedShortcut, type ShortcutAction, type ShortcutPlatform } from './types'
import {
  FIXED_MENU_KEYS,
  WATCHING_MENU_ACTIONS,
  WATCHING_PALETTE_ROWS,
  WATCHING_SHORTCUTS,
  chordMatches,
  fixedMenuKeyOf,
  passesWhileWatching,
  passingChords,
  type PressedChord,
} from './watchingShortcuts'

/** The chord a person presses for `shortcut` on `platform`. */
function pressFor(shortcut: ReturnType<typeof storedShortcut>, platform: ShortcutPlatform): PressedChord {
  const mac = platform === 'darwin'
  return {
    key: shortcut.key,
    metaKey: mac ? shortcut.command : false,
    ctrlKey: mac ? shortcut.control : shortcut.command || shortcut.control,
    altKey: shortcut.option,
    shiftKey: shortcut.shift,
  }
}

describe('T-U-23.3.13 the declared list of shortcuts that change nothing (REQ-014 AC4)', () => {
  it('every shortcut action is sorted exactly once, as "passes" or "refused"', () => {
    expect(Object.keys(WATCHING_SHORTCUTS).sort()).toStrictEqual([...SHORTCUT_ACTIONS].sort())
    for (const action of SHORTCUT_ACTIONS) expect(['passes', 'refused']).toContain(WATCHING_SHORTCUTS[action])
  })

  it.each([
    // Changes nothing: this screen's own view, its windows, Settings, the palette.
    ['toggleSidebar', true], ['commandPalette', true], ['shortcutHelp', true], ['zoomIn', true],
    ['zoomToFit', true], ['nextTab', true], ['nextWorkspace', true], ['panLeft', true], ['interfaceBigger', true],
    // Changes the workspace, or types into or selects in a panel.
    ['newTerminal', false], ['newEditor', false], ['closePanel', false], ['saveFile', false],
    ['fitToContents', false], ['undo', false], ['redo', false], ['deleteNode', false], ['autoLayout', false], ['releaseToCanvas', false],
    // Matt's ruling, 2026-12-11: they only move this screen's own view or copy...
    ['focusNext', true], ['focusPrevious', true], ['navigateUp', true], ['navigateDown', true], ['navigateLeft', true],
    ['navigateRight', true], ['showRelated', true], ['contextReadout', true], ['contextCopy', true], ['contextFlag', true],
    // ...and these act on the server.
    ['voiceNew', false], ['voiceContinue', false], ['dictate', false],
  ] as Array<[ShortcutAction, boolean]>)('%s passes: %s', (action, passes) => {
    expect(passesWhileWatching(action)).toBe(passes)
  })

  it('menu actions, the fixed menu keys and palette rows are sorted too; anything unknown is refused', () => {
    expect(passesWhileWatching('openSettings')).toBe(true)
    expect(passesWhileWatching('newWorkspace')).toBe(true)
    expect(passesWhileWatching('openWorkspace')).toBe(true)
    expect(passesWhileWatching('reloadWindow')).toBe(true)
    expect(passesWhileWatching('navSectionFiles')).toBe(true)
    expect(passesWhileWatching('nav-section-changes')).toBe(true)
    expect(passesWhileWatching('settings')).toBe(true)
    // Matt's ruling, 2026-12-11: the server's menu actions stay refused.
    expect(passesWhileWatching('manageLayouts')).toBe(false)
    expect(passesWhileWatching('reloadWorkspace')).toBe(false)
    expect(passesWhileWatching('newBoard')).toBe(false)
    expect(passesWhileWatching('smartOrganize')).toBe(false)
    expect(passesWhileWatching('ext.some-extension.command')).toBe(false)
    expect(passesWhileWatching('constructor')).toBe(false)
    expect(passesWhileWatching('')).toBe(false)
    for (const rule of Object.values(WATCHING_MENU_ACTIONS)) expect(['passes', 'refused']).toContain(rule)
  })

  it('Matt\'s ruling, 2026-12-11: the palette\'s go-to-panel row passes (it moves the ring only); opening a file stays refused', () => {
    expect(WATCHING_PALETTE_ROWS).toStrictEqual({ workspace: 'passes', search: 'passes', panel: 'passes', file: 'refused' })
  })

  for (const platform of ['darwin', 'linux'] as const) {
    describe(`resolved for ${platform}`, () => {
      const resolved = resolveShortcuts({}, platform)

      it('each bound action\'s own chord matches it, and the chord list holds exactly the passing ones', () => {
        const chords = passingChords(resolved)
        for (const action of SHORTCUT_ACTIONS) {
          const binding = resolved[action]
          if (!binding.key) continue
          expect(chordMatches(binding, pressFor(binding, platform), platform)).toBe(true)
          const listed = chords.some(chord => chord === binding)
          expect(listed).toBe(WATCHING_SHORTCUTS[action] === 'passes')
        }
      })

      it('Settings is ⌘, on macOS and Ctrl+, on Linux, and only that one', () => {
        const comma = (mods: Partial<PressedChord>): PressedChord => ({ key: ',', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods })
        if (platform === 'darwin') {
          expect(fixedMenuKeyOf(comma({ metaKey: true }), platform)).toBe('openSettings')
          expect(fixedMenuKeyOf(comma({ ctrlKey: true }), platform)).toBeNull()
        } else {
          expect(fixedMenuKeyOf(comma({ ctrlKey: true }), platform)).toBe('openSettings')
          expect(fixedMenuKeyOf(comma({ metaKey: true }), platform)).toBeNull()
          expect(fixedMenuKeyOf(comma({ metaKey: true, ctrlKey: true }), platform)).toBeNull()
        }
        expect(fixedMenuKeyOf(comma({}), platform)).toBeNull()
        for (const [name, entry] of Object.entries(FIXED_MENU_KEYS)) {
          expect(fixedMenuKeyOf(pressFor(entry.shortcut, platform), platform)).toBe(name)
        }
      })

      it('Matt\'s ruling, 2026-12-11: the focus, navigate, related and context chords are passed on to a page; bound voice chords are not', () => {
        const withVoice = resolveShortcuts({
          voiceNew: storedShortcut('v', { command: true, shift: true, option: true }),
          voiceContinue: storedShortcut('b', { command: true, shift: true, option: true }),
          dictate: storedShortcut('d', { command: true, shift: true, option: true }),
        }, platform)
        const chords = passingChords(withVoice)
        for (const action of ['focusNext', 'focusPrevious', 'navigateUp', 'navigateDown', 'navigateLeft', 'navigateRight', 'showRelated', 'contextReadout', 'contextCopy', 'contextFlag'] as ShortcutAction[]) {
          expect(withVoice[action].key, `${action} has a key on ${platform}`).not.toBe('')
          expect(chords, action).toContainEqual(withVoice[action])
        }
        for (const action of ['voiceNew', 'voiceContinue', 'dictate'] as ShortcutAction[]) expect(chords, action).not.toContainEqual(withVoice[action])
      })

      it('a rebinding keeps its side: the new chord passes or not by its action, and the old one is free', () => {
        const rebound = resolveShortcuts({
          toggleSidebar: storedShortcut('j', { command: true, option: true }),
          newTerminal: storedShortcut('k', { command: true, option: true }),
        }, platform)
        const chords = passingChords(rebound)
        expect(chords).toContainEqual(rebound.toggleSidebar)
        expect(chords).not.toContainEqual(rebound.newTerminal)
        expect(chords).not.toContainEqual(resolved.toggleSidebar)
      })
    })
  }
})

// Requirement: REQ-037: A watching screen shall refuse the quick chat shortcut, as it refuses New agent, because it would start a chat on the server.
test('T-U-26.2.28 a watching screen refuses the quick chat shortcut', () => {
  expect(WATCHING_SHORTCUTS.quickChat).toBe('refused')
  expect(passesWhileWatching('quickChat')).toBe(false)
})

// Requirement: REQ-002 AC6. Document shortcuts shall follow the blocked header controls while watching.
test('T-U-27A.2.01 refuses preview and outline on a watching screen', () => {
  expect(WATCHING_SHORTCUTS).toMatchObject({ markdownPreview: 'refused', toggleOutline: 'refused' })
})

// Requirement: REQ-002 AC6. Every catalog command shall have a watching rule.
test('T-U-27A.2.02 classifies all shortcuts including the three new actions', () => {
  expect(SHORTCUT_ACTIONS).toStrictEqual(expect.arrayContaining(['markdownPreview', 'toggleOutline', 'workspaceConfiguration']))
  expect(Object.keys(WATCHING_SHORTCUTS).sort()).toStrictEqual([...SHORTCUT_ACTIONS].sort())
})

// Requirement: REQ-003 AC3. Workspace Configuration shall be available while watching.
test('T-U-27A.3.01 passes workspace configuration while watching', () => {
  expect(WATCHING_SHORTCUTS).toMatchObject({ workspaceConfiguration: 'passes' })
})

// Requirement: REQ-022 AC6. Watching shall allow the local Keyboard Shortcuts action.
it('T-U-27D.1.03 watching permits Keyboard Shortcuts', () => {
  expect(passesWhileWatching('shortcutHelp')).toBe(true)
})
