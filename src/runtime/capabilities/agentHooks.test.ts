// =============================================================================
// Daemon-side agent hooks capability tests — the REAL implementation, no
// mocks: the hooks dir materializes on disk, the loopback ingestion endpoint
// runs, the generated bridge executes under /bin/sh, and workspace
// preparation writes/merges project hook files. The capability runs on every
// platform (win32 gets a .cmd wrapper); only the sh-wrapper exec test is
// POSIX-gated.
// =============================================================================
// Test Plan: cooperate-rename §4.1

import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, vi, it } from 'vitest'
import {
  bridgeHookCommand,
  createAgentHooksCapability,
  defaultAgentHooksDir,
  ensureGitExcluded,
  isRepoLocalCwd,
  type AgentHooksCapability,
} from './agentHooks'
import { CATE_HOOK_MARKER, agentHookFolder, type AgentHookEvent } from '../../shared/agentHooks'
import { BRAND } from '../../shared/brand'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { swappedBrandModule, SWAPPED_PINNED } from '../../test/brandSwap'

// These cases spawn real hook-bridge children and allow each child 15s. Vitest's
// default per-test budget is 5s, so under full-suite contention the test gave up
// before the child it was waiting on was even out of time. The test must
// outlast the child, so a genuine hang surfaces as the child's own error rather
// than an uninformative 'Test timed out'.
const SUBPROCESS_TEST_TIMEOUT_MS = 30_000

const posix = process.platform !== 'win32'

const cleanups: Array<() => void> = []
afterAll(() => {
  for (const fn of cleanups.reverse()) {
    try { fn() } catch { /* best-effort */ }
  }
})

function tmpDir(sub: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `cooperate-hooks-test-${sub}-`))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Every test capability gets its OWN hooks dir (the production default is a
 *  fixed per-user dir — sharing it across tests would leak state and files
 *  into the real ~/.cooperate). */
function makeCap(
  deps: {
    hooksDir?: string
    nodePath?: string
    interruptPollMs?: number
    readInterruptTail?: (file: string, from: number) => Promise<string>
    onPost?: (post: { terminalId: string; agentId: string; pid?: number }) => void | Promise<void>
  } = {},
): AgentHooksCapability {
  const cap = createAgentHooksCapability({ hooksDir: tmpDir('stable'), ...deps })
  cleanups.push(() => cap.dispose())
  return cap
}

