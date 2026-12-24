// T-U-23.2.32 — the joining app names the server in control by the name the server
// sent at the join, else by what we connect with; never an id (Matt, 2026-12-08).
// Test Plans: always-on-server §4.5.2, always-on-server-fixes §4.6.7
import { describe, expect, it, vi } from 'vitest'

const connection = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ id: 'ws', rootPath: 'x', connection: connection.value }) }))

import { joinedControlView, joinedUnsavedElsewhere } from './joinedControl'

const server = { kind: 'server', runtimeId: 'srv_a', host: 'mini.local', user: 'matt', remotePath: '/w' }

describe('T-U-23.2.32 the server named on a joined screen', () => {
  it('by the name it sent at the join', () => {
    connection.value = { ...server, serverName: 'Home Mac' }
    expect(joinedControlView({ inControl: false, holderName: '', holderIsServer: true, lost: true }, 'ws')).toStrictEqual({ inControl: false, holderName: 'Home Mac', lost: true })
  })

  it('the server\'s own name from its view wins over what we connect with; with neither, the address', () => {
    connection.value = { ...server }
    expect(joinedControlView({ inControl: false, holderName: 'Studio', holderIsServer: true, lost: false }, 'ws').holderName).toBe('Studio')
    expect(joinedControlView({ inControl: false, holderName: null, holderIsServer: true, lost: false }, 'ws').holderName).toBe('matt@mini.local')
  })

  it('another joined computer keeps its own name; in control or a malformed view shows nothing', () => {
    connection.value = { ...server, serverName: 'Home Mac' }
    expect(joinedControlView({ inControl: false, holderName: 'Work Laptop', lost: false }, 'ws').holderName).toBe('Work Laptop')
    expect(joinedControlView({ inControl: true, holderName: null, lost: false }, 'ws')).toStrictEqual({ inControl: true, holderName: null, lost: false })
    expect(joinedControlView(null, 'ws')).toStrictEqual({ inControl: true, holderName: null, lost: false })
  })
})

// T-U-23.3.22 — the screens with unsaved edits a joined server sends, named as the strip names
// them (REQ-017, GAP-039): the server by the name it sent, else the join's, else the address.
describe('T-U-23.3.22 screens with unsaved edits, named on a joined screen', () => {
  it('the server by its own name, else by the join\'s; another screen by its own; malformed entries are left out', () => {
    connection.value = { ...server, serverName: 'Home Mac' }
    expect(joinedUnsavedElsewhere([
      { name: 'Studio', isServer: true, panelIds: ['a'] },
      { name: '', isServer: true, panelIds: ['b'] },
      { name: 'Work Laptop', panelIds: ['a', 7] },
      { name: 'Empty', panelIds: [] },
      null,
      { panelIds: ['c'] },
    ], 'ws')).toStrictEqual([
      { name: 'Studio', isServer: true, panelIds: ['a'] },
      { name: 'Home Mac', isServer: true, panelIds: ['b'] },
      { name: 'Work Laptop', panelIds: ['a'] },
    ])
    connection.value = { ...server }
    expect(joinedUnsavedElsewhere([{ isServer: true, panelIds: ['a'] }], 'ws')).toStrictEqual([{ name: 'matt@mini.local', isServer: true, panelIds: ['a'] }])
    expect(joinedUnsavedElsewhere('not a list', 'ws')).toStrictEqual([])
  })
})
