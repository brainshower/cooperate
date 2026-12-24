// Test Plan: phase-5-multi-agent-research §4.1
import { expect, vi, test } from 'vitest'
import { buildRequest, parseCli, run } from './workspaceCli'
const env = { COOPERATE_API: 'http://127.0.0.1:1', COOPERATE_TOKEN: 'test' }
const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
test('T-U-5.1.06 maps every lock flag and leaves panel claim non-blocking', () => {
  expect(request(['lock', 'acquire', 'external:x', '--count', '2', '--wait', '125'])).toStrictEqual({ method: 'cate.lock.acquire', args: { resource: 'external:x', count: 2, waitSeconds: 125 } })
  expect(request(['lock', 'release', 'lck_12345678'])).toStrictEqual({ method: 'cate.lock.release', args: { lockId: 'lck_12345678' } })
  expect(request(['lock', 'list', '--held-by', 'a', '--for', 'x'])).toStrictEqual({ method: 'cate.lock.list', args: { holder: 'a', resource: 'x' } })
  expect(request(['lock', 'force-release', 'x', '--holder', 'a'])).toStrictEqual({ method: 'cate.lock.forceRelease', args: { resource: 'x', holder: 'a' } })
  expect(() => request(['panel', 'claim', 'p', '--wait', '1'])).toThrow()
})
test('T-U-5.1.06 CLI resumes retained waiters with a65s budget and emits one JSON result', async () => {
  const calls: Record<string, unknown>[] = []
  const out = vi.fn()
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ result: calls.length < 3 ? { pending: true, waiterId: 'waiter' } : { ok: true, lock: { id: 'lock' } } }))
  })
  const spy = vi.spyOn(AbortSignal, 'timeout')
  try {
    await expect(run(['lock', 'acquire', 'x', '--wait', '125'], { fetch, env, stdout: out, stderr: vi.fn() })).resolves.toBe(0)
    expect(calls).toStrictEqual([
      { method: 'cate.lock.acquire', args: { resource: 'x', waitSeconds: 125 } },
      ...Array.from({ length: 2 }, () => ({ method: 'cate.lock.acquire', args: { resource: 'x', waitSeconds: 125, waiterId: 'waiter' } })),
    ])
    expect(spy.mock.calls.map(([ms]) => ms)).toStrictEqual([65_000, 65_000, 65_000])
    expect(out).toHaveBeenCalledExactlyOnceWith('{"lock":{"id":"lock"}}')
  } finally { spy.mockRestore() }
})
test.each([['no-actor', 3], ['disabled', 4], ['first-party-only', 1]])('T-U-5.1.06 maps %s to exit%s', async (code, exit) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ result: { ok: false, code, message: 'refused' } })))
  await expect(run(['lock', 'list'], { fetch, env, stdout: vi.fn(), stderr: vi.fn() })).resolves.toBe(exit)
})
