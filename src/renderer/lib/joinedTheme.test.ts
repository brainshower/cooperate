// @vitest-environment jsdom
// Always-On Server T-I-23.2.25 (REQ-026 AC1; GAP-032, "my own themes"): the server's own
// themes are kept whole in its settings' `customThemes` (S), not in files of their own, so
// a joined screen paints the server's chosen theme from the server's list even when it is
// one only the server has, or one whose id this computer also uses for a theme of its own.
// Test Plan: always-on-server §4.7.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Theme } from '../../shared/theme'
import type { ServedSettingsView } from '../../shared/types'
import { BUILT_IN_BY_ID, DEFAULT_DARK_THEME_ID } from '../../shared/themes'
import { setServedSettings, useSettingsStore } from '../stores/settingsStore'
import { applyTheme, getActiveTheme } from './themeManager'

const base = BUILT_IN_BY_ID[DEFAULT_DARK_THEME_ID]
const themeOf = (id: string, name: string): Theme => ({ ...base, id, name })
const serversOwn = themeOf('ocean-deep', 'Ocean Deep (the server\'s)')
const mineSameId = themeOf('ocean-deep', 'Ocean Deep (this computer\'s)')

const joined = (values: ServedSettingsView['values']): ServedSettingsView =>
  ({ workspaceId: 'ws-joined', serverId: 'srv_home', serverName: 'home-mac', values, overrides: {}, reachable: true })

beforeEach(() => {
  vi.stubGlobal('electronAPI', { settingsSet: vi.fn(async () => {}), bootSnapshotWrite: vi.fn() })
  setServedSettings(null)
  useSettingsStore.setState({ customThemes: [], activeThemeId: DEFAULT_DARK_THEME_ID })
})
afterEach(() => { setServedSettings(null); vi.unstubAllGlobals() })

describe('T-I-23.2.25 the server\'s own themes on a joined screen', () => {
  it('a theme only the server has: painted from the server\'s list, this computer having none', () => {
    setServedSettings(joined({ customThemes: [serversOwn], activeThemeId: serversOwn.id }))
    applyTheme(useSettingsStore.getState().activeThemeId)
    expect(getActiveTheme().name).toBe(serversOwn.name)
  })

  it('this computer has its own theme with the same id: the server\'s is painted, not this computer\'s', () => {
    useSettingsStore.setState({ customThemes: [mineSameId] })
    setServedSettings(joined({ customThemes: [serversOwn], activeThemeId: serversOwn.id }))
    applyTheme(useSettingsStore.getState().activeThemeId)
    expect(getActiveTheme().name).toBe(serversOwn.name)
    // Working locally again: this computer's own.
    setServedSettings(null)
    applyTheme(serversOwn.id)
    expect(getActiveTheme().name).toBe(mineSameId.name)
  })
})
