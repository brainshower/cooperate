// Test Plan: cooperate-rename §4.1.4, cooperate-rename §4.4.2
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'

const processMocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  execFileP: vi.fn(),
}))

vi.mock('child_process', async () => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process')
  Object.defineProperty(processMocks.execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: processMocks.execFileP,
    configurable: true,
  })
  return { ...actual, spawn: processMocks.spawn, execFile: processMocks.execFile }
})
vi.mock('../../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../runtimeArtifacts', () => ({
  ensureLocalTarball: vi.fn(),
  isRuntimeDevMode: () => false,
  isRuntimeTarget: (target: string) => ['linux-x64', 'linux-arm64'].includes(target),
  localTarballIfPresent: () => null,
  releaseUrl: () => 'https://example.invalid/runtime.tgz',
  tarballHash: vi.fn(),
  localRuntimeBundlePath: () => null,
  canSupplyServerProgram: () => true,
  shippedRuntimeTarget: () => 'linux-x64',
  RUNTIME_TARGETS: ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'],
}))

import { WslTransport } from './wslTransport'
import { SWAPPED_BRAND, swappedBrandModule, SWAPPED_PINNED } from '../../../test/brandSwap'
import { BRAND } from '../../../shared/brand'
const TEST_HOME_DIR = BRAND.pinned.homeDirName

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  kill = vi.fn(() => true)
}

function execResult(stdout = '', stderr = ''): { stdout: string; stderr: string } {
  return { stdout, stderr }
}

beforeEach(() => {
  processMocks.spawn.mockReset()
  processMocks.execFileP.mockReset().mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes('uname')) return execResult('x86_64\n')
    if (args.includes('echo $HOME')) return execResult('/home/tester\n')
    if (removedTag(args.at(-1) ?? '')) return execResult(`${removedTag(args.at(-1) ?? '')}\n`)
    return execResult('')
  })
})

