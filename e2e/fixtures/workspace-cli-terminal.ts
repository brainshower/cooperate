// Run the real `cooperate` CLI inside a real Cate terminal and read its output.
//
// Extracted from cooperate-cli.spec.ts's own copy so a second spec can drive the CLI
// without forking the harness. cooperate-cli.spec.ts keeps its local copy: it is
// Phase B/C verified work and rewriting it to import this would put green tests
// at risk for no behavioural gain.

import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { BRAND } from '../../src/shared/brand'

function shellQuote(value: string): string {
  if (process.platform === 'win32') return `'${value.replace(/'/g, "''")}'`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Build a shell command line invoking the CLI (the registry's command name) with the given argv. */
export function cate(...args: string[]): string {
  return `${BRAND.pinned.cliCommand} ${args.map(shellQuote).join(' ')}`
}

let commandSequence = 0

/** Type a command into a real terminal panel and return its exit code+output. */
export async function runInCateTerminal(
  page: Page,
  nodeId: string,
  command: string,
  timeout = 20_000,
): Promise<{ code: number; output: string }> {
  const sequence = ++commandSequence
  const begin = `__CATE_BEGIN_${sequence}__`
  const end = `__CATE_END_${sequence}__`
  const wrapped = process.platform === 'win32'
    ? `Write-Output ("__CATE_{0}_${sequence}__" -f "BEGIN"); ${command}; $cateStatus=$LASTEXITCODE; Write-Output ("__CATE_{0}_${sequence}__:{1}" -f "END",$cateStatus)\r`
    : `printf '\\n__CATE_%s_${sequence}__\\n' BEGIN; ${command}; cate_status=$?; printf '\\n__CATE_%s_${sequence}__:%s\\n' END "$cate_status"\r`

  const accepted = await page.evaluate(
    ({ id, data }) => window.__cateE2E!.writeTerminal(id, data),
    { id: nodeId, data: wrapped },
  )
  expect(accepted).toBe(true)

  // Playwright's default poll backoff is [100, 250, 500, 1000]ms, so a CLI call
  // that finishes in 50ms still waits ~350ms for the next tick. These commands
  // are short and numerous — `browser-partitions` alone makes 278 of them — so
  // the schedule, not the command, was setting the floor. Tighter early ticks
  // keep the same 20s ceiling.
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId),
    { timeout, intervals: [50, 50, 100, 100, 250, 500] },
  ).toContain(`${end}:`)

  const screen = await page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId)
  const endMatch = screen?.match(new RegExp(`${end}:(\\d+)`))
  expect(endMatch, screen ?? 'terminal unavailable').not.toBeNull()
  const endAt = screen!.lastIndexOf(endMatch![0])
  const beginAt = screen!.lastIndexOf(begin, endAt)
  expect(beginAt, screen ?? '').toBeGreaterThanOrEqual(0)
  return {
    code: Number(endMatch![1]),
    output: screen!.slice(beginAt + begin.length, endAt).trim(),
  }
}

/** Run a cooperate CLI command and require it to succeed. */
export async function runCate(page: Page, nodeId: string, ...args: string[]): Promise<string> {
  const result = await runInCateTerminal(page, nodeId, cate(...args))
  expect(result.code, `${args.join(' ')}\n${result.output}`).toBe(0)
  return result.output
}

/** Seed a terminal and wait for its PTY, the precondition for running the CLI. */
export async function readyTerminal(
  page: Page,
  seed: (page: Page, point: { x: number; y: number }) => Promise<string>,
  point: { x: number; y: number },
): Promise<string> {
  const nodeId = await seed(page, point)
  // `ready` is the PTY id that `terminalCreate` hands back to the registry
  // entry. A spawn has two end states, not one: a PTY, or a recorded failure, which
  // the panel holds behind its Retry button and which never becomes ready. Wait for
  // either, and report the whole state: `toMatchObject` names only the `ready` key,
  // while hasEntry/error say which startup step did not finish.
  let state: { ready: boolean; error: string | null } | undefined
  await expect.poll(
    async () => {
      state = await page.evaluate((id) => window.__cateE2E!.terminalStartupState(id), nodeId)
      return state.ready || state.error !== null
    },
    { timeout: 60_000 },
  ).toBe(true).catch((error: Error) => {
    error.message = `terminal ${nodeId} reached neither a PTY nor a spawn failure: ${JSON.stringify(state)}\n${error.message}`
    throw error
  })
  expect(state, `terminal ${nodeId} failed to spawn: ${JSON.stringify(state)}`).toMatchObject({ ready: true })
  return nodeId
}

/** Seed a coding-agent terminal whose CATE token is bound to an actor. */
export async function readyActorTerminal(
  page: Page,
  point: { x: number; y: number },
): Promise<string> {
  return readyTerminal(
    page,
    async (target, targetPoint) => target.evaluate(
      (p) => window.__cateE2E!.createCodingAgentTerminal(p),
      targetPoint,
    ),
    point,
  )
}

/**
 * The running app's first-party COOPERATE_API endpoint, read out of a real Cate
 * terminal's own environment (main/ipc/terminal.ts injects COOPERATE_API/COOPERATE_TOKEN
 * per terminal). Needed whenever a case has to post at the dispatch core rather
 * than through the CLI parser — argv the CLI would reject never reaches the
 * host, so a CLI-only sweep cannot tell "the host refuses this" from "the
 * parser refused it first".
 */
export async function readCateApiEnv(
  page: Page,
  nodeId: string,
): Promise<{ api: string; token: string }> {
  const echo = process.platform === 'win32'
    ? 'Write-Output "$env:COOPERATE_API|$env:COOPERATE_TOKEN"'
    : `printf '%s|%s\\n' "$COOPERATE_API" "$COOPERATE_TOKEN"`
  const r = await runInCateTerminal(page, nodeId, echo)
  const match = /(http:\/\/127\.0\.0\.1:\d+)\|(\S+)/.exec(r.output)
  // Deliberately not interpolating r.output — it carries the bearer token.
  expect(match, 'terminal exposes no COOPERATE_API/COOPERATE_TOKEN pair').not.toBeNull()
  return { api: match![1], token: match![2] }
}

/** POST a raw first-party COOPERATE_API request, bypassing the CLI entirely. */
export async function invokeCateApi(
  env: { api: string; token: string },
  method: string,
  args: Record<string, unknown>,
): Promise<{ status: number; error: string | null; result: unknown }> {
  const res = await fetch(env.api, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args }),
  })
  const body = await res.json() as { result?: { error?: unknown } }
  const error = typeof body?.result?.error === 'string' ? body.result.error : null
  return { status: res.status, error, result: body?.result }
}