function collect(cap: AgentHooksCapability): AgentHookEvent[] {
  const events: AgentHookEvent[] = []
  cleanups.push(cap.subscribe((e) => events.push(e)))
  return events
}

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const post = (url: string, token: string | null, body: unknown): Promise<Response> =>
  fetch(`${url}/hook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })

describe('agentHooks capability', () => {
  it('Windows hook commands run .cmd wrappers through cmd.exe', () => {
    const wrapper = 'C:\\Users\\N3231\\.cooperate\\agent-hooks\\cooperate-hook-bridge-claude-code.cmd'

    expect(bridgeHookCommand(wrapper, 'win32')).toBe(`cmd.exe /d /c "${wrapper}"`)
    expect(bridgeHookCommand('/home/u/.cooperate/agent-hooks/cooperate-hook-bridge-claude-code', 'linux')).toBe(
      '/home/u/.cooperate/agent-hooks/cooperate-hook-bridge-claude-code',
    )
  })

  it('envForPty plants the hook env, agent-agnostic and non-clobbering', async () => {
    const cap = makeCap()
    const env = await cap.envForPty('rpty-1-local', { PATH: '/usr/bin:/bin', HOME: '/home/u' })

    expect(env[ENV_NAMES.TERMINAL_ID]).toBe('rpty-1-local')
    expect(env[ENV_NAMES.HOOK_ENDPOINT]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(env[ENV_NAMES.HOOK_TOKEN]).toMatch(/^[0-9a-f]{64}$/)
    // Untouched caller env survives — including PATH: injection is file/env
    // only, so nothing is prepended.
    expect(env.HOME).toBe('/home/u')
    expect(env.PATH).toBe('/usr/bin:/bin')

    // Injection is workspace files only — no per-agent env is planted.
    expect(Object.keys(env).filter((k) => !k.startsWith(BRAND.pinned.envPrefix)).sort()).toStrictEqual(['HOME', 'PATH'])

    const env2 = await cap.envForPty('rpty-2-local', { PATH: '/bin' })
    // The token is PER TERMINAL — one pty's env spoofs nothing for another.
    expect(env2[ENV_NAMES.HOOK_TOKEN]).toMatch(/^[0-9a-f]{64}$/)
    expect(env2[ENV_NAMES.HOOK_TOKEN]).not.toBe(env[ENV_NAMES.HOOK_TOKEN])
  })

  it('a failed setup yields a plain shell, then a retry on the same dir succeeds', async () => {
    // Fail setup at the endpoint bind — the last setup step, so the stable
    // dir is already partially built. That partial dir is harmless (stale
    // files are overwritten) and the retry must reuse it.
    const serverSpy = vi.spyOn(http, 'createServer').mockImplementationOnce(() => {
      throw new Error('boom')
    })
    try {
      const cap = makeCap()
      const env = await cap.envForPty('rpty-fail', { PATH: '/bin' })
      expect(env).toStrictEqual({ PATH: '/bin' }) // failed setup → plain shell
      // The reset retries setup on the next PTY create — and now succeeds.
      const env2 = await cap.envForPty('rpty-retry', { PATH: '/bin' })
      expect(env2[ENV_NAMES.HOOK_ENDPOINT]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    } finally {
      serverSpy.mockRestore()
    }
  })

  it('the bridge path is stable across capability restarts (repo hook files embed it)', async () => {
    // Requirement pinned by codex trust: hooks.json embeds the bridge path,
    // and codex's persisted hook trust hashes over it — a per-boot path would
    // rewrite user repos and re-prompt "modified since last trusted" on
    // every app restart. Two setup cycles over the same stable dir must
    // yield byte-identical bridge locations.
    const stable = tmpDir('stable-reuse')
    // The wrapper is a .cmd on win32, a bare sh script on POSIX.
    const wrapperName = posix ? 'cooperate-hook-bridge-codex' : 'cooperate-hook-bridge-codex.cmd'
    const cap1 = createAgentHooksCapability({ hooksDir: stable })
    const { dir: dir1 } = await cap1.endpoint()
    expect(dir1).toBe(stable)
    const bridge1 = path.join(dir1, wrapperName)
    expect(existsSync(bridge1)).toBe(true)
    cap1.dispose()
    // dispose keeps the dir — the embedded paths must survive restarts.
    expect(existsSync(bridge1)).toBe(true)

    const cap2 = createAgentHooksCapability({ hooksDir: stable })
    cleanups.push(() => cap2.dispose())
    const { dir: dir2 } = await cap2.endpoint()
    expect(dir2).toBe(dir1)
    expect(existsSync(path.join(dir2, wrapperName))).toBe(true)
  })

  it('ingestion: valid posts emit normalized events; bad token / unknown payloads do not', async () => {
    const cap = makeCap()
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()

    const claudeStart = {
      hook_event_name: 'SessionStart',
      source: 'startup',
      session_id: '11111111-2222-4333-8444-555555555555',
      transcript_path: '/h/.claude/projects/x/1.jsonl',
      cwd: '/w',
    }
    expect((await post(url, tokenFor('rpty-9'), { agentId: 'claude-code', terminalId: 'rpty-9', payload: claudeStart })).status).toBe(204)
    await waitFor(() => events.length === 1)
    expect(events[0]).toMatchObject({
      terminalId: 'rpty-9',
      agentId: 'claude-code',
      kind: 'session-start',
      sessionId: claudeStart.session_id,
      cwd: '/w',
    })

    // Wrong/missing token → rejected, no event.
    expect((await post(url, 'not-the-token', { agentId: 'claude-code', terminalId: 'rpty-9', payload: claudeStart })).status).toBe(401)
    expect((await post(url, null, { agentId: 'claude-code', terminalId: 'rpty-9', payload: claudeStart })).status).toBe(401)
    // ANOTHER terminal's valid token → rejected: the token is bound to the
    // terminalId the post claims, so one pty's env can't forge events for a
    // different terminal.
    expect((await post(url, tokenFor('rpty-other'), { agentId: 'claude-code', terminalId: 'rpty-9', payload: claudeStart })).status).toBe(401)
    // Unknown agent / untracked payload / missing terminal id → accepted, dropped.
    await post(url, tokenFor('rpty-9'), { agentId: 'nope', terminalId: 'rpty-9', payload: claudeStart })
    await post(url, tokenFor('rpty-9'), { agentId: 'claude-code', terminalId: 'rpty-9', payload: { hook_event_name: 'PreToolUse' } })
    await post(url, tokenFor(''), { agentId: 'claude-code', terminalId: '', payload: claudeStart })
    await new Promise((r) => setTimeout(r, 100))
    expect(events).toHaveLength(1)
  })

  it('onPost fires per authenticated known-agent post — awaited before the response, with the lineage pid', async () => {
    const calls: Array<{ terminalId: string; agentId: string; pid?: number }> = []
    let postSettledBeforeResponse = false
    const cap = makeCap({
      onPost: async (post) => {
        // Async on purpose: the response must WAIT for this (the bridge holds
        // its process chain alive only until it hears back).
        await new Promise((r) => setTimeout(r, 50))
        calls.push(post)
        postSettledBeforeResponse = true
      },
    })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()

    const payload = { hook_event_name: 'Stop', session_id: '11111111-2222-4333-8444-555555555555', cwd: '/w' }
    const res = await post(url, tokenFor('rpty-p'), { agentId: 'claude-code', terminalId: 'rpty-p', pid: 4242, payload })
    expect(res.status).toBe(204)
    expect(postSettledBeforeResponse).toBe(true)
    expect(calls).toStrictEqual([{ terminalId: 'rpty-p', agentId: 'claude-code', pid: 4242 }])
    await waitFor(() => events.length === 1)

    // A payload that normalizes to null still proves the agent is alive.
    await post(url, tokenFor('rpty-p'), { agentId: 'claude-code', terminalId: 'rpty-p', pid: 4242, payload: { hook_event_name: 'PreToolUse' } })
    await waitFor(() => calls.length === 2)
    expect(events).toHaveLength(1) // still no normalized event

    // Missing/malformed pid → undefined (the tracker ignores it), never a crash.
    await post(url, tokenFor('rpty-p'), { agentId: 'claude-code', terminalId: 'rpty-p', pid: 'nope', payload })
    await waitFor(() => calls.length === 3)
    expect(calls[2].pid).toBeUndefined()

    // No onPost for a bad token or an unknown agent.
    await post(url, 'wrong-token', { agentId: 'claude-code', terminalId: 'rpty-p', pid: 4242, payload })
    await post(url, tokenFor('rpty-p'), { agentId: 'not-an-agent', terminalId: 'rpty-p', pid: 4242, payload })
    await new Promise((r) => setTimeout(r, 150))
    expect(calls).toHaveLength(3)
  })

  it.skipIf(!posix)('the generated bridge posts a stdin payload end-to-end (sh wrapper → node → HTTP)', async () => {
    const posts: Array<{ agentId: string; pid?: number }> = []
    const cap = makeCap({ onPost: (p) => { posts.push(p) } })
    const events = collect(cap)
    const { dir } = await cap.endpoint()
    const env = await cap.envForPty('rpty-bridge', { PATH: '/usr/bin:/bin' })

    const bridge = path.join(dir, 'cooperate-hook-bridge-codex')
    const payload = {
      hook_event_name: 'PermissionRequest',
      session_id: '99999999-1111-4222-8333-444444444444',
      turn_id: 'turn-1',
      tool_name: 'Bash',
      tool_input: { command: 'touch needs-approval.txt' },
      cwd: '/w',
    }
    await new Promise<void>((resolve, reject) => {
      const child = execFile(bridge, [], { env, timeout: 15_000 }, (err, stdout) => {
        if (err) reject(err)
        else {
          // No stdout on purpose — every CLI accepts silent exit-0.
          expect(stdout).toBe('')
          resolve()
        }
      })
      child.stdin!.end(JSON.stringify(payload))
    })
    await waitFor(() => events.length === 1)
    expect(events[0]).toMatchObject({
      terminalId: 'rpty-bridge',
      agentId: 'codex',
      kind: 'permission-wait',
      sessionId: payload.session_id,
    })
    expect(events[0].raw.turn_id).toBe('turn-1')
    // The bridge reports its PARENT as the lineage pid. The sh wrapper execs
    // node in place, so the bridge's parent here is THIS test process — in
    // production it is the agent CLI (or its sh hook-command layer), which is
    // what the presence tracker walks up from.
    expect(posts).toStrictEqual([{ terminalId: 'rpty-bridge', agentId: 'codex', pid: process.pid }])
  }, SUBPROCESS_TEST_TIMEOUT_MS)

  it.skipIf(!posix)('the wrapper exits silently when its node binary is gone', async () => {
    // A hook failure must never surface into the user's agent turn. The wrapper
    // embeds an absolute node path, and that path CAN go missing — a runtime
    // re-provision used to delete and re-extract the very tree it points into,
    // and the raw exec error landed in the agent transcript as
    // "cannot execute: No such file or directory".
    const cap = makeCap({ nodePath: path.join(tmpDir('no-node'), 'runtime', 'bin', 'node') })
    const events = collect(cap)
    const { dir } = await cap.endpoint()
    const env = await cap.envForPty('rpty-nonode', { PATH: '/usr/bin:/bin' })

    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      let err = ''
      const child = execFile(path.join(dir, 'cooperate-hook-bridge-claude-code'), [], { env, timeout: 15_000 })
      child.stderr!.on('data', (chunk) => { err += String(chunk) })
      child.stdin!.on('error', () => { /* wrapper may exit before reading stdin */ })
      child.on('close', (c) => resolve({ code: c, stderr: err }))
      child.stdin!.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') reject(error)
      })
      child.stdin!.end(JSON.stringify({ hook_event_name: 'SessionStart', cwd: '/w' }))
    })

    expect(code, 'a missing node must not fail the hook').toBe(0)
    expect(stderr, 'and must not print anything the agent would show the user').toBe('')
    expect(events).toStrictEqual([])
  }, SUBPROCESS_TEST_TIMEOUT_MS)

  // Cross-vendor guard. grok scans .claude/settings.local.json (and
  // .cursor/hooks.json) by default, so a grok session ALSO spawns the wrapper
  // Cate injected for claude — with a grok payload. GROK_HOOK_EVENT is a
  // reserved var grok's runner injects into every hook process it spawns, so
  // it deterministically identifies the caller: the claude wrapper must stay
  // silent when grok ran it, and the grok wrapper must stay silent when
  // anything else did. Contract pinned live in agentHookContracts.itest.ts.
  it.skipIf(!posix)('the bridge drops posts whose agent disagrees with GROK_HOOK_EVENT', async () => {
    const posts: Array<{ agentId: string }> = []
    const cap = makeCap({ onPost: (p) => { posts.push(p) } })
    const events = collect(cap)
    const { dir } = await cap.endpoint()
    const baseEnv = await cap.envForPty('rpty-guard', { PATH: '/usr/bin:/bin' })

    const fire = (agent: string, env: Record<string, string>, payload: object): Promise<void> =>
      new Promise((resolve, reject) => {
        const child = execFile(path.join(dir, `cooperate-hook-bridge-${agent}`), [], { env, timeout: 15_000 },
          (err) => (err ? reject(err) : resolve()))
        child.stdin!.end(JSON.stringify(payload))
      })

    const grokPayload = { hookEventName: 'session_start', sessionId: 'aaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee', cwd: '/w' }
    const grokEnv = { ...baseEnv, GROK_HOOK_EVENT: 'session_start' }

    // grok ran the CLAUDE wrapper (compat scan) — dropped, not misattributed.
    await fire('claude-code', grokEnv, grokPayload)
    // claude ran the GROK wrapper — impossible in practice, but the guard is
    // symmetric, so this drops too.
    await fire('grok', baseEnv, grokPayload)
    expect(posts, 'neither mismatched invocation reached the daemon').toStrictEqual([])
    expect(events).toStrictEqual([])

    // The matching pair posts normally.
    await fire('grok', grokEnv, grokPayload)
    await waitFor(() => events.length === 1)
    expect(events[0]).toMatchObject({ agentId: 'grok', kind: 'session-start', sessionId: grokPayload.sessionId })
    expect(posts).toStrictEqual([{ terminalId: 'rpty-guard', agentId: 'grok', pid: process.pid }])
  }, SUBPROCESS_TEST_TIMEOUT_MS)

  it('prepareWorkspace writes the claude + codex + cursor + grok + pi hook files and git-excludes them', async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws')
    mkdirSync(path.join(cwd, '.git')) // enough of a repo for info/exclude
    // 'auto' (the default) injects only where the agent's config folder already
    // exists — seed all five so this covers every file writer.
    for (const id of ['claude-code', 'codex', 'cursor', 'grok', 'pi'] as const) {
      mkdirSync(path.join(cwd, agentHookFolder(id)!))
    }

    await cap.prepareWorkspace(cwd)

    const claudeSettings = JSON.parse(readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf-8')) as {
      hooks: Record<string, unknown>
    }
    expect(Object.keys(claudeSettings.hooks)).toContain('SessionStart')
    expect(Object.keys(claudeSettings.hooks)).toContain('Stop')

    // codex discovers <project>/.codex/hooks.json itself (repo scope) — the
    // command must be the stable bridge path, with codex's timeout field.
    const codexHooks = JSON.parse(readFileSync(path.join(cwd, '.codex', 'hooks.json'), 'utf-8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string; timeout: number }> }>>
    }
    expect(Object.keys(codexHooks.hooks)).toContain('PermissionRequest')
    const { dir } = await cap.endpoint()
    expect(codexHooks.hooks.SessionStart[0].hooks[0]).toMatchObject({
      command: bridgeHookCommand(
        path.join(dir, posix ? 'cooperate-hook-bridge-codex' : 'cooperate-hook-bridge-codex.cmd'),
        process.platform,
      ),
      timeout: 60,
    })

    // cursor discovers <workspace>/.cursor/hooks.json itself — its schema is
    // the flat {version, hooks: {event: [{command}]}} shape.
    const cursorHooks = JSON.parse(readFileSync(path.join(cwd, '.cursor', 'hooks.json'), 'utf-8')) as {
      version: number
      hooks: Record<string, Array<{ command: string }>>
    }
    expect(cursorHooks.version).toBe(1)
    expect(cursorHooks.hooks.sessionStart[0].command).toBe(
      bridgeHookCommand(
        path.join(dir, posix ? 'cooperate-hook-bridge-cursor' : 'cooperate-hook-bridge-cursor.cmd'),
        process.platform,
      ),
    )

    // grok merges every *.json in <project>/.grok/hooks; Cate owns cooperate-hook.json
    // there. CamelCase event keys, 60s timeout, PreToolUse deliberately absent.
    const grokHooks = JSON.parse(readFileSync(path.join(cwd, '.grok', 'hooks', 'cooperate-hook.json'), 'utf-8')) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string; timeout: number }> }>>
    }
    expect(Object.keys(grokHooks.hooks)).toContain('Notification')
    expect(grokHooks.hooks.PreToolUse).toBeUndefined()
    expect(grokHooks.hooks.SessionStart[0].hooks[0]).toMatchObject({
      command: bridgeHookCommand(
        path.join(dir, posix ? 'cooperate-hook-bridge-grok' : 'cooperate-hook-bridge-grok.cmd'),
        process.platform,
      ),
      timeout: 60,
    })

    // pi's extension is auto-discovered from <cwd>/.pi/extensions — self-gated
    // on the hook env, so it is inert outside Cate terminals.
    const piExt = readFileSync(path.join(cwd, '.pi', 'extensions', 'cooperate-hook.ts'), 'utf-8')
    expect(piExt).toContain(ENV_NAMES.HOOK_ENDPOINT)

    const exclude = readFileSync(path.join(cwd, '.git', 'info', 'exclude'), 'utf-8')
    expect(exclude).toContain('/.claude/settings.local.json')
    expect(exclude).toContain('/.codex/hooks.json')
    expect(exclude).toContain('/.cursor/hooks.json')
    expect(exclude).toContain('/.grok/hooks/cooperate-hook.json')
    expect(exclude).toContain('/.pi/extensions/cooperate-hook.ts')

    // Idempotent: a second prepare does not duplicate exclude lines.
    await cap.prepareWorkspace(cwd)
    const exclude2 = readFileSync(path.join(cwd, '.git', 'info', 'exclude'), 'utf-8')
    expect(exclude2.split('\n').filter((l) => l === '/.claude/settings.local.json')).toHaveLength(1)
    expect(exclude2.split('\n').filter((l) => l === '/.codex/hooks.json')).toHaveLength(1)
    expect(exclude2.split('\n').filter((l) => l === '/.pi/extensions/cooperate-hook.ts')).toHaveLength(1)
  })

  it('prepareWorkspace never touches the user home dir or a non-absolute cwd', async () => {
    // ~/.codex and ~/.claude are the CLIs' USER-GLOBAL config dirs — writing
    // agent files there is exactly the policy isRepoLocalCwd enforces.
    const home = os.homedir()
    expect(isRepoLocalCwd(home, home)).toBe(false)
    expect(isRepoLocalCwd(home + path.sep, home)).toBe(false) // trailing-slash spelling
    expect(isRepoLocalCwd('', home)).toBe(false)
    expect(isRepoLocalCwd('relative/path', home)).toBe(false)
    expect(isRepoLocalCwd(path.join(home, 'code', 'repo'), home)).toBe(true)

    const cap = makeCap()
    // The guard actually short-circuits prepareWorkspace: forcing every agent
    // 'on' would otherwise write into home, so an UNTOUCHED home subtree proves
    // it.
    //
    // Untouched, not absent. `~/.codex/hooks.json` is the developer's own
    // user-global Codex config and may legitimately exist on the machine
    // running this suite — asserting it is absent fails on any such machine
    // while saying nothing about the guard. What the guard promises is that
    // prepareWorkspace does not create or modify it, so that is what is
    // asserted: same existence, same size, same mtime, before and after. The
    // guard cannot be exercised against a fake home, because prepareWorkspace
    // resolves the real one itself.
    const homeHooks = path.join(home, '.codex', 'hooks.json')
    const before = existsSync(homeHooks) ? statSync(homeHooks) : null
    const forceOn = { 'claude-code': 'on', codex: 'on', cursor: 'on', pi: 'on' } as const
    await cap.prepareWorkspace(home, forceOn)
    await cap.prepareWorkspace('', forceOn)
    const after = existsSync(homeHooks) ? statSync(homeHooks) : null
    expect(after === null, 'prepareWorkspace must not create ~/.codex/hooks.json').toBe(before === null)
    if (before && after) {
      expect(after.size, 'prepareWorkspace must not rewrite ~/.codex/hooks.json').toBe(before.size)
      expect(after.mtimeMs, 'prepareWorkspace must not touch ~/.codex/hooks.json').toBe(before.mtimeMs)
    }

    // Sanity: the same capability still prepares a real workspace.
    const cwd = tmpDir('ws-guard')
    await cap.prepareWorkspace(cwd, forceOn)
    expect(existsSync(path.join(cwd, '.codex', 'hooks.json'))).toBe(true)
  })

  it('prepareWorkspace leaves other files in .pi/extensions alone and reclaims a drifted cooperate-hook.ts', async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws-pi')
    // .pi already exists here, so 'auto' injects pi.
    mkdirSync(path.join(cwd, '.pi', 'extensions'), { recursive: true })
    writeFileSync(path.join(cwd, '.pi', 'extensions', 'user-ext.ts'), '// mine\n')
    writeFileSync(path.join(cwd, '.pi', 'extensions', 'cooperate-hook.ts'), '// stale or edited\n')

    await cap.prepareWorkspace(cwd)

    expect(readFileSync(path.join(cwd, '.pi', 'extensions', 'user-ext.ts'), 'utf-8')).toBe('// mine\n')
    // Cate owns cooperate-hook.ts outright — drifted content is rewritten.
    expect(readFileSync(path.join(cwd, '.pi', 'extensions', 'cooperate-hook.ts'), 'utf-8')).toContain(ENV_NAMES.HOOK_ENDPOINT)
  })

  it('prepareWorkspace never clobbers unparseable user hook files and skips CLIs with no folder', async () => {
    const capAll = makeCap()
    const cwd = tmpDir('ws2')
    // .claude exists (so 'auto' injects claude) but its settings are broken —
    // the merge leaves an unparseable user file untouched.
    mkdirSync(path.join(cwd, '.claude'), { recursive: true })
    writeFileSync(path.join(cwd, '.claude', 'settings.local.json'), '{broken json')
    await capAll.prepareWorkspace(cwd)
    expect(readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf-8')).toBe('{broken json')

    // No agent folders present → 'auto' writes nothing at all.
    const capNone = makeCap()
    const cwd2 = tmpDir('ws3')
    await capNone.prepareWorkspace(cwd2)
    expect(existsSync(path.join(cwd2, '.claude'))).toBe(false)
    expect(existsSync(path.join(cwd2, '.codex'))).toBe(false)
    expect(existsSync(path.join(cwd2, '.cursor'))).toBe(false)
    expect(existsSync(path.join(cwd2, '.pi'))).toBe(false)
  })

  it('auto injects only agents whose config folder already exists', async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws-auto')
    mkdirSync(path.join(cwd, '.git'))
    mkdirSync(path.join(cwd, '.codex')) // only codex is "in use" here

    await cap.prepareWorkspace(cwd) // no config → all 'auto'

    expect(existsSync(path.join(cwd, '.codex', 'hooks.json'))).toBe(true)
    // The rest have no folder → auto skips them (no litter).
    expect(existsSync(path.join(cwd, '.claude'))).toBe(false)
    expect(existsSync(path.join(cwd, '.cursor'))).toBe(false)
    expect(existsSync(path.join(cwd, '.pi'))).toBe(false)
  })

  it('auto also uses the base workspace folder signal but writes only in the linked worktree', async () => {
    const cap = makeCap()
    const baseCwd = tmpDir('ws-auto-base')
    const worktreeCwd = tmpDir('ws-auto-worktree')
    mkdirSync(path.join(baseCwd, '.claude'))
    mkdirSync(path.join(worktreeCwd, '.git'))

    await cap.prepareWorkspace(worktreeCwd, undefined, baseCwd)

    expect(existsSync(path.join(worktreeCwd, '.claude', 'settings.local.json'))).toBe(true)
    expect(existsSync(path.join(baseCwd, '.claude', 'settings.local.json'))).toBe(false)
    // Other agents remain gated when their folder is absent in both checkouts.
    expect(existsSync(path.join(worktreeCwd, '.codex'))).toBe(false)
    expect(existsSync(path.join(worktreeCwd, '.cursor'))).toBe(false)
    expect(existsSync(path.join(worktreeCwd, '.pi'))).toBe(false)
  })

  it("'on' injects with no pre-existing folder; 'off' strips our entries but keeps the user's", async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws-onoff')
    mkdirSync(path.join(cwd, '.git'))
    // Pre-seed a user permission + a user hook so we can prove merge and strip
    // both preserve user content in this shared file.
    mkdirSync(path.join(cwd, '.claude'))
    writeFileSync(
      path.join(cwd, '.claude', 'settings.local.json'),
      JSON.stringify(
        { permissions: { allow: ['Bash(ls:*)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'user-thing' }] }] } },
        null,
        2,
      ) + '\n',
    )

    await cap.prepareWorkspace(cwd, { 'claude-code': 'on' })
    let settings = JSON.parse(readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf-8')) as {
      permissions: { allow: string[] }
      hooks: Record<string, unknown>
    }
    expect(JSON.stringify(settings.hooks.SessionStart)).toContain('cooperate-hook') // ours added
    expect(settings.permissions.allow).toStrictEqual(['Bash(ls:*)']) // user field kept
    expect(JSON.stringify(settings.hooks.Stop)).toContain('user-thing') // user hook kept

    await cap.prepareWorkspace(cwd, { 'claude-code': 'off' })
    settings = JSON.parse(readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf-8'))
    expect(JSON.stringify(settings)).not.toContain('cooperate-hook') // ours stripped
    expect(settings.permissions.allow).toStrictEqual(['Bash(ls:*)']) // user field survives
    expect(JSON.stringify(settings.hooks.Stop)).toContain('user-thing') // user hook survives
  })

  it("'off' deletes pi's owned extension but leaves user extensions", async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws-pi-off')
    mkdirSync(path.join(cwd, '.pi', 'extensions'), { recursive: true })
    writeFileSync(path.join(cwd, '.pi', 'extensions', 'user-ext.ts'), '// mine\n')

    await cap.prepareWorkspace(cwd) // auto: .pi exists → injects pi
    expect(existsSync(path.join(cwd, '.pi', 'extensions', 'cooperate-hook.ts'))).toBe(true)

    await cap.prepareWorkspace(cwd, { pi: 'off' })
    expect(existsSync(path.join(cwd, '.pi', 'extensions', 'cooperate-hook.ts'))).toBe(false)
    expect(readFileSync(path.join(cwd, '.pi', 'extensions', 'user-ext.ts'), 'utf-8')).toBe('// mine\n')
  })

  it('opencode: auto gates the plugin file on .opencode, off removes it', async () => {
    const cap = makeCap()
    const rel = path.join('.opencode', 'plugin', 'cooperate-hook.js')
    const gated = tmpDir('ws-opencode-auto')

    // auto + no .opencode folder → no file (the ambient env var still covers it).
    await cap.prepareWorkspace(gated)
    expect(existsSync(path.join(gated, rel))).toBe(false)

    // 'on' writes it even without the folder; it must land in opencode's scan
    // glob (`{plugin,plugins}/*.{ts,js}`) and carry Cate's marker.
    await cap.prepareWorkspace(gated, { opencode: 'on' })
    expect(readFileSync(path.join(gated, rel), 'utf-8')).toContain(CATE_HOOK_MARKER)

    await cap.prepareWorkspace(gated, { opencode: 'off' })
    expect(existsSync(path.join(gated, rel))).toBe(false)

    // auto + .opencode present → injected, and a user's own plugin is left alone.
    const used = tmpDir('ws-opencode-used')
    mkdirSync(path.join(used, '.opencode', 'plugin'), { recursive: true })
    writeFileSync(path.join(used, '.opencode', 'plugin', 'user.js'), '// mine\n')
    await cap.prepareWorkspace(used)
    expect(existsSync(path.join(used, rel))).toBe(true)
    await cap.prepareWorkspace(used, { opencode: 'off' })
    expect(existsSync(path.join(used, rel))).toBe(false)
    expect(readFileSync(path.join(used, '.opencode', 'plugin', 'user.js'), 'utf-8')).toBe('// mine\n')
  })

  it('inspectWorkspace reports per-agent folder + injected state for the Settings UI', async () => {
    const cap = makeCap()
    const cwd = tmpDir('ws-inspect')
    mkdirSync(path.join(cwd, '.git'))
    mkdirSync(path.join(cwd, '.claude')) // folder present but left un-injected
    mkdirSync(path.join(cwd, '.codex')) // injected below
    await cap.prepareWorkspace(cwd, { codex: 'on', 'claude-code': 'off' })

    const states = await cap.inspectWorkspace(cwd)
    const byId = Object.fromEntries(states.map((s) => [s.agentId, s]))

    expect(byId.codex).toMatchObject({ folderPresent: true, injected: true })
    expect(byId['claude-code']).toMatchObject({ folderPresent: true, injected: false })
    expect(byId.cursor).toMatchObject({ folderPresent: false, injected: false })
    expect(byId.pi).toMatchObject({ folderPresent: false, injected: false })
    // opencode injects a repo file like every other agent.
    expect(byId.opencode).toMatchObject({ folderPresent: false, injected: false })
    // Every agent carries a display name for the UI.
    expect(states.every((s) => s.displayName.length > 0)).toBe(true)
  })

  it('inspectWorkspace touches no files for a home / relative cwd', async () => {
    const cap = makeCap()
    const states = await cap.inspectWorkspace(os.homedir())
    expect(states.length).toBeGreaterThan(0) // still lists agents for the UI
    expect(states.every((s) => !s.folderPresent && !s.injected)).toBe(true)
  })

  it('subscribe/unsubscribe stops delivery; dispose keeps the stable hooks dir', async () => {
    const cap = createAgentHooksCapability({ hooksDir: tmpDir('dispose') })
    const { url, tokenFor, dir } = await cap.endpoint()
    const events: AgentHookEvent[] = []
    const unsub = cap.subscribe((e) => events.push(e))
    const payload = { event: 'agent_end', sessionId: 's-1', sessionFile: '/f', cwd: '/w' }
    await post(url, tokenFor('t'), { agentId: 'pi', terminalId: 't', payload })
    await waitFor(() => events.length === 1)
    unsub()
    await post(url, tokenFor('t'), { agentId: 'pi', terminalId: 't', payload })
    await new Promise((r) => setTimeout(r, 100))
    expect(events).toHaveLength(1)

    cap.dispose()
    const env = await cap.envForPty('t2', { PATH: '/bin' })
    expect(env).toStrictEqual({ PATH: '/bin' }) // disposed → plain env
    // The dir survives dispose: repo hook files embed its bridge paths.
    expect(existsSync(dir)).toBe(true)
  })
})

describe(ensureGitExcluded, () => {
  it('resolves a worktree .git file through gitdir + commondir', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'cooperate-hooks-wt-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    // Main repo layout with a linked worktree, no real git needed.
    const mainGit = path.join(root, 'main', '.git')
    mkdirSync(path.join(mainGit, 'worktrees', 'wt'), { recursive: true })
    const wt = path.join(root, 'wt')
    mkdirSync(wt, { recursive: true })
    writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(mainGit, 'worktrees', 'wt')}\n`)
    writeFileSync(path.join(mainGit, 'worktrees', 'wt', 'commondir'), '../..\n')

    await ensureGitExcluded(wt, ['.claude/settings.local.json'])
    const exclude = readFileSync(path.join(mainGit, 'info', 'exclude'), 'utf-8')
    expect(exclude).toContain('/.claude/settings.local.json')
  })

  it('a non-repo cwd is a silent no-op', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cooperate-hooks-norepo-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    await expect(ensureGitExcluded(dir, ['.claude/settings.local.json'])).resolves.toBeUndefined()
    expect(existsSync(path.join(dir, '.git'))).toBe(false)
  })
})

// The offline half of the interrupt-recovery contract: the live half (that the
// real transcript actually carries these markers on abort) is pinned in
// agentHookContracts.itest.ts. Here we drive the FSM plumbing with a fake
// transcript, no CLI: turn-start arms a tail-watch, and a marker appended to
// the transcript synthesizes the turn-end the CLI never pushed.
describe('agentHooks interrupt recovery', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const CLAUDE_INTERRUPT =
    '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}\n'
  const CODEX_INTERRUPT = '{"type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}\n'
  const synthEnds = (events: AgentHookEvent[]): AgentHookEvent[] =>
    events.filter((e) => e.kind === 'turn-end' && (e.raw as { __cateInterruptRecovery?: unknown }).__cateInterruptRecovery)

  function transcriptFile(seed: string): string {
    const dir = tmpDir('transcript')
    const file = path.join(dir, 'transcript.jsonl')
    writeFileSync(file, seed)
    return file
  }

  it('claude: a transcript interrupt marker synthesizes turn-end', async () => {
    const cap = makeCap({ interruptPollMs: 20 })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    const transcript = transcriptFile('{"type":"summary"}\n') // a non-empty baseline
    const sid = '11111111-2222-4333-8444-555555555555'

    // Turn-start arms the watch, baselined at the current transcript size.
    await post(url, tokenFor('t-int'), {
      agentId: 'claude-code',
      terminalId: 't-int',
      payload: { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: '/w', transcript_path: transcript },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-start'))

    // Ordinary streamed output must NOT trip it — only the marker does.
    appendFileSync(transcript, '{"type":"assistant","message":{"content":[{"type":"text","text":"1\\n2\\n3"}]}}\n')
    await sleep(120)
    expect(synthEnds(events)).toHaveLength(0)

    // The interrupt marker lands → the turn-end the CLI never pushed.
    appendFileSync(transcript, CLAUDE_INTERRUPT)
    await waitFor(() => synthEnds(events).length > 0)
    const end = synthEnds(events)[0]
    expect(end.agentId).toBe('claude-code')
    expect(end.sessionId).toBe(sid) // carried from turn-start for the stamp
    expect(end.cwd).toBe('/w')
    expect(end.transcriptPath).toBe(transcript)
  })

  it('a real hook turn-end disarms the watch — no synthetic double', async () => {
    const cap = makeCap({ interruptPollMs: 20 })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    const transcript = transcriptFile('')
    const sid = '22222222-3333-4444-8555-666666666666'

    await post(url, tokenFor('t-norm'), {
      agentId: 'claude-code',
      terminalId: 't-norm',
      payload: { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: '/w', transcript_path: transcript },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-start'))
    // The turn ends through its real Stop hook — the watch disarms.
    await post(url, tokenFor('t-norm'), {
      agentId: 'claude-code',
      terminalId: 't-norm',
      payload: { hook_event_name: 'Stop', session_id: sid, cwd: '/w', transcript_path: transcript },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-end'))

    // A marker written AFTER the turn already ended must not resurrect it.
    appendFileSync(transcript, CLAUDE_INTERRUPT)
    await sleep(120)
    expect(synthEnds(events)).toHaveLength(0)
  })

  it('a scan already reading the transcript cannot resurrect a disarmed watch', async () => {
    let scanStarted!: () => void
    let finishRead!: (tail: string) => void
    const started = new Promise<void>((resolve) => { scanStarted = resolve })
    const tail = new Promise<string>((resolve) => { finishRead = resolve })
    const cap = makeCap({
      interruptPollMs: 5,
      readInterruptTail: async () => {
        scanStarted()
        return tail
      },
    })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    const sid = '33333333-4444-4555-8666-777777777777'

    await post(url, tokenFor('t-stale'), {
      agentId: 'claude-code',
      terminalId: 't-stale',
      payload: { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: '/w', transcript_path: '/stalled-read' },
    })
    await started

    // The interval scan now holds a snapshot of the armed watch but is paused
    // in transcript I/O. A real Stop must invalidate that snapshot.
    await post(url, tokenFor('t-stale'), {
      agentId: 'claude-code',
      terminalId: 't-stale',
      payload: { hook_event_name: 'Stop', session_id: sid, cwd: '/w', transcript_path: '/stalled-read' },
    })
    finishRead(CLAUDE_INTERRUPT)
    await sleep(20) // Allow the already-started scan to resume and attempt its stale emit.

    expect(synthEnds(events)).toHaveLength(0)
  })

  it('the baseline ignores an interrupt marker from an earlier turn', async () => {
    const cap = makeCap({ interruptPollMs: 20 })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    // The transcript already carries a PRIOR turn's interrupt marker.
    const transcript = transcriptFile(CLAUDE_INTERRUPT)

    await post(url, tokenFor('t-base'), {
      agentId: 'claude-code',
      terminalId: 't-base',
      payload: { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/w', transcript_path: transcript },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-start'))
    // Only fresh, non-marker output for this turn → no synthetic turn-end.
    appendFileSync(transcript, '{"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}\n')
    await sleep(120)
    expect(synthEnds(events)).toHaveLength(0)
  })

  it('codex: a rollout turn_aborted record synthesizes turn-end', async () => {
    const cap = makeCap({ interruptPollMs: 20 })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    const rollout = transcriptFile('{"type":"session_meta"}\n')

    await post(url, tokenFor('t-codex'), {
      agentId: 'codex',
      terminalId: 't-codex',
      payload: { hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: '/w', transcript_path: rollout },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-start'))
    appendFileSync(rollout, CODEX_INTERRUPT)
    await waitFor(() => synthEnds(events).length > 0)
    expect(synthEnds(events)[0].agentId).toBe('codex')
  })

  it('a self-healing agent (cursor) arms no watch', async () => {
    const cap = makeCap({ interruptPollMs: 20 })
    const events = collect(cap)
    const { url, tokenFor } = await cap.endpoint()
    const transcript = transcriptFile('')

    await post(url, tokenFor('t-cur'), {
      agentId: 'cursor',
      terminalId: 't-cur',
      payload: { hook_event_name: 'beforeSubmitPrompt', conversation_id: 'x', workspace_roots: ['/w'] },
    })
    await waitFor(() => events.some((e) => e.kind === 'turn-start'))
    // cursor self-heals via a real stop hook, so its transcript is never
    // watched — even a marker in it does nothing.
    appendFileSync(transcript, CLAUDE_INTERRUPT)
    await sleep(120)
    expect(synthEnds(events)).toHaveLength(0)
  })
})

describe('T-U-20.1.07 agent-hooks folder from the brand registry', () => {
  it('T-U-20.1.07 the stable hooks dir is ~/<home folder>/agent-hooks', async () => {
    expect(defaultAgentHooksDir()).toBe(path.join(os.homedir(), BRAND.pinned.homeDirName, 'agent-hooks'))
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    try {
      const { defaultAgentHooksDir: swapped } = await import('./agentHooks')
      expect(swapped()).toBe(path.join(os.homedir(), SWAPPED_PINNED.homeDirName, 'agent-hooks'))
      expect(swapped()).not.toContain('.cooperate')
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
  })
})

// Covers: T-U-20.1.15
describe('hook env names from the brand registry', () => {
  const inDir = (dir: string, suffix: string): string => path.join(dir, readdirSync(dir).find((name) => name.endsWith(suffix))!)
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  it.skipIf(!posix)('under a swapped prefix the pty env, the bridge and the pi/opencode hook sources use the configured names', async () => {
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    try {
      const { createAgentHooksCapability: create } = await import('./agentHooks')
      const { CATE_HOOK_MARKER: marker } = await import('../../shared/agentHooks')
      const cap = create({ hooksDir: tmpDir('swap-stable') })
      cleanups.push(() => cap.dispose())
      const events: AgentHookEvent[] = []
      cleanups.push(cap.subscribe((e) => events.push(e)))

      // The pty env carries the configured names, none with the old prefix.
      const env = await cap.envForPty('rpty-swap', { PATH: '/usr/bin:/bin' })
      expect(env.ZZ_TERMINAL_ID).toBe('rpty-swap')
      expect(env.ZZ_HOOK_ENDPOINT).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(env.ZZ_HOOK_TOKEN).toMatch(/^[0-9a-f]{64}$/)
      expect(Object.keys(env).filter((k) => k.startsWith('CATE_'))).toStrictEqual([])

      // The generated bridge reads those names: a post with only them arrives.
      const { dir } = await cap.endpoint()
      const bridge = inDir(dir, '-bridge-codex')
      const bridgeSource = readFileSync(inDir(dir, '-bridge.js'), 'utf-8')
      expect(bridgeSource).toContain('process.env.ZZ_HOOK_ENDPOINT')
      expect(bridgeSource).toContain('process.env.ZZ_TERMINAL_ID')
      expect(bridgeSource).not.toContain('CATE_')
      await new Promise<void>((resolve, reject) => {
        const child = execFile(bridge, [], { env, timeout: 15_000 }, (err) => (err ? reject(err) : resolve()))
        child.stdin!.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: '11111111-2222-4333-8444-555555555555', cwd: '/w' }))
      })
      await waitFor(() => events.length === 1)
      expect(events[0]).toMatchObject({ terminalId: 'rpty-swap', agentId: 'codex' })

      // The pi extension and the opencode plugin read the same names.
      const cwd = tmpDir('swap-ws')
      await cap.prepareWorkspace(cwd, { pi: 'on', opencode: 'on' })
      for (const rel of [path.join('.pi', 'extensions', `${marker}.ts`), path.join('.opencode', 'plugin', `${marker}.js`)]) {
        const source = readFileSync(path.join(cwd, rel), 'utf-8')
        expect(source, rel).toContain('process.env.ZZ_HOOK_ENDPOINT')
        expect(source, rel).toContain('process.env.ZZ_HOOK_TOKEN')
        expect(source, rel).toContain('process.env.ZZ_TERMINAL_ID')
        expect(source, rel).not.toContain('CATE_')
      }
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
  }, SUBPROCESS_TEST_TIMEOUT_MS)

  it.skipIf(!posix)('a bridge run with only old-prefix variables posts nothing', async () => {
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    try {
      const { createAgentHooksCapability: create } = await import('./agentHooks')
      const posts: unknown[] = []
      const cap = create({ hooksDir: tmpDir('swap-old'), onPost: (p) => { posts.push(p) } })
      cleanups.push(() => cap.dispose())
      const env = await cap.envForPty('rpty-old', { PATH: '/usr/bin:/bin' })
      const oldOnly = {
        PATH: env.PATH!,
        COOPERATE_HOOK_ENDPOINT: env.ZZ_HOOK_ENDPOINT!,
        COOPERATE_HOOK_TOKEN: env.ZZ_HOOK_TOKEN!,
        COOPERATE_TERMINAL_ID: 'rpty-old',
      }
      const { dir } = await cap.endpoint()
      await new Promise<void>((resolve, reject) => {
        const child = execFile(inDir(dir, '-bridge-codex'), [], { env: oldOnly, timeout: 15_000 }, (err) => (err ? reject(err) : resolve()))
        child.stdin!.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's', cwd: '/w' }))
      })
      await sleep(200)
      expect(posts).toStrictEqual([])
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
    }
  }, SUBPROCESS_TEST_TIMEOUT_MS)
})

// CoOperate Rename Test Plan §4.1.11 (REQ-011 AC3).
describe('T-U-20.1.24 bridge files named by the configured marker', () => {
  it('T-U-20.1.24 the bridge and every wrapper are <marker>-bridge.js / <marker>-bridge-<agent> in ~/<home folder>/agent-hooks', async () => {
    const home = tmpDir('swap-home')
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
    vi.resetModules()
    vi.doMock(import('../../shared/brand'), () => swappedBrandModule())
    try {
      const { createAgentHooksCapability: create } = await import('./agentHooks')
      const { AGENTS } = await import('../../shared/agents')
      const cap = create({})
      cleanups.push(() => cap.dispose())
      const { dir } = await cap.endpoint()
      expect(dir).toBe(path.join(home, SWAPPED_PINNED.homeDirName, 'agent-hooks'))
      const marker = SWAPPED_PINNED.hookMarker
      const suffix = posix ? '' : '.cmd'
      expect(readdirSync(dir).sort()).toStrictEqual([`${marker}-bridge.js`, ...AGENTS.map((agent) => `${marker}-bridge-${agent.id}${suffix}`)].sort())
      // Each wrapper runs the marker's bridge, and the injected command names the wrapper.
      for (const agent of AGENTS) {
        expect(readFileSync(path.join(dir, `${marker}-bridge-${agent.id}${suffix}`), 'utf8'), agent.id).toContain(`${marker}-bridge.js`)
      }
      expect(readdirSync(home)).toStrictEqual([SWAPPED_PINNED.homeDirName])
      expect(readdirSync(dir).filter((name) => name.startsWith('cooperate-hook'))).toStrictEqual([])
    } finally {
      vi.doUnmock('../../shared/brand')
      vi.resetModules()
      homedir.mockRestore()
    }
  })
})
