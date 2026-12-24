import { describe, expect, it } from 'vitest'
import type { RemoteConnectSpec, RuntimeConnection } from './types'
import {
  isRemoteRuntimeConnection,
  remoteConnectSpecFromConnection,
  runtimeConnectionFromSpec,
  runtimeConnectionLabel,
  runtimeConnectionPath,
  runtimeServerName,
} from './runtimeConnection'

describe('runtimeConnection', () => {
  const serverSpec: RemoteConnectSpec = {
    kind: 'server',
    host: 'example.test',
    user: 'cate',
    port: 2222,
    remotePath: '/srv/project',
    auth: { keyPath: '/secret/key', passphrase: 'secret' },
  }

  it('names a joined server by its computer name from the join, else by its address (C-16 naming rule, DGAP-015)', () => {
    const connection = runtimeConnectionFromSpec('srv_1', serverSpec)
    expect(runtimeServerName(connection)).toBe('cate@example.test')
    expect(runtimeServerName({ ...connection, kind: 'server', serverName: 'home-mac' } as never)).toBe('home-mac')
    expect(runtimeServerName({ ...connection, kind: 'server', serverName: '' } as never)).toBe('cate@example.test')
  })

  it('treats absent and explicit local records as local', () => {
    expect(isRemoteRuntimeConnection(undefined)).toBe(false)
    expect(isRemoteRuntimeConnection({ kind: 'local' })).toBe(false)
  })

  it('round-trips server transport fields without persisting auth', () => {
    const connection = runtimeConnectionFromSpec('srv_1', serverSpec)
    expect(runtimeConnectionPath(connection)).toBe('/srv/project')
    expect(runtimeConnectionLabel(connection)).toBe('cate@example.test')
    expect(remoteConnectSpecFromConnection(connection)).toStrictEqual({
      kind: 'server',
      host: 'example.test',
      user: 'cate',
      port: 2222,
      remotePath: '/srv/project',
    })
  })

  it('adapts WSL records consistently', () => {
    const connection = runtimeConnectionFromSpec('wsl_1', {
      kind: 'wsl',
      distro: 'Ubuntu',
      distroPath: '/home/cate/project',
    })
    expect(isRemoteRuntimeConnection(connection)).toBe(true)
    expect(runtimeConnectionPath(connection)).toBe('/home/cate/project')
    expect(runtimeConnectionLabel(connection)).toBe('Ubuntu')
    expect(remoteConnectSpecFromConnection(connection)).toStrictEqual({
      kind: 'wsl',
      distro: 'Ubuntu',
      distroPath: '/home/cate/project',
    })
  })

  it('labels a config-owned user without a leading @', () => {
    expect(runtimeConnectionLabel({
      kind: 'server',
      host: 'corp-bastion',
      user: '',
      remotePath: '/srv/project',
    })).toBe('corp-bastion')
  })

  it('narrows stored connection unions', () => {
    const connection: RuntimeConnection = { kind: 'local' }
    expect(isRemoteRuntimeConnection(connection)).toBe(false)
  })
})
