// T-U-23.2.22 (Always-On Server REQ-026): every setting has a side, matching
// configuration-ownership.md's sorted tables, read from the document itself.
// Test Plans: always-on-server §4.5.4, always-on-server §4.7.1, optimization-capture §4.4.1, agent-ui-redesign §5.2
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, test } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from './types'
import { SETTING_SIDES, changeableFromScreen, effectiveSettings, servedKeys, settingSide, settingsWithoutSide } from './settingSides'

const OWNERSHIP_DOC = path.resolve(__dirname, '../../src/test/fixtures/configuration-ownership.md')

/** Every table row of the document, as its trimmed cells (rule rows left out). */
function ownershipRows(markdown: string): string[][] {
  return markdown.split('\n')
    .filter(line => line.startsWith('|') && !/^\|[-| ]+\|$/.test(line.trim()))
    .map(line => line.trim().slice(1, -1).split('|').map(cell => cell.trim()))
}

/** The side a row's last cell names: "S, 1", "D, 2", "D-override, 5" in "App settings,
 *  section by section"; "**Server**", "**Server**, device may override", "**Device**" in
 *  "Lists and history". */
function docSide(cell: string): string {
  if (/^D-override\b/.test(cell) || /^\*\*Server\*\*, device may override/.test(cell)) return 'D-override'
  if (/^S\b/.test(cell) || /^\*\*Server\*\*/.test(cell)) return 'S'
  if (/^D\b/.test(cell) || /^\*\*Device\*\*/.test(cell)) return 'D'
  return `unknown: ${cell}`
}

/** Where each setting is in configuration-ownership.md: the row's first cell, and words
 *  of its second cell naming the setting. */
