// T-U-23.2.32 — computers are named by the operating system's computer name, with
// the host name as the fallback, never an id (Matt, 2026-12-08; Build Spec C-16
// "Naming"). The commands are stubbed: no real `scutil` runs here.
// Test Plan: always-on-server §4.5.2

import { describe, expect, it, vi } from 'vitest'
import { readComputerName } from './computerName'

const real = { env: {}, hostname: () => 'matts-mbp.local' }

describe('T-U-23.2.32 computer name', () => {
  it('macOS: the ComputerName from scutil', async () => {
    const run = vi.fn(async () => 'Sam’s MacBook Pro\n')
    await expect(readComputerName({ ...real, platform: 'darwin', run })).resolves.toBe('Sam’s MacBook Pro')
    expect(run).toHaveBeenCalledWith('scutil', ['--get', 'ComputerName'])
  })

  it('macOS: scutil fails or says nothing: the host name without .local', async () => {
    await expect(readComputerName({ ...real, platform: 'darwin', run: async () => { throw new Error('no scutil') } })).resolves.toBe('matts-mbp')
    await expect(readComputerName({ ...real, platform: 'darwin', run: async () => '  \n' })).resolves.toBe('matts-mbp')
  })

  it('Linux: the static hostname, else /etc/hostname, else the host name', async () => {
    await expect(readComputerName({ ...real, platform: 'linux', run: async () => 'mini-linux\n' })).resolves.toBe('mini-linux')
    const fail = async () => { throw new Error('no hostnamectl') }
    await expect(readComputerName({ ...real, platform: 'linux', run: fail, readText: async () => 'from-file\n' })).resolves.toBe('from-file')
    await expect(readComputerName({ ...real, platform: 'linux', run: fail, readText: fail })).resolves.toBe('matts-mbp')
  })

  it('other platforms: the host name', async () => {
    const run = vi.fn(async () => 'x')
    await expect(readComputerName({ ...real, platform: 'win32', run })).resolves.toBe('matts-mbp')
    expect(run).not.toHaveBeenCalled()
  })

  it('control characters are dropped and the name is capped', async () => {
    const long = `a\u0007b${'c'.repeat(200)}`
    const name = await readComputerName({ ...real, platform: 'darwin', run: async () => long })
    expect(name.startsWith('abc')).toBe(true)
    expect(name).toHaveLength(100)
  })

  it('under test: the stub names the copy; without one the host name, never the real command', async () => {
    const run = vi.fn(async () => 'real')
    await expect(readComputerName({ env: { CATE_E2E: '1', CATE_E2E_COMPUTER_NAME: 'Test Laptop' }, platform: 'darwin', run, hostname: () => 'h' })).resolves.toBe('Test Laptop')
    await expect(readComputerName({ env: { VITEST: 'true' }, platform: 'darwin', run, hostname: () => 'h.local' })).resolves.toBe('h')
    await expect(readComputerName({ env: { CATE_E2E_COMPUTER_NAME: '' }, platform: 'darwin', run, hostname: () => 'h' })).resolves.toBe('h')
    expect(run).not.toHaveBeenCalled()
  })
})
