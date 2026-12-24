// T-U-23.2.24 — the platform parts behind one interface (Always-On Server REQ-027 AC1,
// INV-09): start, socket path, keep awake, the sleep setting, secrets and the
// single-instance lock each have a darwin and a linux implementation, selected by
// platform. No system command runs here: `run` is a stub throughout.
// Test Plan: always-on-server §4.9.1
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ powerSaveBlocker: {} }))
vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {} } }))

const { servePlatform, parsePmsetCustom, appSleepSetting, testSleepSetting, MAC_SLEEP_OFF_SCRIPT } = await import('./platform')
const { holdSingleInstanceLock } = await import('../lifecycle/singleInstance')

const PMSET_LAPTOP = `Battery Power:
 lidwake              1
 sleep                1
 displaysleep         2
AC Power:
 lidwake              1
 sleep                10
 displaysleep         10
`

function recordingRun(answer: (command: string, args: string[]) => Promise<{ stdout: string }>) {
  const calls: Array<[string, string[]]> = []
  return { calls, run: (command: string, args: string[]) => { calls.push([command, args]); return answer(command, args) } }
}

describe('T-U-23.2.24 platform interfaces', () => {
  it('selects the darwin parts on macOS and the linux parts on Linux', () => {
    expect(servePlatform('darwin').name).toBe('darwin')
    expect(servePlatform('linux').name).toBe('linux')
  })

  for (const name of ['darwin', 'linux'] as const) {
    it(`${name} has every part: start, socket path, keep awake, sleep setting, secrets, single instance`, () => {
      const platform = servePlatform(name, async () => ({ stdout: '' }))
      expect(platform.startCommand({ appPath: '/apps/Example', windowlessArg: '--windowless' }).args).toContain('--windowless')
      expect(platform.socketPath('srv_1', '/tmp/s')).toBe('/tmp/s/srv_1.sock')
      expect(platform.keepAwakeType).toBe('prevent-app-suspension')
      expect(typeof platform.sleepSetting.read).toBe('function')
      expect(typeof platform.sleepSetting.turnOff).toBe('function')
      expect(platform.secrets.readable({ isEncryptionAvailable: () => true })).toBe(true)
      expect(platform.singleInstance.hold).toBe(holdSingleInstanceLock)
    })
  }

  it('starts a Mac copy in the logged-in session in the background, and a Linux copy on its display', () => {
    expect(servePlatform('darwin').startCommand({ appPath: '/Applications/Example.app', windowlessArg: '--windowless' }))
      .toStrictEqual({ command: 'open', args: ['-g', '-a', '/Applications/Example.app', '--args', '--windowless'] })
    expect(servePlatform('linux').startCommand({ appPath: '/opt/example/example', windowlessArg: '--windowless' }))
      .toStrictEqual({ command: '/opt/example/example', args: ['--windowless'] })
  })

  it('names the secrets store of each platform', () => {
    expect(servePlatform('darwin').secrets.store).toBe('keychain')
    expect(servePlatform('linux').secrets.store).toBe('secret-service')
    expect(servePlatform('linux').secrets.readable({ isEncryptionAvailable: () => false })).toBe(false)
  })
})

describe('T-U-23.2.24 the sleep setting', () => {
  it('reads the mains-power sleep minutes on a Mac, not the battery ones', async () => {
    const { run, calls } = recordingRun(async () => ({ stdout: PMSET_LAPTOP }))
    await expect(servePlatform('darwin', run).sleepSetting.read()).resolves.toStrictEqual({ state: 'sleeps', minutes: 10 })
    expect(calls).toStrictEqual([['pmset', ['-g', 'custom']]])
  })

  it('reads 0 as never, and anything unreadable as unavailable', async () => {
    expect(parsePmsetCustom('AC Power:\n sleep                0\n')).toStrictEqual({ state: 'never' })
    expect(parsePmsetCustom('nothing here')).toStrictEqual({ state: 'unavailable' })
    const failing = servePlatform('darwin', async () => { throw new Error('no pmset') })
    await expect(failing.sleepSetting.read()).resolves.toStrictEqual({ state: 'unavailable' })
  })

  it('turns sleep off on mains power only, through the system administrator prompt', async () => {
    const { run, calls } = recordingRun(async () => ({ stdout: '' }))
    await expect(servePlatform('darwin', run).sleepSetting.turnOff()).resolves.toStrictEqual({ ok: true })
    expect(calls).toStrictEqual([['osascript', ['-e', MAC_SLEEP_OFF_SCRIPT]]])
    expect(MAC_SLEEP_OFF_SCRIPT).toContain('pmset -c sleep 0')
    expect(MAC_SLEEP_OFF_SCRIPT).not.toContain('-b')
    expect(MAC_SLEEP_OFF_SCRIPT).toContain('with administrator privileges')
  })

  it('tells a dismissed password prompt from a failure', async () => {
    const cancel = servePlatform('darwin', async () => { throw Object.assign(new Error('x'), { stderr: 'execution error: User canceled. (-128)' }) })
    await expect(cancel.sleepSetting.turnOff()).resolves.toStrictEqual({ ok: false, reason: 'cancelled' })
    const broken = servePlatform('darwin', async () => { throw Object.assign(new Error('x'), { stderr: 'something else (-60007)' }) })
    await expect(broken.sleepSetting.turnOff()).resolves.toStrictEqual({ ok: false, reason: 'failed' })
  })

  it('says not available on Linux until its round, and runs nothing', async () => {
    const { run, calls } = recordingRun(async () => ({ stdout: '' }))
    const linux = servePlatform('linux', run)
    await expect(linux.sleepSetting.read()).resolves.toStrictEqual({ state: 'unavailable' })
    await expect(linux.sleepSetting.turnOff()).resolves.toStrictEqual({ ok: false, reason: 'unavailable' })
    expect(calls).toStrictEqual([])
  })

  it('under test always uses the stub, never the platform commands', async () => {
    const { run, calls } = recordingRun(async () => ({ stdout: PMSET_LAPTOP }))
    const platform = servePlatform('darwin', run)
    for (const env of [{ CATE_E2E: '1' }, { VITEST: 'true' }]) {
      const setting = appSleepSetting(env, platform)
      await expect(setting.read()).resolves.toStrictEqual({ state: 'unavailable' })
      await expect(setting.turnOff()).resolves.toStrictEqual({ ok: false, reason: 'unavailable' })
    }
    expect(calls).toStrictEqual([])
    // Outside a test the platform's own setting is used.
    expect(appSleepSetting({}, platform)).toBe(platform.sleepSetting)
  })

  it('the stub reads what the test sets and records each change', async () => {
    const stub = testSleepSetting({ CATE_E2E: '1', CATE_E2E_SLEEP_SETTING: '1' })
    await expect(stub.read()).resolves.toStrictEqual({ state: 'sleeps', minutes: 1 })
    await expect(stub.turnOff()).resolves.toStrictEqual({ ok: true })
    await expect(stub.read()).resolves.toStrictEqual({ state: 'never' })
    expect(stub.changes()).toBe(1)
    const cancelled = testSleepSetting({ CATE_E2E_SLEEP_SETTING: '5', CATE_E2E_SLEEP_CHANGE: 'cancelled' })
    await expect(cancelled.turnOff()).resolves.toStrictEqual({ ok: false, reason: 'cancelled' })
    await expect(cancelled.read()).resolves.toStrictEqual({ state: 'sleeps', minutes: 5 })
  })
})
