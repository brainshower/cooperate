import { describe, expect, it } from 'vitest'
import { buildConnectSpec, parseSshTarget, type RemoteConnectFields } from './sshTarget'

const base: RemoteConnectFields = {
  host: '', user: '', port: '', remotePath: '',
  keyPath: '', passphrase: '', useAgent: true,
  distro: '', distroPath: '',
}

describe(buildConnectSpec, () => {
  it('builds an SSH server spec, trimming and parsing the port', () => {
    const spec = buildConnectSpec('server', {
      ...base,
      host: '  example.com ',
      user: ' ubuntu ',
      port: ' 2222 ',
      remotePath: ' /home/ubuntu/proj ',
      keyPath: ' ~/.ssh/id_ed25519 ',
      passphrase: 'hunter2',
      useAgent: true,
    })
    expect(spec).toStrictEqual({
      kind: 'server',
      host: 'example.com',
      user: 'ubuntu',
      port: 2222,
      remotePath: '/home/ubuntu/proj',
      auth: { keyPath: '~/.ssh/id_ed25519', passphrase: 'hunter2', useAgent: true },
    })
  })

  it('omits an empty port (defaults to 22 downstream) and empty optional auth', () => {
    const spec = buildConnectSpec('server', { ...base, host: 'h', user: 'u', remotePath: '/p' })
    expect(spec).toMatchObject({ kind: 'server', port: undefined })
    if (spec.kind === 'server') {
      expect(spec.auth?.keyPath).toBeUndefined()
      expect(spec.auth?.passphrase).toBeUndefined()
    }
  })

  it('keeps an SSH config alias without requiring an explicit user', () => {
    const spec = buildConnectSpec('server', { ...base, host: 'corp-bastion', remotePath: '/srv/project' })
    expect(spec).toMatchObject({ kind: 'server', host: 'corp-bastion', user: '' })
  })

  it('builds a WSL spec ignoring server fields', () => {
    const spec = buildConnectSpec('wsl', { ...base, host: 'ignored', distro: ' Ubuntu-22.04 ', distroPath: ' /home/me/proj ' })
    expect(spec).toStrictEqual({ kind: 'wsl', distro: 'Ubuntu-22.04', distroPath: '/home/me/proj' })
  })

  it.each(['~/project', 'home/user/project', 'cwd'])(
    'rejects a relative WSL path (%s)',
    (distroPath) => {
      expect(() => buildConnectSpec('wsl', { ...base, distro: 'Ubuntu', distroPath }))
        .toThrow('Remote workspace path must be an absolute POSIX path')
    },
  )

  it('rejects a relative SSH path', () => {
    expect(() => buildConnectSpec('server', { ...base, host: 'h', user: 'u', remotePath: 'project' }))
      .toThrow('Remote workspace path must be an absolute POSIX path')
  })
})

describe(parseSshTarget, () => {
  it('bare host', () => {
    expect(parseSshTarget('example.com')).toStrictEqual({ user: undefined, host: 'example.com', port: undefined })
  })

  it('user@host', () => {
    expect(parseSshTarget('ubuntu@example.com')).toStrictEqual({ user: 'ubuntu', host: 'example.com', port: undefined })
  })

  it('user@host:port', () => {
    expect(parseSshTarget('ubuntu@example.com:2222')).toStrictEqual({ user: 'ubuntu', host: 'example.com', port: '2222' })
  })

  it('trims surrounding whitespace', () => {
    expect(parseSshTarget('  ubuntu@example.com  ')).toStrictEqual({ user: 'ubuntu', host: 'example.com', port: undefined })
  })

  it('a pasted ssh command with -p before the target', () => {
    expect(parseSshTarget('ssh -p 2222 ubuntu@example.com')).toStrictEqual({ user: 'ubuntu', host: 'example.com', port: '2222' })
  })

  it('a pasted ssh command with the flag after the target', () => {
    expect(parseSshTarget('ssh ubuntu@example.com -p 2022')).toStrictEqual({ user: 'ubuntu', host: 'example.com', port: '2022' })
  })

  it('empty input yields no parts', () => {
    expect(parseSshTarget('   ')).toStrictEqual({})
  })
})
