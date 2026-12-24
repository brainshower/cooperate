// =============================================================================
// The trust gate itself (GHSA-8769-jp52-985f).
//
// The whole model is one question with two answers, so what these pin is small:
// a trusted project never asks, an untrusted one always asks, and the answer is
// what the caller gets back. The callers then either open the project or don't.
// =============================================================================
// Test Plans: remote-connection §4.2.1, always-on-server §4.7.1

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))

import { useWorkspaceTrustStore, ensureProjectTrusted, isProjectTrusted, currentTrustPrompt, trustPromptDisplay } from './workspaceTrustStore'

const projectTrustGet = vi.fn()
const projectTrustSet = vi.fn()

beforeEach(() => {
  projectTrustGet.mockReset().mockResolvedValue([])
  projectTrustSet.mockReset().mockImplementation(async (locator: string) => [locator])
  const g = globalThis as unknown as { window?: { electronAPI?: unknown } }
  g.window = g.window ?? {}
  g.window.electronAPI = { projectTrustGet, projectTrustSet }
  useWorkspaceTrustStore.setState({ trusted: [], serverTrusted: [], hydrated: false, queue: [] })
})

/** Answer the dialog's question, after letting the request enqueue. */
async function answer(trusted: boolean): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await useWorkspaceTrustStore.getState().answerTrustPrompt(trusted)
}

describe('hydrate', () => {
  it('mirrors the list main holds', async () => {
    projectTrustGet.mockResolvedValue(['/trusted'])
    await useWorkspaceTrustStore.getState().hydrate()
    expect(isProjectTrusted('/trusted')).toBe(true)
    expect(isProjectTrusted('/other')).toBe(false)
  })

  it('fails closed when the list cannot be read', async () => {
    projectTrustGet.mockRejectedValue(new Error('nope'))
    await useWorkspaceTrustStore.getState().hydrate()
    // Every project is re-asked rather than silently opened.
    expect(useWorkspaceTrustStore.getState().trusted).toStrictEqual([])
    expect(useWorkspaceTrustStore.getState().hydrated).toBe(true)
  })
})

describe(ensureProjectTrusted, () => {
  it('passes an already-trusted project through without asking', async () => {
    useWorkspaceTrustStore.setState({ trusted: ['/trusted'], hydrated: true, queue: [] })
    await expect(ensureProjectTrusted('/trusted')).resolves.toBe(true)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
  })

  it('asks about an unknown project and opens it when the user trusts it', async () => {
    const gate = ensureProjectTrusted('/repo')
    await Promise.resolve()
    expect(useWorkspaceTrustStore.getState().queue[0]?.locator).toBe('/repo')

    await answer(true)

    await expect(gate).resolves.toBe(true)
    expect(projectTrustSet).toHaveBeenCalledWith('/repo', true)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
  })

  it('refuses the open and grants nothing when the user declines', async () => {
    const gate = ensureProjectTrusted('/repo')
    await answer(false)

    await expect(gate).resolves.toBe(false)
    // Declining is not a decision to remember: nothing is written, and the
    // project is simply not opened.
    expect(projectTrustSet).not.toHaveBeenCalled()
    expect(isProjectTrusted('/repo')).toBe(false)
  })

  it('never opens a project without a locator', async () => {
    await expect(ensureProjectTrusted('')).resolves.toBe(false)
    await expect(ensureProjectTrusted(undefined)).resolves.toBe(false)
  })

  it('asks once when two open paths race on the same folder', async () => {
    const a = ensureProjectTrusted('/repo')
    const b = ensureProjectTrusted('/repo')
    await Promise.resolve()

    await answer(true)

    // One question, both callers get the answer.
    await expect(Promise.all([a, b])).resolves.toStrictEqual([true, true])
    expect(projectTrustSet).toHaveBeenCalledTimes(1)
  })

  it('asks about several projects one at a time, in order', async () => {
    const first = ensureProjectTrusted('/one')
    const second = ensureProjectTrusted('/two')
    await Promise.resolve()

    // Only the head is on screen.
    expect(useWorkspaceTrustStore.getState().queue.map((p) => p.locator)).toStrictEqual(['/one', '/two'])

    await answer(false)
    await expect(first).resolves.toBe(false)
    expect(useWorkspaceTrustStore.getState().queue[0]?.locator).toBe('/two')

    await answer(true)
    await expect(second).resolves.toBe(true)
  })
})

