// Test Plan: phase-5-multi-agent-research §4.2
import { afterEach, expect, vi, test } from 'vitest'
import { buildRequest, parseCli, run, UsageError } from './workspaceCli'
const request = (args: string[]) => { const parsed = parseCli(args); return buildRequest(parsed.positionals, parsed.flags) }
afterEach(() => vi.restoreAllMocks())

test('T-U-5.2.04 maps all spawn flags, allows role with persona and rejects invalid specs', () => {
  expect(request(['agent', 'spawn', '--goal', 'Compare sources', '--role', 'researcher', '--persona', 'Careful', '--card', 'c1', '--card', 'c2', '--model', 'p/m', '--tools', 'read,board_*', '--grant', 'spawn', '--name', 'R', '--host', 'terminal', '--lifetime', 'persistent', '--narrative', 'Compare sources'])).toStrictEqual({ method: 'cate.agent.spawn', args: { goal: 'Compare sources', role: 'researcher', persona: 'Careful', cardIds: ['c1', 'c2'], model: 'p/m', tools: ['read', 'board_*'], grants: ['spawn'], name: 'R', host: 'terminal', lifetime: 'persistent', narrative: 'Compare sources' } })
  expect(request(['agent', 'spawn', '--goal', 'Compare sources', '--role', 'researcher', '--task', 'Read']).args.task).toBe('Read')
  expect(request(['agent', 'spawn', '--goal', 'Compare sources', '--role', 'researcher', '--board', 'board']).args.board).toBe('board')
  expect(request(['agent', 'spawn', '--goal', 'Compare sources', '--role', 'researcher', '--task', 'Read', '--card', 'c1', '--card', 'c2']).args).toMatchObject({ task: 'Read', cardIds: ['c1', 'c2'] })
  for (const args of [
    ['--persona', 'Only persona', '--task', 'Read'], ['--role', 'researcher'],
    ['--role', 'researcher', '--task', 'Read', '--board', 'b'],
    ['--role', 'researcher', '--card', 'c1', '--board', 'b'],
    ['--role', 'researcher', '--task', 'Read', '--grant', 'terminate'],
    ['--role', 'researcher', '--task', 'Read', '--host', 'other'],
  ]) expect(() => request(['agent', 'spawn', '--goal', 'Compare sources', ...args])).toThrow(UsageError)
})

test('T-U-5.2.04 maps declared outcomes, claims, safe closure and team termination', () => {
  expect(request(['agent', 'return', '--outcome', 'incomplete', '--summary', 'One source unavailable', '--narrative', 'Access blocked']).args).toStrictEqual({ outcome: 'incomplete', summary: 'One source unavailable', narrative: 'Access blocked' })
  expect(request(['agent', 'return', '--outcome', 'done', '--summary', ' ']).args.summary).toBe(' ')
  expect(request(['panel', 'request-claim', 'browser', '--narrative', 'Finish reading'])).toStrictEqual({ method: 'cate.panel.requestClaim', args: { panelId: 'browser', narrative: 'Finish reading' }, resolvePanel: 'panel' })
  for (const surface of ['panel', 'browser', 'terminal']) {
    expect(request(surface === 'panel' ? [surface, 'close', 'p', '--if-unshared'] : [surface, 'close', '--panel', 'p', '--if-unshared']).args.ifUnshared).toBe(true)
  }
  expect(request(['agent', 'terminate', 'a', '--team', '--reason', 'Stop work'])).toStrictEqual({ method: 'cate.agent.terminate', args: { actorId: 'a', cascade: true, reason: 'Stop work' } })
})

test('T-U-5.2.04 waits through pending responses with the 65 second budget and prints the typed result', async () => {
  const sent: Array<{ method: string; args: Record<string, unknown> }> = []
  let polls = 0
  const result = { actorId: 'a', outcome: 'done', summary: 'Reviewed sources' }
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)); sent.push(body)
    return { ok: true, status: 200, json: async () => ({ result: body.method === 'cate.actor.list' ? [{ id: 'a', displayName: 'Worker', endedAt: 'now' }] : ++polls === 1 ? { pending: true } : { pending: false, result } }) }
  }) as unknown as typeof globalThis.fetch
  const stdout = vi.fn(), stderr = vi.fn()
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  await expect(run(['agent', 'wait', 'Worker', '--timeout', '60'], { fetch, env: { COOPERATE_API: 'http://localhost:1234/invoke', COOPERATE_TOKEN: 'token' }, stdout, stderr })).resolves.toBe(0)
  expect(sent[0]).toMatchObject({ method: 'cate.actor.list', args: { all: true } })
  expect(sent.slice(1)).toStrictEqual([{ method: 'cate.agent.wait', args: { actorId: 'a', timeoutSeconds: 60 } }, { method: 'cate.agent.wait', args: { actorId: 'a', timeoutSeconds: 60 } }])
  expect(timeout).toHaveBeenCalledWith(65_000)
  expect(JSON.parse(stdout.mock.calls[0][0])).toStrictEqual(result)
  expect(stderr).not.toHaveBeenCalled()
  expect(() => request(['agent', 'wait', 'a', '--timeout', '61'])).toThrow(UsageError)
})

test('T-U-5.2.40 forwards an explicitly empty summary to the host retry validation', () => {
  expect(request(['agent', 'return', '--outcome', 'done', '--summary', ''])).toStrictEqual({ method: 'cate.agent.return', args: { outcome: 'done', summary: '' } })
})