describe(WslTransport, () => {
  it('constructs distro-scoped probe commands and caches platform/home discovery', async () => {
    const transport = new WslTransport({ distro: 'Ubuntu-24.04', root: '/work', id: 'runtime-1' })

    await expect(transport.isInstalled('1.2.3')).resolves.toBe(false)
    await expect(transport.isInstalled('1.2.3')).resolves.toBe(false)

    expect(processMocks.execFileP.mock.calls.filter(([, args]) => args.includes('uname'))).toHaveLength(1)
    expect(processMocks.execFileP.mock.calls.filter(([, args]) => args.includes('echo $HOME'))).toHaveLength(1)
    for (const [file, args] of processMocks.execFileP.mock.calls) {
      expect(file).toBe('wsl.exe')
      expect(args.slice(0, 3)).toStrictEqual(['-d', 'Ubuntu-24.04', '-e'])
    }
    expect(processMocks.execFileP).toHaveBeenCalledWith('wsl.exe', [
      '-d', 'Ubuntu-24.04', '-e', 'sh', '-c',
      expect.stringContaining(`'/home/tester/${TEST_HOME_DIR}/runtime/1.2.3/linux-x64'/runtime/bin/node`),
    ])
  })

  it('forwards frames and process events, with all daemon launch arguments kept as argv', async () => {
    const child = new FakeChild()
    processMocks.spawn.mockReturnValue(child)
    const transport = new WslTransport({
      distro: 'Ubuntu',
      root: "/work/it's safe",
      id: 'runtime-2',
      idleSuspend: true,
    })
    await transport.isInstalled('2.0.0')

    const channel = await transport.launch()

    expect(processMocks.spawn).toHaveBeenCalledWith('wsl.exe', [
      '-d', 'Ubuntu', '-e',
      `/home/tester/${TEST_HOME_DIR}/runtime/2.0.0/linux-x64/runtime/bin/node`,
      `/home/tester/${TEST_HOME_DIR}/runtime/2.0.0/linux-x64/runtime.cjs`,
      '--root', "/work/it's safe",
      '--id', 'runtime-2',
      '--idle-suspend',
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    const writes: Buffer[] = []
    child.stdin.on('data', (chunk) => writes.push(chunk))
    channel.write('{"id":1}\n')
    expect(Buffer.concat(writes).toString()).toBe('{"id":1}\n')

    const data = vi.fn()
    const stderr = vi.fn()
    const close = vi.fn()
    channel.onData(data)
    channel.onStderr?.(stderr)
    channel.onClose(close)
    child.stdout.write('response\n')
    child.stderr.write('diagnostic')
    child.emit('close', 17)
    expect(data.mock.calls[0][0].toString()).toBe('response\n')
    expect(stderr.mock.calls[0][0].toString()).toBe('diagnostic')
    expect(close).toHaveBeenCalledWith({ code: 17 })

    channel.kill()
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.exitCode = 17
    expect(() => channel.write('late\n')).toThrow('Runtime stdin is closed')
  })

  it('dispose kills the active child once and is idempotent', async () => {
    const child = new FakeChild()
    processMocks.spawn.mockReturnValue(child)
    const transport = new WslTransport({ distro: 'Ubuntu', root: '/work', id: 'runtime-3' })
    await transport.launch()

    await transport.dispose()
    await transport.dispose()

    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('rejects unsupported distro architectures before launch', async () => {
    processMocks.execFileP.mockResolvedValueOnce(execResult('riscv64\n'))
    const transport = new WslTransport({ distro: 'Experimental', root: '/work', id: 'runtime-4' })

    await expect(transport.isInstalled('1.0.0')).rejects.toThrow('Unsupported WSL arch: "riscv64"')
    expect(processMocks.spawn).not.toHaveBeenCalled()
  })
})

describe('T-U-20.1.08 WSL runtime folder from the brand registry', () => {
  afterEach(() => { vi.doUnmock('../../../shared/brand'); vi.resetModules() })
  async function swappedTransport(homeDirName: string = SWAPPED_PINNED.homeDirName) {
    vi.resetModules()
    vi.doMock('../../../shared/brand', () => ({ ...swappedBrandModule(), BRAND: { ...SWAPPED_BRAND, pinned: { ...SWAPPED_PINNED, homeDirName } } }))
    const { WslTransport: Swapped } = await import('./wslTransport')
    return new Swapped({ distro: 'Ubuntu', root: '/work', id: 'runtime-1' })
  }
  const scripts = (): string[] => processMocks.execFileP.mock.calls
    .map(([, args]) => args as string[])
    .filter(args => args[3] === 'sh' && args[4] === '-c')
    .map(args => args[5])

  it('T-U-20.1.08 check, force and uninstall use <distro home>/<home folder>/runtime, quoted', async () => {
    const transport = await swappedTransport()
    await expect(transport.isInstalled('1.2.3')).resolves.toBe(false)
    await transport.bootstrap('1.2.3', true).catch(() => {})
    await transport.uninstall()
    const dir = `/home/tester/${SWAPPED_PINNED.homeDirName}/runtime`
    expect(scripts().some(script => script.includes(`'${dir}/1.2.3/linux-x64'/runtime/bin/node`))).toBe(true)
    expect(scripts()).toContain(`rm -rf '${dir}/1.2.3/linux-x64'`)
    // Remove (phase 23 REQ-007) deletes set-up copies, never the whole folder.
    expect(scripts().find(script => script.includes('_REMOVED'))).toContain(SWAPPED_PINNED.homeDirName)
    expect(scripts()).not.toContain(`rm -rf '${dir}'`)
    expect(scripts().join('\n')).not.toContain('/.cooperate/')
  })

  it('T-U-20.1.08 a home folder name with a space stays one shell argument', async () => {
    const transport = await swappedTransport('.zz home')
    await transport.uninstall()
    const removal = scripts().find(script => script.includes('_REMOVED'))!
    const { mkdtempSync, mkdirSync, existsSync, rmSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const home = mkdtempSync(path.join(os.tmpdir(), 'wsl home '))
    try {
      const release = path.join(home, '.zz home', 'runtime', '1.2.3')
      mkdirSync(path.join(release, 'linux-x64'), { recursive: true })
      execFileSync('sh', ['-c', removal], { env: { ...process.env, HOME: home } })
      expect(existsSync(path.join(release, 'linux-x64'))).toBe(false)
      expect(existsSync(path.join(home, '.zz home'))).toBe(true)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})

// Phase 20 (CoOperate Rename), REQ-025. Test Plan: cooperate-rename
describe('T-U-20.1.52 old runtime versions in the distro', () => {
  const scriptsRun = () => processMocks.execFileP.mock.calls.map(([, args]) => (args as string[]).at(-1) ?? '')
  function pullSucceeds(removal: () => Promise<{ stdout: string; stderr: string }>) {
    processMocks.execFileP.mockImplementation(async (_file: string, args: string[]) => {
      const script = args.at(-1) ?? ''
      if (args.includes('uname')) return execResult('x86_64\n')
      if (args.includes('echo $HOME')) return execResult('/home/tester\n')
      if (script.includes('CATE_PULL_OK')) return execResult('CATE_PULL_OK\n')
      if (script.startsWith('find ')) return removal()
      if (removedTag(script)) return execResult(`${removedTag(script)}\n`)
      return execResult('')
    })
  }

  it('T-U-20.1.52 after a successful install the other version folders are removed', async () => {
    pullSucceeds(async () => execResult(''))
    await new WslTransport({ distro: 'Ubuntu', root: '/work', id: 'runtime-1' }).bootstrap('1.2.3')
    const root = `/home/tester/${TEST_HOME_DIR}/runtime`
    const removal = scriptsRun().find(script => script.startsWith('find '))
    expect(removal).toContain(`find '${root}' -mindepth 2 -maxdepth 2 -type d`)
    expect(removal).toContain(`! -path '${root}/1.2.3/*'`)
  })

  it('T-U-20.1.52 a failed removal does not fail the install', async () => {
    pullSucceeds(async () => { throw new Error('wsl.exe exited with code 1') })
    await expect(new WslTransport({ distro: 'Ubuntu', root: '/work', id: 'runtime-1' }).bootstrap('1.2.3')).resolves.toBeUndefined()
  })
})

/** The tag a removal script prints when it ran to the end (it carries the brand's env prefix). */
function removedTag(script: string): string | null {
  return /echo ([A-Z0-9]+_REMOVED)\b/.exec(script)?.[1] ?? null
}
