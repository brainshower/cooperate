// Command names — action labels, variants and locale integrity
// Test Plan: hotkey-review §4.2
import { expect, test } from 'vitest'
import { shortcutLabel } from './labels'
import common from './locales/en/common.json'
import canvas from './locales/en/canvas.json'
import main from './locales/en/main.json'

const commands = {
  newEditor: 'New Document', newAgent: 'New Agent Chat', closePanel: 'Close Panel',
  closeWorkspace: 'Close Workspace', newWorkspaceWindow: 'New Window for Workspace',
  nextCanvas: 'Next Canvas', previousCanvas: 'Previous Canvas',
  switchWorkspaceWindow: 'Switch Workspace Across CoOperate Windows',
  toggleSidebar: 'Show or Hide Sidebar', toggleMinimap: 'Show or Hide Minimap', toggleFileExplorer: 'Show or Hide Files',
  toggleSearch: 'Search Inside Files', commandPalette: 'Find Command, Setting, or File',
  focusNext: 'Next Window', focusPrevious: 'Previous Window', releaseToCanvas: 'Back to the Canvas',
  zoomToFit: 'Zoom to Fit All Windows', zoomToSelection: 'Zoom to Focused Window', fitToContents: 'Fit Window to Contents',
  deleteNode: 'Delete Focused Window', toggleTool: 'Select or Hand Tool', navigateUp: 'Move to Window Above',
  navigateDown: 'Move to Window Below', navigateLeft: 'Move to Window Left', navigateRight: 'Move to Window Right',
  tidyUp: 'Tidy Up Section', voiceNew: 'New Voice Conversation', voiceContinue: 'Continue Voice Conversation',
  dictate: 'Dictate', markdownPreview: 'Preview Markdown', toggleOutline: 'Show or Hide Outline', workspaceConfiguration: 'Workspace Configuration',
}
const labels = JSON.stringify([common.actions, Object.values(common.panels).map(p => 'new' in p ? p.new : p.label),
  common.commandPalette, canvas.docking.newTab, canvas.toolbar, canvas.section, main.menu])

// Requirement: REQ-011 AC1. Each action shall resolve to its published name.
test('T-U-27B.1.01 resolves the English command catalogue', () => {
  const ids = Object.keys(commands) as (keyof typeof commands)[]
  expect(Object.fromEntries(ids.map(id => [id, shortcutLabel(id)]))).toStrictEqual(commands)
})

// Requirement: REQ-011 AC1. Alternate menu and toolbar entries shall use the same names.
test('T-U-27B.1.02 removes obsolete command names from menus and creation labels', () => {
  expect(labels).not.toMatch(/"(?:New Editor|New Chat|Next Workspace in This Window|Previous Workspace in This Window|Switch Workspace Across Windows|Toggle Sidebar|Toggle Minimap|Toggle File Explorer|Search Workspace|Command Palette|Switch to (?:Next|Previous) Panel|Release to Canvas|Zoom to Fit All Panels|Zoom to Focused Panel|Fit to Contents|Delete Focused Panel|Toggle Select \/ Hand Tool|Navigate to Panel \w+|Tidy Up|Voice: (?:new|continue) conversation|Dictation|Open global settings|Open workspace configuration)(?:…|\.\.\.)?"/)
})

// Requirement: REQ-011 AC3. Desktop window commands shall interpolate the application name.
test('T-U-27B.1.03 uses the brand variable in both desktop window names', () => {
  expect(main.menu.file.closeWindow).toBe('Close {{appName}} Window')
  expect(main.menu.window.switchWorkspaceWindow).toContain('Across {{appName}} Windows')
  expect(common.actions.switchWorkspaceWindow).toContain('Across {{appName}} Windows')
})

// Requirement: REQ-012 AC4. Command labels shall omit written-in key strings and toolbar key placeholders.
test('T-U-27B.2.05 keeps keys out of command translations', () => {
  expect(labels).not.toMatch(/[⌘⌥⇧⌃]|Ctrl\+/)
  expect(JSON.stringify(canvas.toolbar)).not.toContain('{{key}}')
})