const DOC_ROW: Record<keyof AppSettings, [string, string]> = {
  optimizationCapture: ['Advanced', 'Optimization capture'],
  warnBeforeQuit: ['General', 'Warn before quit'],
  acceptConnections: ['General', 'let other computers connect'],
  notificationsEnabled: ['General', 'notifications'],
  notifyOnlyWhenUnfocused: ['General', 'only when not in front'],
  telemetryNoticeAcknowledgedVersion: ['General', 'privacy notice'],
  onboardingCompleted: ['General', 'first-run onboarding'],
  betaUpdatesEnabled: ['General', 'receive beta builds'],
  activeThemeId: ['Appearance', 'Which theme'],
  systemLightThemeId: ['Appearance', 'the light and dark pair'],
  systemDarkThemeId: ['Appearance', 'the light and dark pair'],
  toolbarPosition: ['Appearance', 'toolbar position'],
  uiScale: ['Appearance', 'interface size'],
  tabTextScale: ['Appearance', 'tab and canvas text sizes'],
  canvasTextScale: ['Appearance', 'tab and canvas text sizes'],
  editorFontSize: ['Appearance', 'editor, preview and terminal fonts'],
  editorFontFamily: ['Appearance', 'editor, preview and terminal fonts'],
  markdownPreviewFontSize: ['Appearance', 'editor, preview and terminal fonts'],
  terminalFontFamily: ['Appearance', 'editor, preview and terminal fonts'],
  terminalFontSize: ['Appearance', 'editor, preview and terminal fonts'],
  captionTextSize: ['Appearance', 'caption size'],
  captionHighContrast: ['Appearance', 'caption size and contrast'],
  customThemes: ['Appearance', 'My own themes'],
  agentDefaultModel: ['AI', 'Default model'],
  agentDefaultThinkingLevel: ['AI', 'default thinking level'],
  agentSleepMinutes: ['AI', 'idle agent waits'],
  searchProvider: ['AI', 'Web search provider'],
  agentCollapseFinishedWork: ['AI', 'Collapse finished work'],
  agentDetailsDefault: ['AI', 'Details'],
  agentTextWidth: ['AI', 'Width'],
  agentTimeline: ['AI', 'Timeline'],
  agentTimelineModel: ['AI', 'Timeline model'],
  voiceSpeechChain: ['Voice', 'Speech services'],
  voiceSpeechChainChosen: ['Voice', 'Speech services'],
  voiceLiveWords: ['Voice', 'Show words as you speak'],
  voiceModel: ['Voice', 'voice model'],
  voiceSendImmediately: ['Voice', 'send immediately'],
  voiceInputDeviceId: ['Voice', 'Input device'],
  voiceSoundsEnabled: ['Voice', 'play sounds'],
  voiceFinishedChime: ['Voice', 'chimes'],
  voiceDeckFolded: ['Voice', 'voice deck folded'],
  zoomSpeed: ['Canvas', 'Zoom speed'],
  showMinimap: ['Canvas', 'minimap'],
  snapToGrid: ['Canvas', 'snap to grid'],
  autoFocusLargestVisibleNode: ['Canvas', 'auto-focus largest panel'],
  placementPicker: ['Canvas', 'suggest where new panels go'],
  showWorktreeTerritory: ['Canvas', 'show worktree territory'],
  browserHomepage: ['Browser', 'Homepage'],
  browserSearchEngine: ['Browser', 'search engine'],
  browserNewTabBehavior: ['Browser', 'new tab opens'],
  terminalLinkOpenTarget: ['Browser', 'open links from terminals'],
  browserProxyUrl: ['Browser', 'Proxy'],
  enabledExtensions: ['Extensions', 'Installed and enabled extensions'],
  extensionCatalogSources: ['Extensions', 'Installed and enabled extensions'],
  extensionSideloadPaths: ['Extensions', 'Installed and enabled extensions'],
  customShortcuts: ['Keyboard shortcuts', 'Custom shortcuts'],
  defaultShellPath: ['Terminal', 'Default shell'],
  terminalScrollback: ['Terminal', 'how many lines it keeps'],
  autoSuspendIdleTerminals: ['Terminal', 'suspend idle background terminals'],
  terminalScrollSpeed: ['Terminal', 'Scroll speed'],
  terminalContrast: ['Terminal', 'text contrast'],
  terminalCursorBlink: ['Terminal', 'blinking cursor'],
  terminalOptionIsMeta: ['Terminal', 'Option as Meta'],
  cliEnabled: ['Terminal agents', 'Let terminal agents control'],
  cliBrowserReadEnabled: ['Terminal agents', 'each permission'],
  cliBrowserNavigateEnabled: ['Terminal agents', 'each permission'],
  cliBrowserControlEnabled: ['Terminal agents', 'each permission'],
  cliTerminalReadEnabled: ['Terminal agents', 'each permission'],
  cliTerminalInputEnabled: ['Terminal agents', 'each permission'],
  cliPanelReadEnabled: ['Terminal agents', 'each permission'],
  cliPanelControlEnabled: ['Terminal agents', 'each permission'],
  cliEditorReadEnabled: ['Terminal agents', 'each permission'],
  cliEditorControlEnabled: ['Terminal agents', 'each permission'],
  cliNotifyEnabled: ['Terminal agents', 'each permission'],
  cliAgentReadEnabled: ['Terminal agents', 'each permission'],
  cliAgentControlEnabled: ['Terminal agents', 'each permission'],
  cliWorkspaceReadEnabled: ['Terminal agents', 'each permission'],
  cliSearchEnabled: ['Terminal agents', 'each permission'],
  cliToolsReadEnabled: ['Terminal agents', 'each permission'],
  cliToolsControlEnabled: ['Terminal agents', 'each permission'],
  sidebarLayout: ['Sidebar arrangement', 'sidebar.json'],
  showFileExplorerOnLaunch: ['Sidebar', 'Show the file tree on launch'],
  fileExplorerShowDotFiles: ['Files', 'Show dot files'],
  fileExplorerShowModifiedTimes: ['Files', 'Show last-updated times'],
  worktreeTerritoryChoice: ['Advanced', 'Worktree territories'],
  closeWorktreePanelsOnDelete: ['Advanced', 'close panels when discarding'],
  disableGpuRasterization: ['Advanced', 'Disable GPU text rendering'],
}

