// The chooser's "open now" workspaces as main tells them — Phase 23.4 (Remote Works Like Local REQ-022 AC1, REQ-026)
// Test Plan: remote-works-like-local §4.5.6
import { describe, expect, it } from 'vitest'
import type { ServerRuntimeConnection } from '../shared/workspaceChooser'
import { openNow } from './chooserOpenWorkspaces'

const records = [
  { id: 'rec-1', serverId: 'srv-identity', runtimeIds: ['srv_aaa'], addresses: [{ host: 'studio.local' }] },
  { id: 'rec-2', runtimeIds: ['srv_bbb'], addresses: [{ host: 'box.lan', port: 2222 }] },
]
const label = (record: { addresses: Array<{ host: string; port?: number }> }) => record.addresses[0]!.host
const connection = (extra: Partial<ServerRuntimeConnection>): ServerRuntimeConnection =>
  ({ kind: 'server', runtimeId: 'srv_zzz', host: 'old-box.lan', user: 'sam', remotePath: '/srv/x', ...extra }) as ServerRuntimeConnection

describe('the open workspaces', () => {
  it('T-I-23.4.22 a server workspace is matched to its record by runtime id: its server, record and folder (decoded)', () => {
    const root = 'cooperate-runtime://srv_aaa/srv/Design%20Files'
    const open = openNow(new Map([[1, ['/work/notes', root]], [2, ['/work/other']]]), 1, records, () => undefined, label)
    expect(open).toStrictEqual([
      { rootPath: '/work/notes', thisWindow: true },
      { rootPath: root, thisWindow: true, server: 'studio.local', serverId: 'rec-1', folder: '/srv/Design Files' },
      { rootPath: '/work/other', thisWindow: false },
    ])
  })

  it('T-I-23.4.22 matched by the server\'s identity when its runtime id is new; the folder is the connection\'s', () => {
    const root = 'cooperate-runtime://srv_new/home/sam/site'
    const open = openNow(new Map([[1, [root]]]), 2, records, () => connection({ runtimeId: 'srv_new', serverId: 'srv-identity', serverFolder: '/home/sam/site' }), label)
    expect(open).toStrictEqual([{ rootPath: root, thisWindow: false, server: 'studio.local', serverId: 'rec-1', folder: '/home/sam/site' }])
  })

  it('T-I-23.4.22 no record here: named by its own address (the port when not 22), with no record or folder', () => {
    const root = 'cooperate-runtime://srv_zzz/srv/x'
    expect(openNow(new Map([[1, [root]]]), 1, records, () => connection({ port: 2200 }), label))
      .toStrictEqual([{ rootPath: root, thisWindow: true, server: 'old-box.lan:2200' }])
    expect(openNow(new Map([[1, [root]]]), 1, records, () => connection({}), label)[0]!.server).toBe('old-box.lan')
  })

  it('T-I-23.4.22 no record and no connection known: left plain, never guessed', () => {
    const root = 'cooperate-runtime://srv_zzz/srv/x'
    expect(openNow(new Map([[1, [root]]]), 1, records, () => undefined, label)).toStrictEqual([{ rootPath: root, thisWindow: true }])
  })
})
