// @vitest-environment jsdom
// Always-On Server REQ-026 AC3, AC4 (GAP-034): what a window tells main for the
// native menu's shortcuts and the boot theme's front workspace.
import { describe, it, expect } from 'vitest'
import { menuShortcutsFor } from './menuShortcutsFollower'
import { bootFrontOf } from './hooks/useThemeAndScaleHydration'

describe('the menu\'s shortcuts and the boot front while joined (GAP-034, T-I-23.2.26)', () => {
  it('a joined workspace in front: the server\'s shortcuts (this window\'s S value); else null, this computer\'s', () => {
    const servers = { contextReadout: { key: 'k' } }
    expect(menuShortcutsFor({ _served: { workspaceId: 'w' }, customShortcuts: servers })).toBe(servers)
    expect(menuShortcutsFor({ _served: null, customShortcuts: servers })).toBeNull()
  })

  it('the boot front: a joined workspace once its server\'s settings are shown; null for this computer\'s; unknown before', () => {
    const joined = 'cooperate-runtime://srv_1/home/me/project'
    expect(bootFrontOf(joined, 'w', 'w')).toBe(joined)
    expect(bootFrontOf(joined, 'w', undefined)).toBeUndefined()
    expect(bootFrontOf('/Users/me/project', 'w', undefined)).toBeNull()
    expect(bootFrontOf(undefined, undefined, undefined)).toBeUndefined()
  })
})