describe('T-U-23.2.22 setting sides', () => {
  it('gives every setting in DEFAULT_SETTINGS a side, and none that is not a setting', () => {
    expect(Object.keys(SETTING_SIDES).sort()).toStrictEqual(Object.keys(DEFAULT_SETTINGS).sort())
    for (const side of Object.values(SETTING_SIDES)) expect(['S', 'D', 'D-override']).toContain(side)
  })

  it('a new setting without a side is caught: DEFAULT_SETTINGS has none, and one added is named', () => {
    expect(settingsWithoutSide(DEFAULT_SETTINGS)).toStrictEqual([])
    expect(settingsWithoutSide({ ...DEFAULT_SETTINGS, someNewSetting: true })).toStrictEqual(['someNewSetting'])
  })

  it('matches configuration-ownership.md, read from the document: each setting\'s row and the side written there', () => {
    const rows = ownershipRows(readFileSync(OWNERSHIP_DOC, 'utf8'))
    // Every setting is placed in the document; a setting added to DEFAULT_SETTINGS
    // with no row here fails (and the typecheck, through the Record's keys).
    expect(Object.keys(DOC_ROW).sort()).toStrictEqual(Object.keys(DEFAULT_SETTINGS).sort())
    for (const [key, [first, phrase]] of Object.entries(DOC_ROW) as Array<[keyof AppSettings, [string, string]]>) {
      const row = rows.find(cells => cells[0] === first && cells[1]?.toLowerCase().includes(phrase.toLowerCase()))
      expect(row, `${key}: the document has a "${first}" row naming "${phrase}"`).toBeDefined()
      expect([key, settingSide(key)]).toStrictEqual([key, docSide(row!.at(-1)!)])
    }
  })

  it('a screen may change only S settings the server serves; never a D, a D-override or the server switch', () => {
    expect(changeableFromScreen('agentDefaultModel')).toBe(true)
    expect(changeableFromScreen('acceptConnections')).toBe(false)
    expect(changeableFromScreen('activeThemeId')).toBe(false)
    expect(changeableFromScreen('disableGpuRasterization')).toBe(false)
    expect(changeableFromScreen('enabledExtensions')).toBe(false)
    expect(changeableFromScreen('notASetting')).toBe(false)
    expect(servedKeys()).not.toContain('voiceInputDeviceId')
    expect(servedKeys()).toContain('activeThemeId')
  })

  it('composes what a joined window shows: S the server\'s, D-override the server\'s unless overridden, D this computer\'s', () => {
    const local = { ...DEFAULT_SETTINGS, activeThemeId: 'cooperate-light', agentDefaultModel: null, disableGpuRasterization: true, agentCollapseFinishedWork: true }
    const server = { activeThemeId: 'cooperate-dark', agentDefaultModel: { provider: 'p', model: 'm' }, agentCollapseFinishedWork: false, disableGpuRasterization: false } as Partial<AppSettings>
    const shown = effectiveSettings(local, server, {})
    expect(shown.agentDefaultModel).toStrictEqual({ provider: 'p', model: 'm' })
    expect(shown.activeThemeId).toBe('cooperate-dark')
    expect(shown.agentCollapseFinishedWork).toBe(false)
    // A D value the server sent anyway is never used.
    expect(shown.disableGpuRasterization).toBe(true)
    const overridden = effectiveSettings(local, server, { activeThemeId: 'cooperate-light', agentDefaultModel: null } as Partial<AppSettings>)
    expect(overridden.activeThemeId).toBe('cooperate-light')
    // An "override" of an S setting means nothing.
    expect(overridden.agentDefaultModel).toStrictEqual({ provider: 'p', model: 'm' })
    // Working locally: this computer's, as is.
    expect(effectiveSettings(local, null, { activeThemeId: 'x' })).toBe(local)
  })
})

describe('T-U-23.2.20 the sidebar follows me (REQ-022 AC1, part)', () => {
  it('joined, the sidebar arrangement is the server\'s unless this computer overrides it', () => {
    const local = { ...DEFAULT_SETTINGS, sidebarLayout: { here: true } as unknown as AppSettings['sidebarLayout'] }
    const serverLayout = { server: true } as unknown as AppSettings['sidebarLayout']
    expect(effectiveSettings(local, { sidebarLayout: serverLayout }, {}).sidebarLayout).toBe(serverLayout)
    const own = { own: true } as unknown as AppSettings['sidebarLayout']
    expect(effectiveSettings(local, { sidebarLayout: serverLayout }, { sidebarLayout: own }).sidebarLayout).toBe(own)
    expect(effectiveSettings(local, null, {}).sidebarLayout).toBe(local.sidebarLayout)
  })
})


test('T-U-24.1.37 keeps optimization capture settings on the recording computer', () => {
  expect(settingSide('optimizationCapture')).toBe('D')
  expect(servedKeys()).not.toContain('optimizationCapture')
  expect(DEFAULT_SETTINGS.optimizationCapture).toStrictEqual({
    enabled: false, folder: null, retentionDays: 30, sizeCapBytes: 5_000_000_000,
  })
})

test('T-U-26.1.08 view defaults start hidden and medium and allow device overrides', () => {
  expect(DEFAULT_SETTINGS).toMatchObject({ agentDetailsDefault: 'hidden', agentTextWidth: 'medium' })
  expect(SETTING_SIDES).toMatchObject({ agentDetailsDefault: 'D-override', agentTextWidth: 'D-override' })
})

test('T-U-26.1.72 timeline starts on with the default model and belongs to the server', () => {
  expect(DEFAULT_SETTINGS).toMatchObject({ agentTimeline: true, agentTimelineModel: null })
  expect(SETTING_SIDES).toMatchObject({ agentTimeline: 'S', agentTimelineModel: 'S' })
})
