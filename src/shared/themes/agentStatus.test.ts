import { expect, test } from 'vitest'
import { BASE_DARK, BASE_LIGHT } from './base'
import { BUILT_IN_THEMES } from './index'
test('T-U-051 T-U-052 every theme has four distinct status tokens matching existing green and red', () => {
  for (const theme of BUILT_IN_THEMES) {
    const colors = { ...(theme.type === 'light' ? BASE_LIGHT : BASE_DARK), ...theme.app }
    expect(colors['status-working'], theme.id).toBe(colors['activity-green'])
    expect(colors['status-failed'], theme.id).toBe(colors['git-deleted'])
    expect(colors['status-needs-input'], theme.id).toBe(theme.type === 'light' ? '#c2560f' : '#ff7a1a')
    expect(new Set(['status-working', 'status-waiting', 'status-needs-input', 'status-failed'].map(key => colors[key as keyof typeof colors])).size).toBe(4)
  }
})