describe('T-U-23.1.08 a remote prompt carries display info; trust stays keyed by locator', () => {
  const locator = 'cooperate-runtime://srv_abc/fixture/local-account/cooperate-remote-test'
  const connection = { kind: 'server' as const, runtimeId: 'srv_abc', host: '192.0.2.108', user: 'fixture-user', remotePath: '/fixture/local-account/cooperate-remote-test' }

  it('T-U-23.1.08 the prompt names the server and the path; trust is saved by locator', async () => {
    const gate = ensureProjectTrusted(locator, connection)
    await Promise.resolve()
    const head = useWorkspaceTrustStore.getState().queue[0]
    expect(head.locator).toBe(locator)
    expect(head.display).toStrictEqual({ server: 'fixture-user@192.0.2.108', path: '/fixture/local-account/cooperate-remote-test' })

    await answer(true)
    await expect(gate).resolves.toBe(true)
    expect(projectTrustSet).toHaveBeenCalledWith(locator, true)
    expect(isProjectTrusted(locator)).toBe(true)

    // The next connect to the same folder isn't asked again.
    await expect(ensureProjectTrusted(locator, connection)).resolves.toBe(true)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
  })

  it('T-U-23.1.08 an alias with no user shows the alias; WSL shows the distro', () => {
    expect(trustPromptDisplay(locator, { kind: 'server', runtimeId: 'srv_abc', host: 'laptop', user: '', remotePath: '/p' })?.server).toBe('laptop')
    expect(trustPromptDisplay('cooperate-runtime://srv_w/home/me/proj', { kind: 'wsl', runtimeId: 'srv_w', distro: 'Ubuntu', distroPath: '/home/me/proj' }))
      .toStrictEqual({ server: 'Ubuntu', path: '/home/me/proj' })
  })

  it('T-U-23.1.08 no connection (old snapshot): the path parsed from the locator, never the locator', () => {
    expect(trustPromptDisplay(locator, undefined)).toStrictEqual({ path: '/fixture/local-account/cooperate-remote-test' })
    expect(trustPromptDisplay('cooperate-runtime://srv_x/home/a%20b', null)).toStrictEqual({ path: '/home/a b' })
  })

  it('T-U-23.1.08 a local folder carries no display info', async () => {
    expect(trustPromptDisplay('/fixture/local-account/proj', connection)).toBeUndefined()
    void ensureProjectTrusted('/fixture/local-account/proj')
    await Promise.resolve()
    expect(useWorkspaceTrustStore.getState().queue[0].display).toBeUndefined()
  })

  it('T-U-23.1.08 two requests race on one folder: the prompt shows the one that knows the server, and asks once', async () => {
    const a = ensureProjectTrusted(locator)
    const b = ensureProjectTrusted(locator, connection)
    await Promise.resolve()
    expect(currentTrustPrompt(useWorkspaceTrustStore.getState().queue)).toStrictEqual({
      locator, display: { server: 'fixture-user@192.0.2.108', path: '/fixture/local-account/cooperate-remote-test' },
    })
    await answer(false)
    await expect(Promise.all([a, b])).resolves.toStrictEqual([false, false])
    expect(currentTrustPrompt(useWorkspaceTrustStore.getState().queue)).toBeNull()
  })
})

// Always-On Server REQ-026 AC5, T-I-23.2.26 (trust part): a folder joined on a
// server app is answered once, on the server. Main's `servedTrustGet` stands in
// for the server's `trust` service; this computer's list must stay untouched.
describe('T-I-23.2.26 a joined folder is answered on the server', () => {
  const joined = { kind: 'server', runtimeId: 'rt-1', serverId: 'srv-1', user: 'me', host: 'home-mac' } as never
  const LOCATOR = 'cooperate-runtime://rt-1/work/repo'
  const servedTrustGet = vi.fn()
  const servedTrustSet = vi.fn()
  beforeEach(() => {
    servedTrustGet.mockReset()
    servedTrustSet.mockReset().mockResolvedValue(true)
    const g = globalThis as unknown as { window: { electronAPI: Record<string, unknown> } }
    g.window.electronAPI = { ...g.window.electronAPI, servedTrustGet, servedTrustSet }
  })

  it('trusted on the server: opens without asking, and this computer\'s list stays as it is', async () => {
    servedTrustGet.mockResolvedValue('trusted')
    await expect(ensureProjectTrusted(LOCATOR, joined)).resolves.toBe(true)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
    expect(isProjectTrusted(LOCATOR)).toBe(true)
    expect(projectTrustSet).not.toHaveBeenCalled()
  })

  it('not trusted there: asked here, and the answer is saved on the server, never in this computer\'s list', async () => {
    servedTrustGet.mockResolvedValue('not-trusted')
    // Even a folder this computer once trusted is asked about: its list isn't read for a joined folder.
    useWorkspaceTrustStore.setState({ trusted: [LOCATOR] })
    const gate = ensureProjectTrusted(LOCATOR, joined)
    await answer(true)
    await expect(gate).resolves.toBe(true)
    expect(servedTrustSet).toHaveBeenCalledWith(LOCATOR)
    expect(projectTrustSet).not.toHaveBeenCalled()
  })

  it('the server can\'t be asked: not trusted, nothing asked, nothing saved', async () => {
    servedTrustGet.mockResolvedValue('unreachable')
    await expect(ensureProjectTrusted(LOCATOR, joined)).resolves.toBe(false)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
    servedTrustGet.mockRejectedValue(new Error('gone'))
    await expect(ensureProjectTrusted(LOCATOR, joined)).resolves.toBe(false)
    expect(projectTrustSet).not.toHaveBeenCalled()
    expect(isProjectTrusted(LOCATOR)).toBe(false)
  })

  it('the server doesn\'t save the answer: the folder isn\'t opened', async () => {
    servedTrustGet.mockResolvedValue('not-trusted')
    servedTrustSet.mockResolvedValue(false)
    const gate = ensureProjectTrusted(LOCATOR, joined)
    await answer(true)
    await expect(gate).resolves.toBe(false)
    expect(isProjectTrusted(LOCATOR)).toBe(false)
    expect(projectTrustSet).not.toHaveBeenCalled()
  })

  it('a folder not on a server app that answers (`local`) keeps this computer\'s list', async () => {
    servedTrustGet.mockResolvedValue('local')
    useWorkspaceTrustStore.setState({ trusted: [LOCATOR] })
    await expect(ensureProjectTrusted(LOCATOR, joined)).resolves.toBe(true)
    expect(useWorkspaceTrustStore.getState().queue).toHaveLength(0)
  })
})
