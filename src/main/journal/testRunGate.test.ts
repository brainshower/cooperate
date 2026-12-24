// Test Plan: optimization-capture §4.1.14
import { mkdtemp, mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'
import { captureBuildType, testCanWriteJournal } from './testRunGate'

test('T-U-24.1.18 confines test writes to isolated roots and classifies builds', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-gate-'))
  try {
    const profile = path.join(root, 'profile')
    const home = path.join(root, 'home')
    const explicit = path.join(root, 'explicit')
    const unrelated = path.join(root, 'profile-unrelated')
    await Promise.all([profile, home, explicit, unrelated].map(folder => mkdir(folder)))
    await symlink(unrelated, path.join(profile, 'escape'), 'junction')
    const env = { CATE_E2E: '1', CATE_E2E_JOURNAL_HOME: home, CATE_E2E_JOURNAL_ROOT: explicit }
    expect(captureBuildType(false, env)).toBe('test')
    expect(captureBuildType(false, { VITEST: 'true' })).toBe('test')
    expect(captureBuildType(false, {})).toBe('dev')
    expect(captureBuildType(true, {})).toBe('release')
    for (const base of [home, explicit, profile]) {
      await expect(testCanWriteJournal(path.join(base, 'journal'), profile, env)).resolves.toBe(true)
    }
    for (const folder of [unrelated, path.join(profile, 'escape', 'journal')]) {
      await expect(testCanWriteJournal(folder, profile, env)).resolves.toBe(false)
    }
    const driverEnv = { CATE_E2E: '1', HOME: home }
    await expect(testCanWriteJournal(path.join(home, 'journal'), profile, driverEnv)).resolves.toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.18 a test run whose copied settings name the person\'s journal writes nothing there and reports it once', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-gate-writer-'))
  const onFailure = vi.fn()
  try {
    const profile = path.join(root, 'profile')
    const personal = path.join(root, 'real-home', 'CoOperate Harness Journal')
    await Promise.all([mkdir(profile), mkdir(personal, { recursive: true })])
    const writer = new JournalWriter({
      userData: profile, env: { CATE_E2E: '1' }, onFailure,
      build: { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' }
    })
    const settings = { ...DEFAULT_OPTIMIZATION_CAPTURE, folder: personal, enabled: true }
    await writer.configure(settings)
    expect(writer.record({ kind: 'ws.close', ws: 'synthetic' })).toBe(false)
    await writer.configure(settings)
    await writer.checkFolder()
    await writer.stop('quit')
    expect(writer.status).toBe('off')
    expect(onFailure.mock.calls).toStrictEqual([['unsafe-test-folder']])
    await expect(readdir(personal)).resolves.toStrictEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
