/**
 * Coding-agent runs kept by main (Always-On Server REQ-007 AC3, Spec §7.3;
 * the coding-agent tool of Phase 3b REQ-041): what each `cate.codingAgent.*`
 * method answers from the record, with or without a window. The create / list /
 * wait / stop cases with no window are T-U-23.2.08, in commands.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import type { CodingAgentLaunch } from '../../shared/codingAgentRuns'
import { createCodingAgentDriver, createCodingAgentRunBook, type CodingAgentDeps } from './codingAgentRuns'

const ROOT = '/work/site'
const WORKTREE = '/work/site-wt'

function setup(overrides: Partial<CodingAgentDeps> = {}) {
  const book = createCodingAgentRunBook()
  let now = 100
  const written: Array<[string, string]> = []
  const killed: string[] = []
  const removed: Array<{ id: string; path: string }> = []
  const git = {
    review: vi.fn(async () => ({ branch: 'wt-branch', baseBranch: 'main', canApply: true, dirty: false })),
    merge: vi.fn(async () => ({ ok: true as const })),
    discard: vi.fn(async () => {}),
  }
  const deps: CodingAgentDeps = {
    book,
    saved: async () => [],
    workspaceRoot: () => ROOT,
    worktrees: async () => [{ id: 'wt-1', path: WORKTREE }],
    newWorktree: async () => ({ id: 'wt-new', path: '/work/site/.cooperate/worktrees/fix' }),
    windowOpen: () => false,
    launch: async () => { throw new Error('not in these tests') },
    resolveAgent: async () => 'codex',
    write: async (ptyId, data) => { written.push([ptyId, data]); return true },
    kill: ptyId => { killed.push(ptyId); book.ended(ptyId, 143, now++) },
    git,
    worktreeRemoved: (_workspaceId, worktree) => { removed.push(worktree) },
    newId: () => 'new-run',
    now: () => now++,
    text: { exited: detail => `Process exited with code ${detail}`, failed: detail => `failed: ${detail}`, worktreeFailed: detail => `worktree-create-failed: ${detail}` },
    ...overrides,
  }
  const start = (runId: string, launch: Partial<CodingAgentLaunch> = {}, at: { panelId?: string; ptyId?: string; cwd?: string } = {}) =>
    book.started({ workspaceId: 'ws-1', panelId: at.panelId ?? `panel-${runId}`, ptyId: at.ptyId ?? `pty-${runId}`, cwd: at.cwd ?? ROOT, now: now++,
      launch: { runId, agentId: 'codex', prompt: `task ${runId}`, ownerPanelId: 'owner', ...launch } })
  return { book, written, killed, removed, git, start, agents: createCodingAgentDriver(deps) }
}

describe('coding-agent runs kept by main', () => {
  it('inspect gives recent output without escapes; a failed run says why, from the CLI\'s last words', async () => {
    const { book, start, agents } = setup()
    start('r1')
    book.output('pty-r1', '\x1b[32mworking\x1b[0m\r\nfatal: missing token\r\n')
    await expect(agents.answer('ws-1', 'owner', 'inspect', { runId: 'r1' })).resolves.toMatchObject({ ok: true, result: { status: 'working', statusLine: 'fatal: missing token', recentOutput: expect.stringContaining('working\nfatal: missing token') } })
    book.ended('pty-r1', 2, 200)
    await expect(agents.answer('ws-1', 'owner', 'inspect', { runId: 'r1' })).resolves.toMatchObject({ ok: true, result: { status: 'failed', alive: false, failureReason: 'Process exited with code 2: fatal: missing token' } })
  })

  it('send types a follow-up as a paste when the CLI asked for one, and keeps it with the run; a stopped or ended run refuses', async () => {
    const { book, start, written, agents } = setup()
    start('r1')
    book.output('pty-r1', '\x1b[?2004h> ')
    await expect(agents.answer('ws-1', 'owner', 'send', { runId: 'r1', prompt: 'and the tests\nplease' })).resolves.toMatchObject({ ok: true })
    expect(written).toStrictEqual([['pty-r1', '\x1b[200~and the tests\rplease\x1b[201~'], ['pty-r1', '\r']])
    expect(book.get('ws-1', 'r1')!.run.followUps).toStrictEqual([{ prompt: 'and the tests\nplease', sentAt: expect.any(Number) }])
    await expect(agents.answer('ws-1', 'owner', 'send', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'prompt-required' })
    await agents.answer('ws-1', 'owner', 'stop', { runId: 'r1' })
    await expect(agents.answer('ws-1', 'owner', 'send', { runId: 'r1', prompt: 'x' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-stopped' })
    // A run whose terminal is gone can't take one.
    start('r2')
    book.ended('pty-r2', 0, 150)
    await expect(agents.answer('ws-1', 'owner', 'send', { runId: 'r2', prompt: 'x' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-ready' })
  })

  it('a run is reached only by the caller that created it', async () => {
    const { start, agents } = setup()
    start('r1')
    await expect(agents.answer('ws-1', 'someone-else', 'inspect', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-found' })
    await expect(agents.answer('ws-2', 'owner', 'inspect', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-found' })
    await expect(agents.answer('ws-1', 'owner', 'inspect', {})).resolves.toStrictEqual({ ok: false, error: 'runId-required' })
  })

  it('stopAll stops every live run of a deleted mission and refuses its later creates', async () => {
    const { book, start, killed, agents } = setup()
    start('r1')
    start('r2')
    book.ended('pty-r2', 0, 150)
    start('other', { ownerPanelId: 'owner-2' })
    await expect(agents.answer('ws-1', 'owner', 'stopAll', {})).resolves.toStrictEqual({ ok: true, result: { stopped: 1 } })
    expect(killed).toStrictEqual(['pty-r1'])
    expect(book.get('ws-1', 'other')!.alive).toBe(true)
    await expect(agents.answer('ws-1', 'owner', 'create', { prompt: 'again' })).resolves.toStrictEqual({ ok: false, error: 'mission-deleted' })
  })

  it('with a window open, create is drawn by that window (after main\'s own checks); with none reachable, main starts it', async () => {
    const launch = vi.fn(async () => ({ panelId: 'p-main' }))
    const { agents } = setup({ windowOpen: () => true, launch })
    const createInWindow = vi.fn(async () => ({ ok: true as const, result: { id: 'drawn' } }))
    await expect(agents.answer('ws-1', 'owner', 'create', { prompt: 'x' }, { createInWindow })).resolves.toStrictEqual({ ok: true, result: { id: 'drawn' } })
    expect(launch).not.toHaveBeenCalled()
    await agents.answer('ws-1', 'owner', 'create', { prompt: 'y' }, { createInWindow: async () => null })
    expect(launch).toHaveBeenCalledWith('ws-1', expect.objectContaining({ cwd: ROOT, launch: expect.objectContaining({ prompt: 'y' }) }))
  })

  it('with no window: a registered worktree is used; an unknown one is refused; a new one is made here and owned by the run', async () => {
    const launch = vi.fn(async () => ({ panelId: 'p' }))
    const { agents } = setup({ launch })
    await agents.answer('ws-1', 'owner', 'create', { prompt: 'x', worktreeId: 'wt-1' })
    expect(launch).toHaveBeenCalledWith('ws-1', expect.objectContaining({ cwd: WORKTREE, launch: expect.objectContaining({ worktreeId: 'wt-1', ownsWorktree: false }) }))
    await expect(agents.answer('ws-1', 'owner', 'create', { prompt: 'x', worktreeId: 'nope' })).resolves.toStrictEqual({ ok: false, error: 'worktree-not-registered' })
    await agents.answer('ws-1', 'owner', 'create', { prompt: 'x', newWorktree: 'fix' })
    expect(launch).toHaveBeenLastCalledWith('ws-1', expect.objectContaining({ cwd: '/work/site/.cooperate/worktrees/fix', launch: expect.objectContaining({ worktreeId: 'wt-new', ownsWorktree: true }) }))
  })

  it('with no window, a new worktree whose run can\'t start is removed again: git refuses it (nothing to remove), the terminal won\'t start, or no run was recorded', async () => {
    const made = { id: 'wt-new', path: '/work/site/.cooperate/worktrees/fix' }
    const refused = setup({ newWorktree: async () => { throw new Error('not a git repository') } })
    await expect(refused.agents.answer('ws-1', 'owner', 'create', { prompt: 'x', newWorktree: 'fix' })).resolves.toStrictEqual({ ok: false, error: 'worktree-create-failed: not a git repository' })
    expect(refused.git.discard).not.toHaveBeenCalled()
    const failing = setup({ launch: async () => { throw new Error('no shell') } })
    await expect(failing.agents.answer('ws-1', 'owner', 'create', { prompt: 'x', newWorktree: 'fix' })).rejects.toThrow('no shell')
    expect(failing.git.discard).toHaveBeenCalledWith('ws-1', ROOT, made.path)
    expect(failing.removed).toStrictEqual([made])
    // Made, but no run was recorded for it.
    const unrecorded = setup({ launch: async () => ({ panelId: 'p' }) })
    await expect(unrecorded.agents.answer('ws-1', 'owner', 'create', { prompt: 'x', newWorktree: 'fix' })).resolves.toStrictEqual({ ok: false, error: 'panel-creation-failed' })
    expect(unrecorded.removed).toStrictEqual([made])
  })

  it('review, apply, keep and discard an isolated run that is ready; an active or shared one is refused', async () => {
    const { book, start, git, removed, agents } = setup()
    start('r1', { worktreeId: 'wt-1', ownsWorktree: true }, { cwd: WORKTREE })
    await expect(agents.answer('ws-1', 'owner', 'review', { runId: 'r1' })).resolves.toMatchObject({ ok: true, result: { id: 'r1', review: { canApply: true } } })
    await expect(agents.answer('ws-1', 'owner', 'apply', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-ready' })
    book.ended('pty-r1', 0, 300)
    await expect(agents.answer('ws-1', 'owner', 'apply', { runId: 'r1' })).resolves.toMatchObject({ ok: true, result: { appliedToBranch: 'main' } })
    expect(git.merge).toHaveBeenCalledWith('ws-1', ROOT, 'wt-branch', 'main')
    await expect(agents.answer('ws-1', 'owner', 'apply', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-already-applied' })
    await expect(agents.answer('ws-1', 'owner', 'keep', { runId: 'r1' })).resolves.toMatchObject({ ok: true, result: { keptAt: expect.any(Number) } })
    await expect(agents.answer('ws-1', 'owner', 'discard', { runId: 'r1' })).resolves.toMatchObject({ ok: true })
    expect(git.discard).toHaveBeenCalledWith('ws-1', ROOT, WORKTREE)
    expect(removed).toStrictEqual([{ id: 'wt-1', path: WORKTREE }])
    expect(book.get('ws-1', 'r1')!.run).toMatchObject({ worktreeId: undefined, ownsWorktree: false })
    start('r2', { worktreeId: 'wt-1' })
    book.ended('pty-r2', 0, 400)
    await expect(agents.answer('ws-1', 'owner', 'discard', { runId: 'r2' })).resolves.toStrictEqual({ ok: false, error: 'worker-does-not-own-worktree' })
    start('r3')
    await expect(agents.answer('ws-1', 'owner', 'review', { runId: 'r3' })).resolves.toStrictEqual({ ok: false, error: 'coding-agent-not-isolated' })
  })

  it('a git failure is reported, not thrown', async () => {
    const { book, start, agents } = setup({ git: { review: async () => { throw new Error('not a repo') }, merge: async () => ({ ok: true }), discard: async () => {} } })
    start('r1', { worktreeId: 'wt-1' })
    book.ended('pty-r1', 0, 1)
    await expect(agents.answer('ws-1', 'owner', 'review', { runId: 'r1' })).resolves.toStrictEqual({ ok: false, error: 'failed: not a repo' })
  })

  it('after a restart the runs a window saved are listed again (finished ones stay finished), and a resumed terminal is followed', async () => {
    const { book, agents } = setup({
      saved: async () => [
        { run: { id: 'old', agentId: 'codex', panelId: 'p-old', ownerPanelId: 'owner', prompt: 't', createdAt: 1, endedAt: 2, exitCode: 0 }, cwd: ROOT },
        { run: { id: 'live', agentId: 'codex', panelId: 'p-live', ownerPanelId: 'owner', prompt: 't', createdAt: 3 }, cwd: ROOT },
      ],
    })
    await expect(agents.answer('ws-1', 'owner', 'list', {})).resolves.toMatchObject({ ok: true, result: [{ id: 'old', status: 'ready' }, { id: 'live', status: 'ready', alive: false }] })
    book.terminalStarted('ws-1', 'p-live', 'pty-new')
    await expect(agents.answer('ws-1', 'owner', 'inspect', { runId: 'live' })).resolves.toMatchObject({ ok: true, result: { status: 'working', alive: true } })
  })

  it('a person\'s choice on a run\'s card in a window is kept with the run', () => {
    const { book, start, agents } = setup()
    start('r1', {}, { panelId: 'card-panel' })
    expect(agents.markFromWindow('ws-1', 'card-panel', 'applied', 'main')).toBe(true)
    expect(agents.markFromWindow('ws-1', 'card-panel', 'kept')).toBe(true)
    expect(book.get('ws-1', 'r1')!.run).toMatchObject({ appliedToBranch: 'main', keptAt: expect.any(Number) })
    expect(agents.markFromWindow('ws-1', 'no-panel', 'kept')).toBe(false)
  })

  it('every change reaches the windows\' copy', () => {
    const { book, start } = setup()
    const seen: string[] = []
    book.subscribe((_workspaceId, run) => seen.push(`${run.id}:${run.endedAt ? 'ended' : 'live'}`))
    start('r1')
    book.ended('pty-r1', 0, 5)
    expect(seen).toStrictEqual(['r1:live', 'r1:ended'])
  })
})
