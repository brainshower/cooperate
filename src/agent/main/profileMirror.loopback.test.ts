import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { loopbackRuntime } from '../../main/runtime/testHarness'
import { buildDaemonRuntime } from '../../runtime/capabilities'
import { composePrompt, mirrorProfile } from './profileMirror'
import { BRAND } from '../../shared/brand'
import { makeTestTemp } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

test('AUX-3b.4.03 mirrors through the daemon wire with ENOENT keeping its code, legacy cleanup and deleted prompt fallback', async () => {
  const root = await fs.realpath(makeTestTemp('profile-loopback-'))
  const daemon = buildDaemonRuntime({ id: 'srv_profile_test' })
  const runtime = loopbackRuntime(daemon.runtime, 'srv_profile_test')
  const userData = path.join(root, 'userData')
  const profile = path.join(userData, 'agent', 'profile')
  const workspace = path.join(root, 'workspace')
  const agents = path.join(workspace, TEST_PROJECT_DIR, TEST_AGENT_DIR, 'agents')
  const bundle = path.resolve('src/agent/profile')
  const warn = vi.fn()
  try {
    await runtime.addAllowedRoot(root, runtime.id)
    await fs.mkdir(path.join(profile, 'agents'), { recursive: true })
    await fs.writeFile(path.join(profile, 'SYSTEM.md'), 'Loopback profile')
    await fs.writeFile(path.join(profile, 'agents', 'analyst.md'), '---\nname: analyst\ndescription: Reads evidence\n---\n')
    await fs.mkdir(agents, { recursive: true })
    await fs.writeFile(path.join(agents, 'scout.md'), 'Legacy scout')
    await fs.writeFile(path.join(agents, 'private.md'), 'Private role')
    const missing = await runtime.file.readFile(path.join(agents, '.profile-mirror.json')).catch(error => error as Error)
    expect(missing).toBeInstanceOf(Error)
    // A missing file keeps its ENOENT code across the daemon wire.
    expect(missing).toHaveProperty('code', 'ENOENT')
    expect(String(missing)).toContain('ENOENT')
    const target = await mirrorProfile(runtime, workspace, userData, bundle, warn)
    expect((await fs.readdir(agents)).sort()).toStrictEqual(['.profile-mirror.json', 'analyst.md', 'private.md'])
    await expect(fs.readFile(target, 'utf8')).resolves.toBe(composePrompt('Loopback profile', [{ name: 'analyst', description: 'Reads evidence' }]))
    await fs.unlink(path.join(profile, 'agents', 'analyst.md'))
    await mirrorProfile(runtime, workspace, userData, bundle, warn)
    expect((await fs.readdir(agents)).sort()).toStrictEqual(['.profile-mirror.json', 'private.md'])
    expect(JSON.parse(await fs.readFile(path.join(agents, '.profile-mirror.json'), 'utf8'))).toStrictEqual([])
    await expect(fs.readFile(path.join(agents, 'private.md'), 'utf8')).resolves.toBe('Private role')
    await fs.unlink(path.join(profile, 'SYSTEM.md'))
    await mirrorProfile(runtime, workspace, userData, bundle, warn)
    await expect(fs.readFile(target, 'utf8')).resolves.toBe(composePrompt(await fs.readFile(path.join(bundle, 'SYSTEM.md'), 'utf8'), []))
    await expect(fs.stat(path.join(profile, 'SYSTEM.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await runtime.removeAllowedRoot(root, runtime.id)
    daemon.killAll()
    await fs.rm(root, { recursive: true, force: true })
  }
})
