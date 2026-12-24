// The agent's per-workspace folder, its sessions folder, the shared auth file
// and the folder's .gitignore are all named by the brand registry (Phase 20,
// REQ-002 / REQ-003; Test Plan T-U-20.1.05).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'path'
import { BRAND } from '../../shared/brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'
import type { Runtime } from '../../main/runtime/types'

const userData = vi.hoisted(() => ({ path: '/profile' }))
vi.mock('electron', () => ({ app: { getPath: () => userData.path } }))

function fakeRuntime(id: string, existing: string[] = []) {
  const files = new Map<string, string>(existing.map(p => [p, 'existing']))
  const dirs: string[] = []
  const file = {
    readFile: vi.fn(async (p: string) => {
      if (!files.has(p)) throw new Error('ENOENT')
      return files.get(p)!
    }),
    mkdir: vi.fn(async (p: string) => { dirs.push(p) }),
    remove: vi.fn(async (p: string) => { if (!files.delete(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }),
    stat: vi.fn(async (p: string) => { if (!files.has(p)) throw new Error(`ENOENT: ${p}`); return { isFile: true, isDirectory: false } }),
    writeFile: vi.fn(async (p: string, content: string) => { files.set(p, content) }),
  }
  return { runtime: { id, file } as unknown as Runtime, files, dirs }
}

async function load(swapped: boolean) {
  vi.resetModules()
  if (swapped) vi.doMock('../../shared/brand', () => swappedBrandModule())
  return import('./codingDir')
}

beforeEach(() => { vi.unstubAllEnvs(); vi.stubEnv('CATE_E2E', '') })
afterEach(() => {
  vi.doUnmock('../../shared/brand')
  vi.resetModules()
  vi.unstubAllEnvs()
})

describe('T-U-20.1.05 agent folder from the brand registry', () => {
  it('T-U-20.1.05 the per-workspace agent folder is <project folder>/<agent folder>, local and remote', async () => {
    const mod = await load(true)
    expect(mod.CODING_AGENT_DIR).toBe(SWAPPED_PINNED.agentDirName)
    expect(mod.codingDirFor('/repo')).toBe(path.join('/repo', SWAPPED_PINNED.projectDirName, SWAPPED_PINNED.agentDirName))
    expect(mod.hostCodingDir('ssh:box', '/srv/repo')).toBe(`/srv/repo/${SWAPPED_PINNED.projectDirName}/${SWAPPED_PINNED.agentDirName}`)
    expect(mod.hostSessionsDir('ssh:box', '/srv/repo')).toBe(`/srv/repo/${SWAPPED_PINNED.projectDirName}/${SWAPPED_PINNED.agentDirName}/sessions/--srv-repo--`)
    for (const p of [mod.codingDirFor('/repo'), mod.hostSessionsDir('ssh:box', '/srv/repo')]) {
      expect(p).not.toContain('.cooperate')
      expect(p).not.toContain('cate-agent')
    }
  })

  it('T-U-20.1.05 the shared auth file is <userData>/<agent folder>/auth.json', async () => {
    const mod = await load(true)
    expect(mod.sharedAuthPath()).toBe(path.join('/profile', SWAPPED_PINNED.agentDirName, 'auth.json'))
  })

  it('T-U-20.1.05 preparing a workspace creates the agent folder and writes the .gitignore in the configured project folder', async () => {
    const mod = await load(true)
    const { runtime, files, dirs } = fakeRuntime('ssh:box')
    await mod.prepareCodingDir(runtime, '/srv/repo')
    expect(dirs).toStrictEqual([`/srv/repo/${SWAPPED_PINNED.projectDirName}/${SWAPPED_PINNED.agentDirName}`])
    expect([...files.keys()]).toStrictEqual([`/srv/repo/${SWAPPED_PINNED.projectDirName}/.gitignore`])
    expect(files.get(`/srv/repo/${SWAPPED_PINNED.projectDirName}/.gitignore`)).toContain(`the ${SWAPPED_PINNED.agentDirName} dir`)
  })

  it('T-U-20.1.05 an existing .gitignore is kept and an old auth copy is removed', async () => {
    const mod = await load(true)
    const gitignore = `/srv/repo/${SWAPPED_PINNED.projectDirName}/.gitignore`
    const auth = `/srv/repo/${SWAPPED_PINNED.projectDirName}/${SWAPPED_PINNED.agentDirName}/auth.json`
    const { runtime, files } = fakeRuntime('ssh:box', [gitignore, auth])
    await mod.prepareCodingDir(runtime, '/srv/repo')
    expect(files.get(gitignore)).toBe('existing')
    expect(files.has(auth)).toBe(false)
  })

  it('T-U-20.1.05 the real registry gives the folders it names today', async () => {
    const mod = await load(false)
    expect(mod.hostCodingDir('ssh:box', '/srv/repo')).toBe(`/srv/repo/${BRAND.pinned.projectDirName}/${BRAND.pinned.agentDirName}`)
  })
})

it.each(['local', 'ssh:example'])('T-I-21a.1.09 a chat removes the old registration and ignores side files on %s', async id => {
  const { prepareCodingDir, hostCodingDir } = await load(false)
  const cwd = '/repo'
  const home = hostCodingDir(id, cwd)
  const { runtime, files } = fakeRuntime(id)
  const settings = path.join(home, 'settings.json')
  files.set(settings, JSON.stringify({
    packages: ['npm:pi-mcp-adapter@2.11.0', { source: 'npm:pi-mcp-adapter' }, 'npm:another-extension'],
    theme: 'dark',
  }))
  const projectMcp = path.join(cwd, '.mcp.json')
  files.set(projectMcp, 'project tools')

  await prepareCodingDir(runtime, cwd)

  expect(runtime.file.readFile).toHaveBeenCalledExactlyOnceWith(settings)
  expect(runtime.file.writeFile).not.toHaveBeenCalledWith(expect.stringMatching(/mcp\.json$/), expect.anything())
  expect(files.get(projectMcp)).toBe('project tools')
  expect(JSON.parse(files.get(settings)!)).toStrictEqual({ packages: ['npm:another-extension'], theme: 'dark' })
})
