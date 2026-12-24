import { BRAND } from '../shared/brand'
import { ENV_NAMES } from '../shared/processEnvNames'
import { cliText } from '../shared/i18n/cliText'
import { swappedBrandModule } from '../test/brandSwap'
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  ApiError,
  CLI_VERSION,
  EnvError,
  UsageError,
  buildRequest,
  formatHuman,
  formatJson,
  parseCli,
  parseFileTarget,
  resolvePanel,
  resolveAgentRun,
  run,
  send,
  shortId,
  unwrap,
  type Flags,
  type RunDeps,
  type SendDeps,
} from './workspaceCli'

const flags: Flags = { json: false, help: false, version: false, foreground: false, markdown: false }

it('show maps identified items and file lines to the shared action', () => {
  expect(buildRequest(['show', 'board', 'brd_123456', 'crd_123456'], flags)).toEqual({ method: 'cate.show', args: { kind: 'board', id: 'brd_123456', itemId: 'crd_123456' } })
  expect(buildRequest(['show', 'file', 'notes.md', '7'], flags)).toEqual({ method: 'cate.show', args: { kind: 'file', id: 'notes.md', line: 7 } })
  expect(() => buildRequest(['show', 'file', 'notes.md', '0'], flags)).toThrow(UsageError)
  // Video Support T-U-056: a time-shaped value is a time; a whole number stays a line.
  expect(buildRequest(['show', 'file', 'rec/call.mp4', '0:05:03'], flags)).toEqual({ method: 'cate.show', args: { kind: 'file', id: 'rec/call.mp4', at: '0:05:03' } })
  expect(buildRequest(['show', 'file', 'rec/call.mp4', '12.5'], flags)).toEqual({ method: 'cate.show', args: { kind: 'file', id: 'rec/call.mp4', at: '12.5' } })
  expect(buildRequest(['show', 'file', 'rec/call.mp4', '4'], flags)).toEqual({ method: 'cate.show', args: { kind: 'file', id: 'rec/call.mp4', line: 4 } })
  expect(() => buildRequest(['show', 'panel', 'panel-1', 'other'], flags)).toThrow(UsageError)
})

describe('Phase 4.1 CLI ask contract', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  it('T-U-4.1.22 maps every ask flag and rejects invalid asks before fetch', async () => {
    expect(request(['ask', 'Which source?', '--choice', 'Archive', '--choice', 'Library', '--multi', '--reason', 'authorize', '--panel', 'Archive', '--irreversible', '--timeout', '45', '--on-timeout', 'abandon']))
      .toEqual({ method: 'cate.ask.create', args: { questions: [{ text: 'Which source?', choices: ['Archive', 'Library'], multi: true }], reason: 'authorize', panelId: 'Archive', irreversible: true, timeoutSeconds: 45, onTimeout: 'abandon' } })
    for (const [reason, mapped] of [['goal', 'disambiguate-goal'], ['input', 'disambiguate-input'], ['authorize', 'authorize'], ['acquire', 'acquire']]) {
      expect(request(['ask', 'Question', '--reason', reason, ...(reason === 'acquire' ? ['--panel', 'browser'] : [])]).args.reason).toBe(mapped)
    }
    expect(request(['ask', 'Question']).args.reason).toBe('disambiguate-input')
    for (const argv of [
      ['ask', 'x', '--timeout', '1'], ['ask', 'x', '--reason', 'acquire'], ['ask', 'x', '--reason', 'unknown'],
      ['ask', 'x', ...Array.from({ length: 21 }, (_, index) => ['--choice', String(index)]).flat()],
    ]) {
      expect(() => request(argv)).toThrow(UsageError)
      const fetch = vi.fn()
      expect(await run(argv, { fetch, env: {}, stdout: vi.fn(), stderr: vi.fn() })).toBe(2)
      expect(fetch).not.toHaveBeenCalled()
    }
  })
  it('T-U-5.3.05 REQ-042 cooperate ask prints mergedWith from the host result', async () => {
    const out: string[] = []
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ result: { id: 'first' } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: { pending: false, resolution: 'accept', mergedWith: ['peer'] } })))
    expect(await run(['ask', 'Login', '--reason', 'acquire', '--panel', 'browser'], { fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    expect(out.map(line => JSON.parse(line))).toEqual([{ resolution: 'accept', mergedWith: ['peer'] }])
  })
  it('T-U-4.1.23 creates then long-polls until resolved, emits exactly one JSON result and exits zero for all dispositions', async () => {
    for (const resolution of ['accept', 'decline', 'cancel', 'timeout']) {
      const out: string[] = []
      const err: string[] = []
      const sent: Array<{ method: string; args: Record<string, unknown> }> = []
      const timeouts: number[] = []
      const nativeTimeout = AbortSignal.timeout.bind(AbortSignal)
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => { timeouts.push(ms); return nativeTimeout(ms) })
      const fetch = vi.fn(async (_url: unknown, options?: RequestInit) => {
        const body = JSON.parse(String(options?.body))
        sent.push({ method: body.method, args: body.args })
        const result = sent.length === 1 ? { id: 'interrupt-one' } : sent.length < 5 ? { pending: true } : {
          pending: false, resolution, answer: { text: 'User text', choices: [['Archive']] }, disposition: 'proceed',
        }
        return new Response(JSON.stringify({ result }), { status: 200 })
      })
      try {
        expect(await run(['ask', 'Question'], { fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout: line => out.push(line), stderr: line => err.push(line) })).toBe(0)
        expect(sent).toEqual([
          { method: 'cate.ask.create', args: { questions: [{ text: 'Question' }], reason: 'disambiguate-input' } },
          ...Array.from({ length: 4 }, () => ({ method: 'cate.ask.wait', args: { id: 'interrupt-one', timeoutSeconds: 60 } })),
        ])
        expect(timeouts).toEqual([30_000, 65_000, 65_000, 65_000, 65_000])
        expect(out).toHaveLength(1)
        expect(JSON.parse(out[0])).toEqual({ resolution, text: 'User text', choices: [['Archive']], disposition: 'proceed' })
        expect(err).toEqual([])
      } finally { timeoutSpy.mockRestore() }
    }
  })

  it('AUX-4.1.30 validates the timeout pair and documents every ask flag without transport', async () => {
    for (const argv of [
      ['ask', 'x', '--timeout', '0', '--on-timeout', 'proceed'],
      ['ask', 'x', '--timeout', 'later', '--on-timeout', 'proceed'],
      ['ask', 'x', '--timeout', '1', '--on-timeout', 'wait'],
      ['ask', 'x', '--on-timeout', 'proceed'],
    ]) {
      expect(() => request(argv)).toThrow(UsageError)
      const invalidFetch = vi.fn()
      expect(await run(argv, { fetch: invalidFetch, env: {}, stdout: vi.fn(), stderr: vi.fn() })).toBe(2)
      expect(invalidFetch).not.toHaveBeenCalled()
    }

    const fetch = vi.fn()
    const output: string[] = []
    expect(await run(['ask', '--help'], {
      fetch,
      env: {},
      stdout: line => output.push(line),
      stderr: vi.fn(),
    })).toBe(0)
    expect(output.join('\n')).toContain('cooperate ask <question>')
    for (const flag of ['--choice', '--multi', '--reason', '--panel', '--irreversible', '--timeout', '--on-timeout']) {
      expect(output.join('\n')).toContain(flag)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('AUX-4.1.31 maps no-actor and disabled ask failures to their specified exits', async () => {
    for (const [result, exit, stderr] of [
      [{ ok: false, code: 'no-actor', message: 'cooperate ask needs an agent identity. Run inside a Cate terminal with agent hooks, or see `cooperate agent whoami`.' }, 3, 'cooperate ask needs an agent identity. Run inside a Cate terminal with agent hooks, or see `cooperate agent whoami`.'],
      [{ error: 'agent-control-disabled: enable Agents → Control in Cate Global Settings → Terminal agents' }, 4, 'agent-control-disabled'],
    ] as const) {
      const errors: string[] = []
      const fetch = vi.fn(async () => new Response(JSON.stringify({ result }), { status: 200 }))
      expect(await run(['ask', 'Question'], {
        fetch,
        env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' },
        stdout: vi.fn(),
        stderr: line => errors.push(line),
      })).toBe(exit)
      expect(errors).toEqual([exit === 3 ? stderr : `cooperate: ${stderr}: enable Agents → Control in Cate Global Settings → Terminal agents`])
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  })

  it('AUX-4.1.54 unattributed notify uses the same identity error and exit 3 as ask', async () => {
    const message = 'cooperate ask needs an agent identity. Run inside a Cate terminal with agent hooks, or see `cooperate agent whoami`.'
    const fetch = vi.fn(async () => new Response(JSON.stringify({ result: { ok: false, code: 'no-actor', message } }), { status: 200 }))
    const stdout = vi.fn()
    const stderr = vi.fn()
    expect(await run(['notify', 'Finished'], {
      fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout, stderr,
    })).toBe(3)
    expect(stderr).toHaveBeenCalledExactlyOnceWith(message)
    expect(stdout).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('AUX-4.1.51 parses cooperate notify, sends it once, and documents the command', async () => {
    expect(request(['notify', 'Finished indexing'])).toEqual({
      method: 'cate.notify',
      args: { message: 'Finished indexing' },
    })
    expect(() => request(['notify'])).toThrow(UsageError)
    expect(() => request(['notify', 'one', 'two'])).toThrow(UsageError)

    const sent: Array<{ method: string; args: Record<string, unknown> }> = []
    const output: string[] = []
    const fetch = vi.fn(async (_url: unknown, options?: RequestInit) => {
      const body = JSON.parse(String(options?.body))
      sent.push({ method: body.method, args: body.args })
      return new Response(JSON.stringify({ result: { ok: true, id: 'notify-one' } }), { status: 200 })
    })
    expect(await run(['notify', 'Finished indexing'], {
      fetch,
      env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' },
      stdout: line => output.push(line),
      stderr: vi.fn(),
    })).toBe(0)
    expect(sent).toEqual([{ method: 'cate.notify', args: { message: 'Finished indexing' } }])
    expect(output).toEqual([JSON.stringify({ ok: true, id: 'notify-one' })])

    output.length = 0
    expect(await run(['notify', '--help'], {
      fetch: vi.fn(), env: {}, stdout: line => output.push(line), stderr: vi.fn(),
    })).toBe(0)
    expect(output.join('\n')).toContain('cooperate notify <message>')
  })
})

it('T-U-3.1.31 exposes no actor colour mutation CLI request', () => {
  expect(() => buildRequest(['agent', 'color', '#d05c5c'], flags)).toThrow(/unknown agent command/)
  expect(() => buildRequest(['agent', 'set-color', '#d05c5c'], flags)).toThrow(/unknown agent command/)
  const actorMethods = (file: string): string[] => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'extensions', file), 'utf8')
    return [...new Set([...source.matchAll(/(?:case |method === )['"](cate\.actor\.[^'"]+)['"]/g)]
      .map((match) => match[1]))].sort()
  }
  expect(actorMethods('extensionHostHandlers.ts')).toEqual([
    'cate.actor.capabilities',
    'cate.actor.history',
    'cate.actor.list',
    'cate.actor.name',
    'cate.actor.rename',
    'cate.actor.status',
    'cate.actor.whoami',
  ])
  expect(actorMethods('extensionHostReverse.ts')).toEqual(['cate.actor.terminate'])
})

describe('browser read verb', () => {
  it('T-U-054 builds the expected request; --selector and --panel carried', () => {
    expect(buildRequest(['browser', 'read'], flags)).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['read'] },
    })
    expect(buildRequest(['browser', 'read', '--selector', '#main'], flags)).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['read', '--selector', '#main'] },
    })
    expect(buildRequest(['browser', 'read', '--selector=#main'], flags)).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['read', '--selector=#main'] },
    })
    expect(buildRequest(['browser', 'read'], { ...flags, panel: 'panel-7' })).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['read'], panelId: 'panel-7' },
      resolvePanel: 'browser',
    })
  })

  it('T-U-054 refuses a URL argument, which would be a network fetch', () => {
    // agent-browser's own `read [url]` fetches. Ours reads the loaded page only.
    expect(() => buildRequest(['browser', 'read', 'https://example.com'], flags))
      .toThrow(/read-url-not-supported/)
    expect(() => buildRequest(['browser', 'read', '--raw'], flags))
      .toThrow(/unsupported-read-option/)
    expect(() => buildRequest(['browser', 'read', '--selector'], flags))
      .toThrow(/read-selector-required/)
  })
})

describe('search verb', () => {
  const parse = (argv: string[]) => {
    const parsed = parseCli(argv)
    return buildRequest(parsed.positionals, parsed.flags)
  }

  it('T-U-055 builds the expected request; --provider and --limit carried', () => {
    expect(parse(['search', 'how rope is made'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'how rope is made' },
    })
    // An unquoted multi-word query works, matching `cooperate coding-agent create`.
    expect(parse(['search', 'how', 'rope', 'is', 'made'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'how rope is made' },
    })
    expect(parse(['search', 'rope', '--provider', 'p2'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope', provider: 'p2' },
    })
    expect(parse(['search', 'rope', '--limit', '3'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope', limit: 3 },
    })
    expect(parse(['search', '--limit', '5', '--provider', 'p2', 'rope', 'knots'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope knots', provider: 'p2', limit: 5 },
    })
  })

  it('T-U-055 --provider and --limit are scoped to search, not swallowed elsewhere', () => {
    // `cooperate browser` argv stays byte-for-byte native agent-browser syntax, so
    // these flags must remain positionals there rather than being consumed.
    expect(parseCli(['browser', 'get', 'text', '--limit', '3']).positionals)
      .toEqual(['browser', 'get', 'text', '--limit', '3'])
    expect(parseCli(['browser', 'get', 'text', '--limit', '3']).flags.limit).toBeUndefined()
  })

  it('T-U-056 search with no query is a usage error', () => {
    expect(() => parse(['search'])).toThrow(UsageError)
    expect(() => parse(['search'])).toThrow(/missing <query>/)
    expect(() => parse(['search', '   '])).toThrow(/missing <query>/)
    // Flags alone are not a query either.
    expect(() => parse(['search', '--limit', '3'])).toThrow(/missing <query>/)
  })

  it('T-U-056 an invalid --limit is a usage error, not a silent default', () => {
    expect(() => parse(['search', 'rope', '--limit', 'lots'])).toThrow(/invalid <limit>/)
    expect(() => parse(['search', 'rope', '--limit', '0'])).toThrow(/invalid <limit>/)
    expect(() => parse(['search', 'rope', '--limit'])).toThrow(/missing <limit>/)
    expect(() => parse(['search', 'rope', '--provider'])).toThrow(/missing <provider>/)
  })

  // T-U-059 covers `--panel` rejection for BOTH `search` and `panel create`. Its
  // search half landed with Phase E and keeps this case in the search block;
  // Phase F adds the `panel create` half now that `panel create browser` exists
  // (REQ-025) and is the one create type a `--panel` could plausibly be aimed
  // at. One ID, one case, both halves.
  //
  // Traced to REQ-008 and REQ-025, matching the Test Plan §3.6 and §7 rows. The
  // title previously named REQ-009 (OBS-F-002): that is the *motivation* —
  // search never touches a panel — but REQ-009's criteria are about the panel
  // set being identical across a search, which is T-I-011's assertion, not this
  // one. What this case actually asserts is the argument surface of the search
  // group (REQ-008's last criterion) and of `panel create` (REQ-025).
  it('T-U-055 / T-U-059 neither search nor panel create takes --panel (REQ-008, REQ-025)', () => {
    expect(() => parse(['search', 'rope', '--panel', 'p1'])).toThrow(/--panel is not valid for search/)
    expect(() => parse(['panel', 'create', 'browser', '--panel', 'p1']))
      .toThrow(/--panel is not valid for panel create/)
    expect(() => parse(['panel', 'create', 'browser', 'https://example.com', '--panel', 'p1']))
      .toThrow(/--panel is not valid for panel create/)
    expect(() => parse(['panel', 'create', 'terminal', '--panel', 'p1']))
      .toThrow(/--panel is not valid for panel create/)
  })

  it('T-U-068 --markdown is carried, absent by default, and scoped to search (REQ-033)', () => {
    // Absent unless asked for, so the default request is byte-identical to what
    // shipped before REQ-033 — asserted with toEqual, which is exact over args.
    expect(parse(['search', 'rope'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope' },
    })
    expect(parse(['search', 'rope', '--markdown'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope', markdown: true },
    })
    // Composes with the other search flags rather than replacing them.
    expect(parse(['search', 'rope', '--markdown', '--limit', '3'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope', limit: 3, markdown: true },
    })
    // Scoped like --provider/--limit: `cooperate browser` argv stays byte-for-byte
    // native agent-browser syntax, so --markdown must NOT be consumed there.
    expect(buildRequest(
      parseCli(['browser', 'find', 'role', 'button', '--markdown']).positionals,
      parseCli(['browser', 'find', 'role', 'button', '--markdown']).flags,
    ).args).toEqual({ command: ['find', 'role', 'button', '--markdown'] })
    // And it is not a query word: `cooperate search --markdown foo` searches foo.
    expect(parse(['search', '--markdown', 'rope'])).toEqual({
      method: 'cate.search.query',
      args: { query: 'rope', markdown: true },
    })
  })

  it('T-U-055 formats results with the session query count, and zero results as zero', () => {
    const response = {
      provider: 'p1',
      queryCount: 4,
      results: [
        { title: 'How rope is made', url: 'https://x.test/rope', snippet: 'Twisting.', content: 'abcde' },
        { title: 'Knots', url: 'https://x.test/knots', snippet: '' },
      ],
    }
    const text = formatHuman('cate.search.query', response)
    expect(text.split('\n\n')[0]).toBe('provider: p1\nqueries: 4')
    expect(text).toContain('https://x.test/rope')
    expect(text).toContain('Twisting.')
    // Page content returned in the same call is reported, not dumped.
    expect(text).toContain('content: 5 chars')
    expect(text).not.toContain('abcde')

    const empty = formatHuman('cate.search.query', { provider: 'p1', queryCount: 9, results: [] })
    expect(empty).toContain('queries: 9')
    expect(empty).toContain('(no results)')
  })
})

describe('panel create verb', () => {
  it('T-U-057 panel create browser is accepted, and the optional url is carried (REQ-025)', () => {
    // With no url the renderer opens the configured new-tab page
    // (`createBrowser`'s `url ?? BROWSER_NEW_TAB_URL`), so the CLI must send no
    // url key at all rather than an empty one.
    expect(buildRequest(['panel', 'create', 'browser'], flags)).toEqual({
      method: 'cate.canvas.createPanel',
      args: { type: 'browser' },
    })
    expect(buildRequest(['panel', 'create', 'browser', 'https://example.com'], flags)).toEqual({
      method: 'cate.canvas.createPanel',
      args: { type: 'browser', url: 'https://example.com' },
    })
    // toEqual is exact over args, so both assertions above also prove the
    // request carries NO jar. The responder hard-codes the research jar for
    // every cate.* creation (REQ-027); a jar arriving from argv would be the
    // REQ-028 hole this verb is most likely to open.
    // The existing types are untouched, and only `browser` gained an argument.
    expect(buildRequest(['panel', 'create', 'terminal'], flags)).toEqual({
      method: 'cate.canvas.createPanel',
      args: { type: 'terminal' },
    })
    expect(buildRequest(['panel', 'create', 'canvas'], flags)).toEqual({
      method: 'cate.canvas.createPanel',
      args: { type: 'canvas' },
    })
    expect(() => buildRequest(['panel', 'create', 'terminal', 'https://example.com'], flags))
      .toThrow(/unexpected argument: https:\/\/example\.com/)
    expect(() => buildRequest(['panel', 'create', 'browser', 'https://a.test', 'https://b.test'], flags))
      .toThrow(/unexpected argument: https:\/\/b\.test/)
  })

  it('panel create --name names the panel it opens, for every type', () => {
    for (const command of [['panel', 'create', 'terminal', '--name', 'build'], ['panel', 'create', 'canvas', '--name', 'build'], ['panel', 'create', 'browser', 'https://a.test', '--name', 'build']]) {
      const parsed = parseCli(command)
      expect(buildRequest(parsed.positionals, parsed.flags).args, command.join(' ')).toMatchObject({ type: command[2], name: 'build' })
    }
    expect(() => parseCli(['panel', 'create', 'terminal', '--name'])).toThrow(/name/)
  })

  it('T-U-058 panel create still rejects unknown types (REQ-025)', () => {
    // Every other PanelType, plus a nonsense word: `browser` was added by name,
    // not by opening the branch to whatever PANEL_REGISTRY happens to hold.
    for (const type of ['editor', 'document', 'agent', 'extension', 'Browser', 'nonsense']) {
      expect(() => buildRequest(['panel', 'create', type], flags), type)
        .toThrow(/panel create supports terminal, canvas or browser/)
    }
    expect(() => buildRequest(['panel', 'create'], flags))
      .toThrow(/missing <terminal\|canvas\|browser>/)
  })
})

describe('thin browser CLI', () => {
  it.each([
    [['browser', 'open', 'https://a.test'], 'cate.browser.open', { url: 'https://a.test', newPanel: true }],
    [['browser', 'new-panel', 'https://a.test'], 'cate.browser.open', { url: 'https://a.test', newPanel: true }],
    [['panel', 'create', 'browser'], 'cate.canvas.createPanel', { type: 'browser' }],
  ])('passes the initial window size through %j', (command, method, args) => {
    const parsed = parseCli([...command, '--size', '1280x800'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({ method, args: { ...args, size: { width: 1280, height: 800 } } })
  })

  it.each([
    ['browser', 'open', 'https://a.test', '--size', '359x800'],
    ['browser', 'new-panel', 'https://a.test', '--size', '800x3.5'],
    ['browser', 'open', 'https://a.test', '--panel', 'other', '--size', '1280x800'],
    ['browser', 'navigate', 'https://a.test', '--size', '1280x800'],
    ['browser', 'new-tab', 'https://a.test', '--size', '1280x800'],
    ['panel', 'create', 'terminal', '--size', '1280x800'],
  ])('refuses unsupported browser-size requests %j', (...command) => {
    expect(() => {
      const parsed = parseCli(command)
      buildRequest(parsed.positionals, parsed.flags)
    }).toThrow(UsageError)
  })

  it('T-U-2.5.01 bare browser open creates a new panel while addressed open keeps Phase 1 tab behavior', () => {
    expect(buildRequest(['browser', 'open', 'https://a.test'], flags)).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://a.test', newPanel: true },
    })
    expect(buildRequest(
      parseCli(['browser', 'open', 'https://a.test', '--panel', 'browser-1']).positionals,
      parseCli(['browser', 'open', 'https://a.test', '--panel', 'browser-1']).flags,
    )).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://a.test', newTab: true, panelId: 'browser-1' },
      resolvePanel: 'browser',
    })
    expect(buildRequest(['browser', 'navigate', 'https://b.test'], flags)).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://b.test' },
    })
    expect(buildRequest(['browser', 'new-panel', 'https://c.test'], flags)).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://c.test', newPanel: true },
    })
  })

  it('T-U-2.5.02 browser open --no-claim creates an unclaimed panel request', () => {
    const parsed = parseCli(['browser', 'open', 'https://a.test', '--no-claim'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://a.test', newPanel: true, noClaim: true },
    })
  })

  it('T-U-2.5.03 browser open --name carries the persistent creation name', () => {
    const parsed = parseCli(['browser', 'open', 'https://a.test', '--name', 'research'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.browser.open',
      args: { url: 'https://a.test', newPanel: true, name: 'research' },
    })
  })

  it('T-U-2.5.05 browser open does not accept --jar', () => {
    const parsed = parseCli(['browser', 'open', 'https://a.test', '--jar', 'authenticated'])
    expect(() => buildRequest(parsed.positionals, parsed.flags)).toThrow(UsageError)
  })

  it('AUX-2.5.02 maps browser close to the shared panel lifecycle with optional targeting', () => {
    expect(buildRequest(['browser', 'close'], flags)).toEqual({
      method: 'cate.panel.close', args: { panelType: 'browser' },
    })
    const parsed = parseCli(['browser', 'close', '--panel', 'browser-1'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.panel.close', args: { panelType: 'browser', panelId: 'browser-1' },
      resolvePanel: 'browser',
    })
  })

  it('passes native read commands through without translating their grammar', () => {
    expect(buildRequest(
      ['browser', 'snapshot', '-i', '--compact', '--depth', '4'],
      flags,
    )).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['snapshot', '-i', '--compact', '--depth', '4'] },
    })
    expect(buildRequest(['browser', 'get', 'text', '@s2e7'], flags)).toEqual({
      method: 'cate.browser.readCommand',
      args: { command: ['get', 'text', '@s2e7'] },
    })
  })

  it('passes native acting commands through without Cate locator parsing', () => {
    expect(buildRequest(
      ['browser', 'find', 'role', 'button', 'click', '--name', 'Save'],
      flags,
    )).toEqual({
      method: 'cate.browser.command',
      args: { command: ['find', 'role', 'button', 'click', '--name', 'Save'] },
    })
    expect(buildRequest(['browser', 'fill', '@s1e3', 'hello world'], flags)).toEqual({
      method: 'cate.browser.command',
      args: { command: ['fill', '@s1e3', 'hello world'] },
    })
  })

  it('T-U-017 keeps browser window-tab requests and output on the existing CLI contract', () => {
    expect(buildRequest(['browser', 'tabs'], flags).method).toBe('cate.browser.tabs')
    expect(buildRequest(['browser', 'new-tab'], flags)).toEqual({
      method: 'cate.browser.tabNew',
      args: {},
    })
    expect(buildRequest(['browser', 'select-tab', 'abcd'], flags).args).toEqual({ tabId: 'abcd' })
    expect(buildRequest(['browser', 'close-tab', 'abcd'], flags).method).toBe('cate.browser.tabClose')
    const tabs = { panelId: 'browser-panel-1', tabs: [
      { id: 'browser-panel-1', url: 'https://first.example', title: 'First', active: false },
      { id: 'new-window-tab-2', url: 'https://second.example', title: 'Second', active: true },
    ] }
    expect(formatHuman('cate.browser.tabs', tabs)).toBe(
      `  ${shortId('browser-panel-1')}\thttps://first.example\n* ${shortId('new-window-tab-2')}\thttps://second.example`,
    )
    expect(buildRequest(['browser', 'viewport', 'mobile'], flags).args).toEqual({
      preset: 'mobile',
      width: 390,
      height: 844,
    })
    expect(buildRequest(['browser', 'viewport', '1024', '700'], flags).args).toEqual({
      preset: 'custom',
      width: 1024,
      height: 700,
    })
    expect(buildRequest(['browser', 'resize', '640', '480'], flags).args).toEqual({
      width: 640,
      height: 480,
    })
  })

  it('targets browser commands with a uniquely resolved panel prefix', () => {
    expect(buildRequest(
      ['browser', 'click', '@s1e1'],
      { ...flags, panel: 'abcd1234' },
    )).toEqual({
      method: 'cate.browser.command',
      args: { command: ['click', '@s1e1'], panelId: 'abcd1234' },
      resolvePanel: 'browser',
    })
  })

  it('rejects native surfaces that can escape Cate ownership', () => {
    for (const command of [
      ['browser', 'tab', 'list'],
      ['browser', 'connect', '9222'],
      ['browser', 'batch', 'click @e1'],
      ['browser', 'upload', '#file', '/tmp/x'],
      ['browser', 'click', '#x', '--session', 'other'],
      ['browser', 'screenshot', '/tmp/owned.png'],
    ]) {
      expect(() => buildRequest(command, flags)).toThrow(UsageError)
    }
  })

  it('does not retain compatibility aliases or the custom locator grammar', () => {
    expect(() => buildRequest(['browser', 'tab', 'new'], flags)).toThrow(/unsupported-browser-command/)
    expect(buildRequest(['browser', 'click', 'role=button'], flags).args).toEqual({
      command: ['click', 'role=button'],
    })
  })
})

describe('global parsing', () => {
  it('extracts only Cate global flags and preserves native argv', () => {
    expect(parseCli([
      'browser', 'wait', '#done', '--timeout', '5000',
      '--panel', 'abc', '--json',
    ])).toEqual({
      positionals: ['browser', 'wait', '#done', '--timeout', '5000'],
      flags: { panel: 'abc', json: true, help: false, version: false, foreground: false, markdown: false },
    })
  })

  it('keeps option-looking action values intact', () => {
    expect(parseCli(['browser', 'fill', '#input', '--literal-value']).positionals)
      .toEqual(['browser', 'fill', '#input', '--literal-value'])
  })
})

describe('non-browser surface', () => {
  it.each([['type', ['hello']], ['press', ['enter']]])('surfaces Terminal Control denial for terminal %s', async (verb, args) => {
    const error = 'terminal-input-disabled: enable Terminal → Control in Cate Global Settings → Terminal agents'
    const stderr: string[] = []
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error }), { status: 200 }))
    const code = await run(['terminal', verb, ...args], {
      fetch,
      env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' },
      stdout: vi.fn(),
      stderr: line => stderr.push(line),
    })
    expect(code).not.toBe(0)
    expect(stderr.join('\n')).toContain(error)
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [unknown, RequestInit])[1].body)).method).toBe(`cate.terminal.${verb}`)
  })

  it('opens file positions and creates only supported panel types', () => {
    expect(parseFileTarget('src/a.ts:42:7')).toEqual({ path: 'src/a.ts', line: 42, column: 7 })
    expect(parseFileTarget('C:\\x\\a.ts')).toEqual({ path: 'C:\\x\\a.ts' })
    expect(buildRequest(['editor', 'open', 'docs/r.md', '--preview', '--outline'], flags)).toEqual({ method: 'cate.editor.openFile', args: { path: 'docs/r.md', preview: true, outline: true } })
    expect(buildRequest(['editor', 'open', 'src/a.ts:42'], flags)).toEqual({
      method: 'cate.editor.openFile',
      args: { path: 'src/a.ts', line: 42 },
    })
    expect(buildRequest(['panel', 'create', 'terminal'], flags)).toEqual({
      method: 'cate.canvas.createPanel',
      args: { type: 'terminal' },
    })
    // `browser` is accepted as of REQ-025; T-U-057 and T-U-058 own the
    // create-type matrix, including which types are still rejected.
  })

  it('allows terminal input to use the current target or an explicit panel', () => {
    expect(buildRequest(['terminal', 'type', 'npm', 'test'], flags)).toEqual({
      method: 'cate.terminal.type',
      args: { text: 'npm test' },
    })
    expect(buildRequest(
      ['terminal', 'type', 'npm', 'test'],
      { ...flags, panel: 'term1234' },
    )).toEqual({
      method: 'cate.terminal.type',
      args: { text: 'npm test', panelId: 'term1234' },
      resolvePanel: 'terminal',
    })
  })

  it('T-U-2.5.10 cooperate terminal spawn requests an auto-claimed terminal panel', () => {
    expect(buildRequest(['terminal', 'spawn'], flags)).toEqual({
      method: 'cate.terminal.spawn',
      args: {},
    })
  })

  it('T-U-2.5.11 cooperate terminal spawn --name sets the terminal panel name', () => {
    const parsed = parseCli(['terminal', 'spawn', '--name', 'shell'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.terminal.spawn',
      args: { name: 'shell' },
    })
  })

  it('T-U-2.5.12 cooperate terminal spawn --agent-name carries the requested actor display name', () => {
    const parsed = parseCli(['terminal', 'spawn', '--agent-name', 'Researcher'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.terminal.spawn',
      args: { agentName: 'Researcher' },
    })
  })

  it('T-U-2.5.13 cooperate terminal close reuses the same panel lifecycle', () => {
    const parsed = parseCli(['terminal', 'close', '--panel', 'term-1'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.panel.close', args: { panelType: 'terminal', panelId: 'term-1' },
      resolvePanel: 'terminal',
    })
  })

  it('T-U-2.5.20 scopes --force to every destructive override request', () => {
    const requests = [
      ['browser', 'close', '--panel', 'browser-1', '--force'],
      ['terminal', 'close', '--panel', 'term-1', '--force'],
      ['panel', 'force-release', 'browser-1', '--actor', 'Builder', '--force'],
      ['agent', 'terminate', 'Builder', '--force', '--close-panel'],
    ].map((argv) => {
      const parsed = parseCli(argv)
      return buildRequest(parsed.positionals, parsed.flags)
    })

    expect(requests).toEqual([
      { method: 'cate.panel.close', args: { panelType: 'browser', panelId: 'browser-1', force: true }, resolvePanel: 'browser' },
      { method: 'cate.panel.close', args: { panelType: 'terminal', panelId: 'term-1', force: true }, resolvePanel: 'terminal' },
      { method: 'cate.panel.forceRelease', args: { panelId: 'browser-1', actorId: 'Builder', force: true }, resolvePanel: 'panel', resolveActor: true },
      // Phase 5 REQ-053 / D-117: the existing verb uses the scoped team termination operation.
      { method: 'cate.agent.terminate', args: { actorId: 'Builder', force: true, closePanel: true } },
    ])
  })

  it('keeps the host version and close-panel operations', () => {
    expect(buildRequest(['version'], flags)).toEqual({ method: 'cate.version', args: {} })
    expect(buildRequest(['panel', 'close', 'abcd1234'], flags)).toEqual({
      method: 'cate.panel.close',
      args: { panelId: 'abcd1234' },
      resolvePanel: 'panel',
    })
  })
})

describe('agent orchestration surface', () => {
  it('parses create options without changing browser-native argv parsing', () => {
    const parsed = parseCli([
      'coding-agent', 'create', 'Implement', 'the API', '--agent', 'codex', '--title', 'API',
      '--new-worktree', 'agent/api', '--base-ref', 'main', '--foreground',
    ])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.codingAgent.create',
      args: {
        prompt: 'Implement the API',
        agentId: 'codex',
        title: 'API',
        newWorktree: 'agent/api',
        baseRef: 'main',
        background: false,
      },
    })
  })

  it('maps the complete lifecycle and validates worktree options', () => {
    expect(buildRequest(['coding-agent', 'list'], flags)).toEqual({
      method: 'cate.codingAgent.list', args: {},
    })
    expect(buildRequest(['coding-agent', 'send', 'abcd1234', 'Run', 'tests'], flags)).toEqual({
      method: 'cate.codingAgent.send',
      args: { runId: 'abcd1234', prompt: 'Run tests' },
      resolveAgentRuns: true,
    })
    expect(buildRequest(['coding-agent', 'inspect', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.inspect')
    expect(buildRequest(['coding-agent', 'review', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.review')
    expect(buildRequest(['coding-agent', 'apply', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.apply')
    expect(buildRequest(['coding-agent', 'keep', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.keep')
    expect(buildRequest(['coding-agent', 'discard', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.discard')
    expect(buildRequest(['coding-agent', 'stop', 'abcd1234'], flags).method)
      .toBe('cate.codingAgent.stop')
    expect(() => buildRequest(
      ['coding-agent', 'create', 'task'],
      { ...flags, worktreeId: 'one', newWorktree: 'two' },
    )).toThrow(/either --worktree or --new-worktree/)
  })

  it('maps wait milliseconds to the bounded host timeout', () => {
    expect(buildRequest(
      ['coding-agent', 'wait', 'abcd1234', 'efgh5678'],
      { ...flags, waitTimeout: '15000' },
    )).toEqual({
      method: 'cate.codingAgent.wait',
      args: { runIds: ['abcd1234', 'efgh5678'], timeoutSeconds: 15 },
      resolveAgentRuns: true,
    })
    expect(() => buildRequest(
      ['coding-agent', 'wait'],
      { ...flags, waitTimeout: '1000' },
    )).toThrow(/between 5000 and 60000/)
  })
})

describe('Phase 2.1 actor CLI surface', () => {
  it('AUX-2.1.12 routes actor verbs separately from coding-agent orchestration', () => {
    expect(buildRequest(['agent', 'whoami'], flags)).toEqual({ method: 'cate.actor.whoami', args: {} })
    expect(buildRequest(['agent', 'list'], flags)).toEqual({ method: 'cate.actor.list', args: {} })
    expect(buildRequest(['agent', 'name', 'Researcher'], flags)).toEqual({
      method: 'cate.actor.name', args: { displayName: 'Researcher' },
    })
    expect(buildRequest(['agent', 'rename', 'Codex', 'Scout'], flags)).toEqual({
      method: 'cate.actor.rename',
      args: { actorId: 'Codex', displayName: 'Scout' },
      resolveActor: true,
    })
  })

  it('AUX-2.3.16 routes capability status and history actor reads', () => {
    expect(buildRequest(['agent', 'capabilities'], flags)).toEqual({
      method: 'cate.actor.capabilities', args: {}, resolveActor: false,
    })
    expect(buildRequest(['agent', 'capabilities'], { ...flags, actor: 'Codex' })).toEqual({
      method: 'cate.actor.capabilities', args: { actorId: 'Codex' }, resolveActor: true,
    })
    expect(buildRequest(['agent', 'status', 'Codex'], flags)).toEqual({
      method: 'cate.actor.status', args: { actorId: 'Codex' }, resolveActor: true,
    })
    expect(buildRequest(['agent', 'history', 'Codex'], flags)).toEqual({
      method: 'cate.actor.history', args: { actorId: 'Codex' }, resolveActor: true,
    })
  })

  it('AUX-2.3.17 parses --actor only for capabilities and renders new reads', () => {
    expect(parseCli(['agent', 'capabilities', '--actor', 'Codex']).flags.actor).toBe('Codex')
    expect(formatHuman('cate.actor.capabilities', [
      { holderActorId: 'agent:a', capability: 'spawn' },
      { holderActorId: 'agent:a', capability: 'observe', targetActorId: 'agent:b' },
    ])).toBe('spawn\nobserve\tagent:b')
    expect(formatHuman('cate.actor.status', {
      lifecycle: 'running', activity: 'active',
      currentTarget: { id: 'p1', displayName: 'research', kind: 'browser' },
    // REQ-028 adds parent/workers to the existing status rendering contract.
    })).toBe('lifecycle: running\nactivity: active\ntarget: research (browser)\nparent: none\nworkers: 0')
  })

  it('AUX-2.1.03 renders every actor display name with a non-suppressible kind indicator', () => {
    expect(formatHuman('cate.actor.list', [
      { id: 'human:secret', displayName: 'Matt', kind: 'human' },
      { id: 'agent:codex:one', displayName: 'Researcher', kind: 'agent' },
    ])).toBe('Matt (human)\thuman:secret\nResearcher (agent)\tagent:codex:one')
    expect(formatHuman('cate.actor.whoami', {
      id: 'agent:codex:one', displayName: 'Researcher', kind: 'agent', capabilities: [],
    })).toBe('Researcher (agent)\ncapabilities: (none)')
  })

  it('T-U-2.1.25 whoami for a person never prints their actor id, as text or JSON', () => {
    const human = { id: 'human:secret', displayName: 'Matt', kind: 'human', capabilities: [] }
    expect(formatHuman('cate.actor.whoami', human)).not.toContain('human:secret')
    expect(formatJson('cate.actor.whoami', human)).not.toContain('human:secret')
  })

  it('AUX-2.1.20 renders every actor id and marks the caller row', () => {
    expect(formatHuman('cate.actor.list', [
      { id: 'human:secret', displayName: 'Matt', kind: 'human' },
      { id: 'agent:codex:one', displayName: 'Researcher', kind: 'agent', isSelf: true },
    ])).toBe('Matt (human)\thuman:secret\nResearcher (agent)\tagent:codex:one\t(you)')
  })
})

describe('transport and panel resolution', () => {
  const response = (body: unknown, status = 200) => ({
    status,
    json: async () => body,
  }) as Response

  it('unwraps the reverse API envelope and reports both error shapes', () => {
    expect(unwrap('cate.version', 200, { result: { apiVersion: 1 } })).toEqual({ apiVersion: 1 })
    expect(() => unwrap('cate.x', 200, { error: 'bad' })).toThrow(ApiError)
    expect(() => unwrap('cate.x', 200, { result: { error: 'bad' } })).toThrow(ApiError)
    expect(() => unwrap('cate.actor.name', 200, {
      result: { ok: false, code: 'name-taken', message: 'Name is already taken' },
    })).toThrow(/name-taken: Name is already taken/)
  })

  it('T-U-23.3.25 a refusal carrying an error, a code and a message is shown by its message, naming who holds the edits', () => {
    expect(() => unwrap('cate.panel.close', 200, {
      result: { ok: false, error: 'unsaved-elsewhere', code: 'unsaved-elsewhere', message: 'Made-up Laptop has unsaved edits in this panel', panelId: 'p' },
    })).toThrow(/unsaved-elsewhere: Made-up Laptop has unsaved edits in this panel/)
    // Without a message, the error is all there is to show.
    expect(() => unwrap('cate.panel.close', 200, { result: { ok: false, error: 'panel-not-in-window', code: 'panel-not-in-window' } })).toThrow(/panel-not-in-window/)
  })

  it('connecting files has no time limit, and a data call past its limit says the work may still be done', async () => {
    const deps = (fetch: unknown) => ({ fetch: fetch as typeof globalThis.fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'secret' }, timeout: 20 })
    const signals: unknown[] = []
    const answered = vi.fn(async (_url: string, init: RequestInit) => { signals.push(init.signal); return response({ result: {} }) })
    await send('cate.data.set', { item: 'i', sources: { crm: '/crm.xlsx' } }, deps(answered))
    await send('cate.data.set', { item: 'i', name: 'n' }, deps(answered))
    expect(signals).toEqual([undefined, expect.any(AbortSignal)])
    const silent = (_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
    await expect(send('cate.data.add', { item: 'i' }, deps(silent))).rejects.toThrow(cliText('agentExtensions.stillWorking'))
    await expect(send('cate.panel.list', {}, deps(silent))).rejects.toThrow('http://127.0.0.1:1')
  })

  it('sends auth and placement affinity', async () => {
    const fetch = vi.fn(async () => response({ result: 'ok' }))
    await expect(send('cate.browser.command', { command: ['click', '#x'] }, {
      fetch: fetch as typeof globalThis.fetch,
      env: {
        [ENV_NAMES.API]: 'http://127.0.0.1:1',
        [ENV_NAMES.TOKEN]: 'secret',
        [ENV_NAMES.ACTOR_TOKEN]: 'actor-secret',
        [ENV_NAMES.PLACEMENT_GROUP]: 'group-1',
      },
      timeout: 123,
    })).resolves.toBe('ok')
    const call = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(call[1].body as string)).toEqual({
      method: 'cate.browser.command',
      args: { command: ['click', '#x'], placementGroupId: 'group-1' },
      clientId: 'group-1',
    })
    expect(call[1].headers).toMatchObject({
      Authorization: 'Bearer secret',
      [BRAND.pinned.actorHeader]: 'actor-secret',
    })
  })

  it('T-U-24.1.23 marks CLI requests and sends the current shell tool call separately from the body', async () => {
    const fetch = vi.fn(async () => response({ result: 'ok' }))
    const endpoint = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'synthetic' }
    await send('cate.version', {}, { fetch: fetch as typeof globalThis.fetch, env: endpoint, timeout: 123 })
    await send('cate.version', {}, {
      fetch: fetch as typeof globalThis.fetch, env: { ...endpoint, [ENV_NAMES.TOOL_CALL_ID]: 'synthetic-tool' }, timeout: 123
    })
    const calls = fetch.mock.calls as unknown as [string, RequestInit][]
    const first = new Headers(calls[0][1].headers)
    const second = new Headers(calls[1][1].headers)
    expect(first.get(BRAND.pinned.cliMarkerHeader)).toBe('cli')
    expect(first.get(BRAND.pinned.toolCallHeader)).toBeNull()
    expect(second.get(BRAND.pinned.cliMarkerHeader)).toBe('cli')
    expect(second.get(BRAND.pinned.toolCallHeader)).toBe('synthetic-tool')
    expect(calls[0][1].body).toBe(calls[1][1].body)
  })

  it('uses a dedicated CLI session id independently of placement affinity', async () => {
    const fetch = vi.fn(async () => response({ result: 'ok' }))
    await send('cate.browser.command', { command: ['snapshot', '-i'] }, {
      fetch: fetch as typeof globalThis.fetch,
      env: {
        [ENV_NAMES.API]: 'http://127.0.0.1:1',
        [ENV_NAMES.TOKEN]: 'secret',
        [ENV_NAMES.PANEL_ID]: 'origin-panel',
        [ENV_NAMES.CLI_SESSION_ID]: 'cli-session',
      },
      timeout: 123,
    })

    const call = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(call[1].body as string)).toEqual({
      method: 'cate.browser.command',
      args: { command: ['snapshot', '-i'], placementGroupId: 'origin-panel' },
      clientId: 'cli-session',
      callerPanelId: 'origin-panel',
    })
  })

  it('T-U-20.1.16 with only old-prefix variables set the CLI reports the endpoint unavailable', async () => {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    try {
      const swapped = await import('./workspaceCli')
      const fetch = vi.fn(async () => response({ result: 'ok' }))
      const old = { COOPERATE_API: 'http://127.0.0.1:1', COOPERATE_TOKEN: 'secret', COOPERATE_ACTOR_TOKEN: 'actor-secret', COOPERATE_PANEL_ID: 'p' }
      await expect(swapped.send('cate.version', {}, { fetch: fetch as typeof globalThis.fetch, env: old, timeout: 1 }))
        .rejects.toThrow(/endpoint is not available in this shell \(ZZ_API\/ZZ_TOKEN unset\)/)
      expect(fetch).not.toHaveBeenCalled()

      // The configured names reach the endpoint, with the configured actor header.
      await swapped.send('cate.browser.command', { command: ['snapshot'] }, {
        fetch: fetch as typeof globalThis.fetch,
        env: { ZZ_API: 'http://127.0.0.1:1', ZZ_TOKEN: 'secret', ZZ_ACTOR_TOKEN: 'actor-secret', ZZ_PANEL_ID: 'p', ZZ_CLI_SESSION_ID: 'cli-1' },
        timeout: 1,
      })
      const call = fetch.mock.calls[0] as unknown as [string, RequestInit]
      expect(call[0]).toBe('http://127.0.0.1:1')
      expect(call[1].headers).toEqual({ Authorization: 'Bearer secret', 'Content-Type': 'application/json', 'X-Zz-Actor-Token': 'actor-secret', 'X-Zz-Client': 'cli' })
      expect(JSON.parse(call[1].body as string)).toMatchObject({ clientId: 'cli-1', callerPanelId: 'p', args: { placementGroupId: 'p' } })
    } finally {
      vi.doUnmock('../shared/brand')
      vi.resetModules()
    }
  })

  it('fails clearly outside a Cate shell', async () => {
    await expect(send('cate.version', {}, {
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      env: {},
      timeout: 1,
    })).rejects.toThrow(EnvError)
  })

  function panelDeps(panels: unknown[]): SendDeps {
    return {
      fetch: vi.fn(async () => response({ result: panels })) as unknown as typeof globalThis.fetch,
      env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'x' },
      timeout: 100,
    }
  }

  it('resolves exact or unique short panel ids by type', async () => {
    const deps = panelDeps([
      { panelId: 'abcd1234-browser', type: 'browser' },
      { panelId: 'abcd1234-terminal', type: 'terminal' },
    ])
    await expect(resolvePanel('abcd1234-b', 'browser', deps)).resolves.toBe('abcd1234-browser')
    await expect(resolvePanel('abcd1234-t', 'browser', deps)).resolves.toBe('abcd1234-t')
  })

  it('resolves retained worker names for panel commands and rejects duplicate names', async () => {
    const worker = { panelId: 'physical', type: 'cateAgent', title: 'Custom notes', workerIdentity: { actorId: 'ended', displayName: 'fact-finder-4' } }
    await expect(resolvePanel('FACT-FINDER-4', 'panel', panelDeps([worker]))).resolves.toBe('physical')
    await expect(resolvePanel('fact-finder-4', 'panel', panelDeps([worker, { ...worker, panelId: 'other' }]))).rejects.toThrow('ambiguous panel')
    await expect(resolvePanel('fact-finder-4', 'terminal', panelDeps([worker]))).resolves.toBe('fact-finder-4')
  })

  it('resolves the title shown by panel list for close commands and refuses ambiguous titles', async () => {
    const larry = { panelId: '2e0b61bb-full-id', type: 'cateAgent', title: 'larry' }
    await expect(resolvePanel('larry', 'panel', panelDeps([larry]))).resolves.toBe(larry.panelId)
    await expect(resolvePanel('2e0b61bb', 'panel', panelDeps([larry]))).resolves.toBe(larry.panelId)
    await expect(resolvePanel('larry', 'panel', panelDeps([larry, { ...larry, panelId: 'other' }]))).rejects.toThrow('ambiguous panel')
  })

  it('AUX-2.4.03 forwards unresolved panel input to the existence-hiding server gate', async () => {
    await expect(resolvePanel('auth-1', 'browser', panelDeps([]))).resolves.toBe('auth-1')
  })

  it('resolves exact or unique short agent run ids', async () => {
    const deps = panelDeps([
      { id: 'abcd1234-run-one' },
      { id: 'efgh5678-run-two' },
    ])
    await expect(resolveAgentRun('abcd1234', deps)).resolves.toBe('abcd1234-run-one')
    await expect(resolveAgentRun('missing', deps)).rejects.toThrow(/no agent run/)
  })
})

describe('output and run loop', () => {
  it('AUX-2.2.15 renders a structured successful mutation like legacy void success', () => {
    expect(formatHuman('cate.panel.close', { ok: true })).toBe('ok')
  })

  it('keeps only useful human rendering', () => {
    expect(shortId('abcdefgh-more')).toBe('abcdefgh')
    expect(formatHuman('cate.browser.readCommand', {
      url: 'https://x.test',
      title: 'X',
      snapshotId: 's1',
      snapshot: '- button "Save" [ref=s1e1]',
    })).toContain('- button "Save" [ref=s1e1]')
    expect(formatHuman('cate.browser.readCommand', { path: '/tmp/shot.png' })).toBe('/tmp/shot.png')
    expect(formatHuman('cate.terminal.read', { text: 'one\ntwo' })).toBe('one\ntwo')
    expect(formatHuman('cate.codingAgent.list', [
      { id: 'abcdefgh-more', status: 'working', title: 'Tests' },
    ])).toBe('abcdefgh\tworking\tTests')
  })

  function runDeps(body: unknown = { result: null }): RunDeps & { out: string[]; err: string[] } {
    const out: string[] = []
    const err: string[] = []
    return {
      fetch: vi.fn(async () => ({
        status: 200,
        json: async () => body,
      })) as unknown as typeof globalThis.fetch,
      env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'x' },
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      out,
      err,
    }
  }

  it('prints version/help without transport', async () => {
    const deps = runDeps()
    expect(await run(['--version'], deps)).toBe(0)
    expect(deps.out).toEqual([`cooperate cli ${CLI_VERSION}`])
    expect(deps.fetch).not.toHaveBeenCalled()
  })

  it('sends native browser argv in one request', async () => {
    const deps = runDeps({ result: { clicked: true } })
    expect(await run(['browser', 'click', '@s1e1'], deps)).toBe(0)
    const request = JSON.parse((deps.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body)
    expect(request).toEqual({
      method: 'cate.browser.command',
      args: { command: ['click', '@s1e1'] },
    })
  })

  it('returns usage errors before transport', async () => {
    const deps = runDeps()
    expect(await run(['browser', 'tab', 'list'], deps)).toBe(2)
    expect(deps.err.join('\n')).toContain('unsupported-browser-command:tab')
    expect(deps.fetch).not.toHaveBeenCalled()
  })

  it('resolves a short agent id before inspecting it', async () => {
    const deps = runDeps()
    ;(deps.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({ result: [{ id: 'abcdefgh-full', status: 'ready' }] }),
      })
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({ result: { id: 'abcdefgh-full', status: 'ready' } }),
      })

    expect(await run(['coding-agent', 'inspect', 'abcdefgh'], deps)).toBe(0)
    const request = JSON.parse((deps.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body)
    expect(request).toEqual({
      method: 'cate.codingAgent.inspect',
      args: { runId: 'abcdefgh-full' },
    })
  })

  it('T-I-2.5.04 prints the active-holder confirmation and decline dispatches no destructive retry', async () => {
    const confirmation = {
      actor: { id: 'agent:b', displayName: 'Builder', kind: 'agent' },
      activity: 'active',
      panel: { id: 'browser-1', displayName: 'Research', kind: 'browser' },
      currentTarget: { id: 'browser-1', displayName: 'Research', kind: 'browser' },
    }
    const deps = runDeps({ result: {
      ok: false, code: 'confirmation-required', message: 'Confirmation required', confirmation,
    } })
    const confirm = vi.fn(async () => false)
    deps.confirm = confirm

    expect(await run(['browser', 'close'], deps)).toBe(0)
    expect(confirm).toHaveBeenCalledWith(
      "Interrupt Builder (agent)?\nActivity: active\nPanel: Research (browser-1)\nCurrent target: Research (browser-1)",
    )
    expect(deps.fetch).toHaveBeenCalledOnce()
    expect(deps.out).toEqual(['Cancelled.'])
  })

  it('T-I-2.5.05 confirmation retries once while --force bypasses the prompt', async () => {
    const confirmation = {
      actor: { id: 'agent:b', displayName: 'Builder', kind: 'agent' }, activity: 'active',
    }
    const accepted = runDeps()
    ;(accepted.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ status: 200, json: async () => ({ result: {
        ok: false, code: 'confirmation-required', message: 'Confirmation required', confirmation,
      } }) })
      .mockResolvedValueOnce({ status: 200, json: async () => ({ result: { ok: true } }) })
    accepted.confirm = vi.fn(async () => true)

    expect(await run(['browser', 'close'], accepted)).toBe(0)
    const retry = JSON.parse((accepted.fetch as ReturnType<typeof vi.fn>).mock.calls[1][1].body)
    expect(retry.args).toEqual({ panelType: 'browser', confirmed: true })

    const forced = runDeps({ result: { ok: true } })
    forced.confirm = vi.fn(async () => { throw new Error('prompted') })
    expect(await run(['browser', 'close', '--force'], forced)).toBe(0)
    expect(forced.confirm).not.toHaveBeenCalled()
    const request = JSON.parse((forced.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body)
    expect(request.args).toEqual({ panelType: 'browser', force: true })
  })
})

// Requirements §8 verbs shipped through Phase 2.4. Future Phase 2.5 lifecycle
// verbs are deliberately absent from the parser, which is itself proof that
// they cannot currently route a jar mutation.
describe('Phase 2.4 jar route inventory', () => {
  it('T-U-2.4.09 every shipped Phase 2 verb has no caller-selectable jar argument', () => {
    const commands = [
      ['agent', 'whoami'],
      ['agent', 'list'],
      ['agent', 'name', 'Agent A'],
      ['agent', 'rename', 'agent-a', 'Agent B'],
      ['agent', 'capabilities'],
      ['agent', 'status', 'agent-a'],
      ['agent', 'history', 'agent-a'],
      ['panel', 'claim', 'auth-1'],
      ['panel', 'release', 'auth-1'],
      ['panel', 'release', '--all'],
      ['panel', 'claims'],
      ['panel', 'set', 'auth-1'],
      ['panel', 'clear'],
      ['panel', 'current'],
      ['panel', 'rename', 'auth-1', 'renamed'],
      ['panel', 'find', 'account'],
      ['panel', 'history', 'auth-1'],
      ['terminal', 'spawn'],
      ['browser', 'close', '--panel', 'auth-1'],
      ['terminal', 'close', '--panel', 'auth-1'],
      ...['list', 'create', 'send', 'wait', 'inspect', 'review', 'apply', 'keep', 'discard', 'stop']
        .map((verb) => verb === 'create'
          ? ['coding-agent', verb, 'task']
          : verb === 'send'
            ? ['coding-agent', verb, 'run-1', 'message']
            : verb === 'list' || verb === 'wait'
              ? ['coding-agent', verb]
              : ['coding-agent', verb, 'run-1']),
    ]

    for (const argv of commands) {
      const parsed = parseCli(argv)
      const request = buildRequest(parsed.positionals, parsed.flags)
      expect(request.args, argv.join(' ')).not.toHaveProperty('jar')
      expect(request.args, argv.join(' ')).not.toHaveProperty('browserJar')
    }

  })
})

describe('context verb (Context Service REQ-029, REQ-030)', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  const envelope = {
    capturedAt: '2026-09-21T10:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate', detail: { truncated: false } }],
    rendering: { windowId: 1, panel: null, location: null },
  }
  const keys = { darwin: { readout: '⌃⌘E', copy: '⌃⌘C' }, linux: { readout: 'Ctrl+Alt+E', copy: 'Ctrl+Alt+C' } }

  it('T-U-044 builds cate.context.get with and without --live, renders framing line + indented JSON, the no-capture statement, and usage', async () => {
    expect(request(['context'])).toEqual({ method: 'cate.context.get', args: {} })
    expect(request(['context', '--live'])).toEqual({ method: 'cate.context.get', args: { live: true } })
    expect(() => request(['context', 'extra'])).toThrow(UsageError)
    expect(() => request(['context', '--panel', 'x'])).toThrow(UsageError)

    const last = formatHuman('cate.context.get', { capture: envelope, live: false, keys })
    const [framing, ...json] = last.split('\n')
    expect(framing).toBe(`Context: what the user had selected in ${BRAND.name} when they pressed the capture key (captured 2026-09-21T10:00:00.000Z). Format: ${BRAND.name} context capture. For the latest capture run \`cooperate context\`; for what is selected right now run \`cooperate context --live\`.`)
    expect(json.join('\n')).toBe(JSON.stringify(envelope, null, 2))
    expect(JSON.parse(json.join('\n'))).toEqual(envelope)

    const live = formatHuman('cate.context.get', { capture: envelope, live: true, keys })
    expect(live.split('\n')[0]).toBe(`Context: what the user had selected in ${BRAND.name} when this command ran (captured 2026-09-21T10:00:00.000Z). Format: ${BRAND.name} context capture. For the latest hotkey capture run \`cooperate context\`.`)

    expect(formatHuman('cate.context.get', { capture: null, live: false, keys })).toBe(
      `No context captured since ${BRAND.name} started. Press ⌃⌘C or ⌃⌘E (Ctrl+Alt+C or Ctrl+Alt+E on Linux) on what you mean, then run cooperate context again.`,
    )
    expect(formatHuman('cate.context.get', { capture: null })).toContain('Press ⌃⌘C or ⌃⌘E (Ctrl+Alt+C or Ctrl+Alt+E on Linux)')
    expect(formatHuman('cate.context.get', { capture: null, keys: { darwin: { readout: '', copy: '' }, linux: { readout: 'Ctrl+Alt+K', copy: '' } } }))
      .toContain('Press (unbound) or (unbound) ((unbound) or Ctrl+Alt+K on Linux)')

    const out: string[] = []
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ result: { capture: null, live: false, keys } })))
    expect(await run(['context'], { fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    expect(out.join('\n')).toContain(`No context captured since ${BRAND.name} started.`)

    const usage: string[] = []
    expect(await run(['context', '--help'], { fetch: vi.fn(), env: {}, stdout: line => usage.push(line), stderr: vi.fn() })).toBe(0)
    expect(usage.join('\n')).toContain('cooperate context [--live]')
    const top: string[] = []
    expect(await run(['--help'], { fetch: vi.fn(), env: {}, stdout: line => top.push(line), stderr: vi.fn() })).toBe(0)
    expect(top.join('\n')).toContain('cooperate context [--live]')
  })

  it('T-U-048 a forward timeout renders a timeout error and a non-zero exit, distinct from the no-capture output', async () => {
    const out: string[] = []
    const err: string[] = []
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: 'timeout', method: 'cate.context.get' })))
    const code = await run(['context', '--live'], { fetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout: line => out.push(line), stderr: line => err.push(line) })
    expect(code).not.toBe(0)
    expect(out).toEqual([])
    expect(err.join('\n')).toMatch(/timed out/i)
    expect(err.join('\n')).not.toContain('No context captured')
    // A short path is a success, never an error.
    const ok: string[] = []
    const okFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ result: { capture: envelope, live: true, keys } })))
    expect(await run(['context', '--live'], { fetch: okFetch, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout: line => ok.push(line), stderr: vi.fn() })).toBe(0)
    expect(ok.join('\n')).toContain('"kind": "workspace"')
  })
})

it('reads Pi panel messages with a chat choice, paging, and optional tools', () => {
  const parsed = parseCli(['panel', 'messages', 'Larry', '--chat', 'chat-1', '--limit', '20', '--cursor', 'next', '--include-tools'])
  expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
    method: 'cate.panel.messages', args: { panelId: 'Larry', chatId: 'chat-1', limit: 20, cursor: 'next', includeTools: true }, resolvePanel: 'panel',
  })
})

it('prints message roles, attachment metadata, split parts and continuation in human output', () => {
  const text = formatHuman('cate.panel.messages', { ok: true, panelId: 'panel', chatId: 'chat', title: 'Larry', state: 'idle', source: 'transcript',
    messages: [{ role: 'user', text: 'Question', attachments: [{ type: 'image', mimeType: 'image/png' }] }, { role: 'assistant', text: 'Answer', part: 1, parts: 2 }],
    hasMore: true, nextCursor: 'next', includeTools: true,
  })
  expect(text).toContain('[user] Question')
  expect(text).toContain('image/png')
  expect(text).toContain('[assistant part 1/2] Answer')
  expect(text).toContain('--chat chat --cursor next --include-tools')
})
it('maps agent overview without the permissive generic actor resolver', () => {
  for (const rest of [[], ['Some worker']]) {
    const parsed = parseCli(['agent', 'overview', ...rest])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({ method: 'cate.agent.overview', args: rest.length ? { actor: rest[0] } : {} })
  }
})

it('T-U-001 CLI spawn requires and forwards a trimmed goal and supports failed outcomes', () => {
  const parsed = parseCli(['agent', 'spawn', '--role', 'researcher', '--task', 'Compare all primary sources', '--goal', '  Compare evidence  '])
  expect(buildRequest(parsed.positionals, parsed.flags)).toMatchObject({ method: 'cate.agent.spawn', args: { goal: 'Compare evidence', task: 'Compare all primary sources' } })
  const invalid = parseCli(['agent', 'spawn', '--role', 'researcher', '--task', 'Read'])
  expect(() => buildRequest(invalid.positionals, invalid.flags)).toThrow('goal')
  const failed = parseCli(['agent', 'return', '--outcome', 'failed', '--summary', 'The source is unavailable'])
  expect(buildRequest(failed.positionals, failed.flags)).toMatchObject({ args: { outcome: 'failed' } })
})
it('agent return --deliverable names each thing the agent made; without one it sends none', () => {
  const named = parseCli(['agent', 'return', '--outcome', 'done', '--summary', 'Wrote it', '--deliverable', 'notes/report.md', '--deliverable', 'Findings board'])
  expect(buildRequest(named.positionals, named.flags)).toEqual({ method: 'cate.agent.return', args: { outcome: 'done', summary: 'Wrote it', deliverables: ['notes/report.md', 'Findings board'] } })
  const none = parseCli(['agent', 'return', '--outcome', 'done', '--summary', 'Wrote it'])
  expect(buildRequest(none.positionals, none.flags)).toEqual({ method: 'cate.agent.return', args: { outcome: 'done', summary: 'Wrote it' } })
  expect(() => parseCli(['agent', 'return', '--outcome', 'done', '--summary', 'Wrote it', '--deliverable'])).toThrow()
})
it('T-U-049 overview prints pretty JSON and reports a failing API message with nonzero exit', async () => {
  const stdout = vi.fn(); const stderr = vi.fn()
  const env = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }
  const value = { actor: { id: 'a' }, status: 'idle' }
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ result: value })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ result: { ok: false, code: 'unknown-actor', message: 'Unknown actor' } })))
  expect(await run(['agent', 'overview', 'a'], { fetch, env, stdout, stderr })).toBe(0)
  expect(stdout.mock.calls[0][0].trim()).toBe(JSON.stringify(value, null, 2))
  expect(await run(['agent', 'overview', 'missing'], { fetch, env, stdout, stderr })).not.toBe(0)
  expect(stderr.mock.calls.flat().join(' ')).toContain('Unknown actor')
})
it('T-U-049 overview is outside the worker-restricted verb set, so a worker actor may run it', async () => {
  expect(parseCli(['agent', 'spawn', '--goal', 'x']).flags.goal).toBe('x')
  const parsed = parseCli(['agent', 'overview', '--goal', 'x'])
  expect(parsed.flags.goal).toBeUndefined()
  expect(() => buildRequest(parsed.positionals, parsed.flags)).toThrow('at most one actor')
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ result: { actor: { id: 'worker' } } })))
  const env = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test', [ENV_NAMES.ACTOR_TOKEN]: 'worker-token' }
  expect(await run(['agent', 'overview'], { fetch, env, stdout: vi.fn(), stderr: vi.fn() })).toBe(0)
  expect(fetch.mock.calls[0][1].headers).toMatchObject({ [BRAND.pinned.actorHeader]: 'worker-token' })
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ method: 'cate.agent.overview', args: {} })
})

describe('positional move CLI', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  it.each([
    [['map', 'move', 'A', '--position', '3'], { method: 'cate.map.move', args: { id: 'A', position: 3 } }],
    [['map', 'move', '--ids', 'A', 'B B', '--parent', 'root', '--position', 'top'], { method: 'cate.map.move', args: { ids: ['A', 'B B'], parent: 'root', position: 'top' } }],
    [['board', 'move', 'A', '--position', '2'], { method: 'cate.board.move', args: { card: 'A', position: 2 } }],
    [['board', 'move', '--cards', 'A', 'B', '--column', 'Done'], { method: 'cate.board.move', args: { cards: ['A', 'B'], column: 'Done' } }],
    [['board', 'move', 'A', 'Done', '--position', 'bottom'], { method: 'cate.board.move', args: { card: 'A', column: 'Done', position: 'bottom' } }],
    [['board', 'move', 'A', '--column', 'Done'], { method: 'cate.board.move', args: { card: 'A', column: 'Done' } }],
  ])('parses %j', (argv, expected) => { expect(request(argv as string[])).toEqual(expected) })
  it.each([
    ['map', 'move', '--ids', '--position', 'top'], ['map', 'move', 'A', '--ids', 'B', '--position', 'top'],
    ['map', 'move', 'A'], ['board', 'move', 'A'], ['board', 'move', '--cards', '--column', 'Done'],
    ['board', 'move', 'A', '--cards', 'B', '--column', 'Done'], ['board', 'move', 'A', 'Done', '--column', 'Other'],
    ['map', 'move', 'A', '--after', 'null', '--position', 'top'], ['map', 'move', '--ids', 'A', 'B', '--after', 'null'],
  ])('rejects ambiguous or empty moves %j', (...argv) => { expect(() => request(argv)).toThrow(UsageError) })
})

describe('cooperate artifact', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  it.each([
    [['artifact', 'create', 'Vendor comparison'], { method: 'cate.artifact.create', args: { label: 'Vendor comparison' } }],
    [['artifact', 'create', 'Tips', '--folder', 'tip-calc', '--kind', 'html', '--width', '420', '--height', '600'],
      { method: 'cate.artifact.create', args: { label: 'Tips', folder: 'tip-calc', kind: 'html', width: 420, height: 600 } }],
    [['artifact', 'open', 'art_1a2b3c'], { method: 'cate.artifact.open', args: { artifact: 'art_1a2b3c' } }],
    [['artifact', 'show', 'vendor-comparison'], { method: 'cate.artifact.show', args: { artifact: 'vendor-comparison' } }],
    [['artifact', 'list'], { method: 'cate.artifact.list', args: {} }],
    [['artifact', 'rename', 'art_1a2b3c', 'New name'], { method: 'cate.artifact.rename', args: { artifact: 'art_1a2b3c', label: 'New name' } }],
    [['artifact', 'rename', 'art_1a2b3c', '--label', 'New name'], { method: 'cate.artifact.rename', args: { artifact: 'art_1a2b3c', label: 'New name' } }],
    [['artifact', 'screenshot', 'art_1a2b3c', '--width', '420', '--theme', 'light', '--out', '/tmp/a.png'],
      { method: 'cate.artifact.screenshot', args: { artifact: 'art_1a2b3c', width: 420, theme: 'light', out: '/tmp/a.png' } }],
    [['artifact', 'changes', 'art_1a2b3c'], { method: 'cate.artifact.changes', args: { artifact: 'art_1a2b3c' } }],
  ])('T-U-029: builds %j', (argv, expected) => { expect(request(argv as string[])).toEqual(expected) })

  it.each([
    [['artifact']], [['artifact', 'delete', 'art_1a2b3c']], [['artifact', 'create']], [['artifact', 'create', '   ']],
    [['artifact', 'open']], [['artifact', 'show', 'a', 'b']], [['artifact', 'rename', 'art_1a2b3c']],
    [['artifact', 'create', 'X', '--kind', 'tsx']], [['artifact', 'create', 'X', '--folder', 'Bad Name']],
    [['artifact', 'create', 'X', '--width', '0']], [['artifact', 'screenshot', 'a', '--width', 'wide']],
    [['artifact', 'screenshot', 'a', '--bogus', '1']], [['artifact', 'create', 'X', '--width', '1', '--width', '2']],
    [['artifact', 'open', 'a', '--panel', 'p']], [['artifact', 'screenshot', 'a', '--theme']], [['artifact', 'constructor']],
  ])('T-U-029: rejects %j with a usage error', (argv) => { expect(() => request(argv as string[])).toThrow(UsageError) })

  it('T-U-029: help lists every artifact command and no delete', async () => {
    const stdout = vi.fn()
    await run(['artifact', '--help'], { fetch: vi.fn(), env: {}, stdout, stderr: vi.fn() })
    const help = stdout.mock.calls.map(call => String(call[0])).join('\n')
    for (const op of ['create', 'open', 'show', 'list', 'rename', 'screenshot', 'changes']) expect(help).toContain(op)
    expect(help).not.toMatch(/^\s+delete/m)
    const top = vi.fn()
    await run(['--help'], { fetch: vi.fn(), env: {}, stdout: top, stderr: vi.fn() })
    expect(top.mock.calls.map(call => String(call[0])).join('\n')).toContain('cooperate artifact <command>')
  })

  it('T-U-029: open and create carry the calling panel as the placement group', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ result: { ok: true } })))
    const deps: SendDeps = { fetch, env: { [ENV_NAMES.API]: 'http://x', [ENV_NAMES.TOKEN]: 't', [ENV_NAMES.PANEL_ID]: 'term-1' }, timeout: 1000 }
    await send('cate.artifact.open', { artifact: 'a' }, deps)
    await send('cate.artifact.list', {}, deps)
    expect(JSON.parse(fetch.mock.calls[0][1].body).args).toEqual({ artifact: 'a', placementGroupId: 'term-1' })
    expect(JSON.parse(fetch.mock.calls[1][1].body).args).toEqual({})
  })

  it('T-U-029: prints artifact lists and screenshots for people', () => {
    expect(formatHuman('cate.artifact.list', { ok: true, artifacts: [] })).toBe('(no artifacts)')
    expect(formatHuman('cate.artifact.list', { ok: true, artifacts: [{ id: 'art_1a2b3c', label: 'Vendors', folder: '.cooperate/artifacts/vendors', ready: false, open: true }] }))
      .toBe('art_1a2b3c  Vendors  .cooperate/artifacts/vendors  (writing)  (open)')
    const shot = formatHuman('cate.artifact.screenshot', { ok: true, path: '/tmp/s.png', width: 720, height: 400, errors: [{ message: 'Boom', line: 3 }], loadFailures: ['https://x.test/'], outline: '', timedOut: false })
    expect(shot).toContain('/tmp/s.png (720×400)')
    expect(shot).toContain('error: Boom (line 3)')
    expect(shot).toContain('blocked: https://x.test/')
    expect(shot).toContain('rendered blank')
  })
})

describe('cooperate extension', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  const env = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }
  const respond = (result: unknown) => vi.fn(async () => new Response(JSON.stringify({ result })))
  const sent = (fetch: ReturnType<typeof respond>, call = 0) => JSON.parse(String((fetch.mock.calls[call] as unknown as [string, RequestInit])[1].body)) as { method: string; args: Record<string, unknown> }

  it.each([
    [['extension', 'list'], { method: 'cate.extension.list', args: {} }],
    [['extension', 'describe', 'sticky-board'], { method: 'cate.extension.describe', args: { extension: 'sticky-board' } }],
    [['extension', 'describe', 'Sticky Board'], { method: 'cate.extension.describe', args: { extension: 'Sticky Board' } }],
    [['extension', 'add', '~/.cooperate/apps/client-tracker'], { method: 'cate.extension.add', args: { folder: '~/.cooperate/apps/client-tracker' } }],
    [['extension', 'add', './client-tracker', '--notes', 'Added exports.\nFixed search.'], { method: 'cate.extension.add', args: { folder: './client-tracker', notes: 'Added exports.\nFixed search.' } }],
    [['extension', 'history', 'sticky-board', '--limit', '2', '--cursor', '12'], { method: 'cate.extension.history', args: { extension: 'sticky-board', limit: 2, cursor: '12' } }],
    [['extension', 'open', 'itm_3be771'], { method: 'cate.extension.open', args: { target: 'itm_3be771' } }],
    [['extension', 'open', 'itm_3be771', '--fit'], { method: 'cate.extension.open', args: { target: 'itm_3be771', fit: true } }],
    [['extension', 'open', 'itm_3be771', '--record', 'person_d1a2b3'], { method: 'cate.extension.open', args: { target: 'itm_3be771', record: 'person_d1a2b3' } }],
    [['extension', 'reload', 'sticky-board'], { method: 'cate.extension.reload', args: { extension: 'sticky-board' } }],
    [['extension', 'screenshot', 'sticky-board'], { method: 'cate.extension.screenshot', args: { extension: 'sticky-board' } }],
    [['extension', 'screenshot', 'sticky-board', '--item', 'itm_7c2e19', '--width', '420', '--theme', 'dark', '--out', '/tmp/s.png'],
      { method: 'cate.extension.screenshot', args: { extension: 'sticky-board', item: 'itm_7c2e19', width: 420, theme: 'dark', out: '/tmp/s.png' } }],
    [['extension', 'logs', 'sticky-board'], { method: 'cate.extension.logs', args: { extension: 'sticky-board' } }],
    [['extension', 'logs', 'sticky-board', '--since', '2026-11-12T16:00:00Z', '--limit', '3'], { method: 'cate.extension.logs', args: { extension: 'sticky-board', since: '2026-11-12T16:00:00Z', limit: 3 } }],
  ] as const)('T-U-068: %j builds its host request', (argv, expected) => { expect(request([...argv])).toEqual(expected) })

  it.each([
    [['extension']], [['extension', 'install', 'x']], [['extension', 'removes', 'x']], [['extension', 'purge', 'x']],
    [['extension', 'constructor']], [['extension', 'list', 'extra']], [['extension', 'describe']], [['extension', 'describe', '  ']],
    [['extension', 'add']], [['extension', 'add', 'a', 'b']], [['extension', 'open']], [['extension', 'open', 'itm_1', '--record']],
    [['extension', 'open', 'itm_1', '--bogus', '1']], [['extension', 'reload', 'x', '--force']], [['extension', 'screenshot', 'x', '--width', 'wide']],
    [['extension', 'screenshot', 'x', '--width', '0']], [['extension', 'screenshot', 'x', '--width', '1', '--width', '2']],
    [['extension', 'logs', 'x', '--limit', 'many']], [['extension', 'logs', 'x', '--since', '--limit']], [['extension', 'open', 'itm_1', '--panel', 'p']],
  ])('T-U-068: %j is a usage error (exit 2) and nothing is sent', async (argv) => {
    expect(() => request(argv)).toThrow(UsageError)
    const fetch = vi.fn(); const stderr = vi.fn()
    expect(await run(argv, { fetch, env, stdout: vi.fn(), stderr })).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(String(stderr.mock.calls[0][0])).toMatch(/^cooperate: /)
  })

  it('T-U-068: help prints the reference usage block, with no remove or delete, and the top-level help lists the family', async () => {
    const stdout = vi.fn()
    expect(await run(['extension', '--help'], { fetch: vi.fn(), env: {}, stdout, stderr: vi.fn() })).toBe(0)
    const help = String(stdout.mock.calls[0][0])
    expect(help).toBe([
      'Usage: cooperate extension <command> [args] [--json]',
      '  call <extension> <action> [--input json] [--item item] [--dry-run] [--limit n] [--cursor c]',
      '  list',
      '  describe <extension> [--action <action>]',
      '  add <folder> [--notes <text>]',
      '  history <extension> [--limit n] [--cursor c]',
      '  open <extension|item> [--record r] [--show] [--fit]',
      '  reload <extension>',
      '  screenshot <extension> [--item i] [--width N] [--theme light|dark|<theme-id>] [--out path]',
      '  logs <extension> [--since time] [--limit n]',
      '',
      '<extension> is an id (sticky-board) or a name. add installs or replaces after the',
      'user approves on the card in the chat. Only the user removes an extension.',
    ].join('\n'))
    expect(help).not.toMatch(/^\s+(remove|delete)\b/m)
    const top = vi.fn()
    await run(['--help'], { fetch: vi.fn(), env: {}, stdout: top, stderr: vi.fn() })
    expect(String(top.mock.calls[0][0])).toContain('cooperate extension <command>')
    expect(String(top.mock.calls[0][0])).toContain('cooperate data <command>')
  })

  it('T-U-068: prints the reference rows for people and the host result as is with --json', async () => {
    const result = { extensions: [{ id: 'sticky-board', name: 'Sticky Board', version: 4, source: '~/.cooperate/apps/sticky-board' }] }
    const out: string[] = []
    expect(await run(['extension', 'list'], { fetch: respond(result), env, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    expect(await run(['extension', 'list', '--json'], { fetch: respond(result), env, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    expect(out).toEqual(['sticky-board  Sticky Board  version 4  ~/.cooperate/apps/sticky-board', JSON.stringify(result)])
  })

  it('prints a readable version changelog and preserves the structured response with --json', async () => {
    const result = { extension: 'sticky-board', firstRecordedVersion: 3, entries: [
      { version: 4, installedAt: new Date(2026, 10, 16, 23, 30).toISOString(), notes: ['Added export.'] },
      { version: 3, installedAt: new Date(2026, 10, 15, 8).toISOString(), notes: [] },
    ], next: '3' }
    const stdout = vi.fn()
    const fetch = respond(result)
    const deps = { fetch, env, stdout, stderr: vi.fn() }
    expect(await run(['extension', 'history', 'sticky-board'], deps)).toBe(0)
    expect(stdout).toHaveBeenCalledWith([
      'Changelog for sticky-board', 'Version 4 · 2026-11-16', '- Added export.',
      'Version 3 · 2026-11-15', '- No change summary provided.',
      'Earlier versions predate the changelog.', 'Read older entries with --cursor 3.',
    ].join('\n'))
    expect(await run(['extension', 'history', 'sticky-board', '--json'], deps)).toBe(0)
    expect(stdout).toHaveBeenLastCalledWith(JSON.stringify(result))
  })

  it('T-U-068: open from a terminal carries the terminal as its placement group', async () => {
    const fetch = respond({ panelId: 'pnl_1', item: { id: 'itm_1', name: 'Team' }, focused: false, alreadyOpen: false })
    const deps: SendDeps = { fetch, env: { ...env, [ENV_NAMES.PANEL_ID]: 'term-1' }, timeout: 1000 }
    await send('cate.extension.open', { target: 'itm_1' }, deps)
    await send('cate.extension.list', {}, deps)
    expect(sent(fetch).args).toEqual({ target: 'itm_1', placementGroupId: 'term-1' })
    expect(sent(fetch, 1).args).toEqual({})
  })

  it('waits for host-run extension skill trials beyond the ordinary CLI deadline', async () => {
    vi.useFakeTimers()
    try {
      let finish!: (response: Response) => void
      const fetch = vi.fn((_url: unknown, options?: RequestInit) => new Promise<Response>((resolve, reject) => {
        finish = resolve
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason))
      }))
      const stdout = vi.fn()
      const adding = run(['extension', 'add', '/workspace/tasks', '--json'], { fetch, env, stdout, stderr: vi.fn() })
      await vi.advanceTimersByTimeAsync(46_000)
      expect(fetch.mock.calls[0][1]?.signal).toBeUndefined()
      finish(new Response(JSON.stringify({ result: { status: 'pending', requestId: 'approval' } })))
      expect(await adding).toBe(0)
      expect(stdout).toHaveBeenCalledWith(expect.stringContaining('approval'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('T-U-021: extension add with Agents control off exits 4 with disabled', async () => {
    const stderr = vi.fn(); const stdout = vi.fn()
    const fetch = respond({ ok: false, code: 'disabled', message: 'Agent control is off in Terminal agents settings.' })
    expect(await run(['extension', 'add', '~/.cooperate/apps/sticky-board'], { fetch, env, stdout, stderr })).toBe(4)
    expect(sent(fetch)).toMatchObject({ method: 'cate.extension.add', args: { folder: '~/.cooperate/apps/sticky-board' } })
    expect(stderr).toHaveBeenCalledWith('cooperate: cate.extension.add: disabled: Agent control is off in Terminal agents settings.')
    expect(stdout).not.toHaveBeenCalled()
  })

  it.each(['remove', 'delete', 'uninstall'])('T-U-068: extension %s is sent to the host, whose human-only refusal is printed with exit 1 (INV-01)', async (command) => {
    expect(request(['extension', command, 'sticky-board'])).toEqual({ method: `cate.extension.${command}`, args: {} })
    const fetch = respond({ ok: false, code: 'human-only', message: 'Only the user removes an extension, in Settings → Extensions' })
    const stderr = vi.fn(); const stdout = vi.fn()
    expect(await run(['extension', command, 'sticky-board'], { fetch, env, stdout, stderr })).toBe(1)
    expect(sent(fetch)).toMatchObject({ method: `cate.extension.${command}`, args: {} })
    expect(stderr.mock.calls.map(call => String(call[0]))).toEqual([`cooperate: cate.extension.${command}: human-only: Only the user removes an extension, in Settings → Extensions`])
    expect(stdout).not.toHaveBeenCalled()
  })

  it('T-U-098: extension refusals exit 3 for no-actor, 4 for disabled and 1 for the rest, naming the method', async () => {
    const exit = async (argv: string[], refusal: Record<string, unknown>) => {
      const stderr = vi.fn()
      return { code: await run(argv, { fetch: respond(refusal), env, stdout: vi.fn(), stderr }), stderr: stderr.mock.calls.map(call => String(call[0])) }
    }
    expect(await exit(['extension', 'list'], { ok: false, code: 'no-actor', message: 'This terminal has no agent identity.' })).toEqual({ code: 3, stderr: ['cooperate: cate.extension.list: no-actor: This terminal has no agent identity.'] })
    expect(await exit(['extension', 'reload', 'x'], { ok: false, code: 'disabled', message: 'Off.' })).toEqual({ code: 4, stderr: ['cooperate: cate.extension.reload: disabled: Off.'] })
    expect(await exit(['extension', 'add', '~/x'], { ok: false, code: 'invalid-extension', problems: [{ file: 'index.html', message: 'missing' }], message: 'manifest.json: kinds.board.records.note.fields.color: "allowed" must list at least one value' }))
      .toEqual({ code: 1, stderr: ['cooperate: cate.extension.add: invalid-extension: manifest.json: kinds.board.records.note.fields.color: "allowed" must list at least one value'] })
    expect(await exit(['extension', 'describe', 'nope'], { ok: false, code: 'no-such-extension', message: 'No extension called nope.' }))
      .toEqual({ code: 1, stderr: ['cooperate: cate.extension.describe: no-such-extension: No extension called nope.'] })
    // With --json the whole refusal is printed too, so every problem can be read.
    const invalid = { ok: false, code: 'invalid-extension', problems: [{ file: 'manifest.json', path: 'panels', message: 'must declare exactly one panel' }, { file: 'index.html', message: 'missing' }], message: 'manifest.json: panels: must declare exactly one panel' }
    const out: string[] = []
    expect(await run(['extension', 'add', '~/x', '--json'], { fetch: respond(invalid), env, stdout: line => out.push(line), stderr: vi.fn() })).toBe(1)
    expect(out.map(line => JSON.parse(line))).toEqual([invalid])
  })
})

describe('cooperate data', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }
  const env = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }
  const respond = (result: unknown) => vi.fn(async () => new Response(JSON.stringify({ result })))
  const sent = (fetch: ReturnType<typeof respond>) => JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as { method: string; args: Record<string, unknown> }

  it.each([
    [['data', 'list'], { method: 'cate.data.list', args: {} }],
    [['data', 'list', '--extension', 'sticky-board', '--kind', 'board', '--archived', '--limit', '20', '--cursor', 'c_9'],
      { method: 'cate.data.list', args: { extension: 'sticky-board', kind: 'board', archived: true, limit: 20, cursor: 'c_9' } }],
    [['data', 'describe', 'sticky-board'], { method: 'cate.data.describe', args: { target: 'sticky-board' } }],
    [['data', 'show', 'Vendor renewal'], { method: 'cate.data.show', args: { item: 'Vendor renewal' } }],
    [['data', 'records', 'itm_7c2e19'], { method: 'cate.data.records', args: { item: 'itm_7c2e19' } }],
    [['data', 'records', 'itm_7c2e19', '--kind', 'note', '--where', 'tags~pricing', '--limit', '200', '--cursor', 'r_2'],
      { method: 'cate.data.records', args: { item: 'itm_7c2e19', kind: 'note', where: ['tags~pricing'], limit: 200, cursor: 'r_2' } }],
    [['data', 'records', '--extension', 'sticky-board', '--kind', 'note', '--where', 'created>=2026-11-05'],
      { method: 'cate.data.records', args: { extension: 'sticky-board', kind: 'note', where: ['created>=2026-11-05'] } }],
    [['data', 'read', 'itm_7c2e19', 'note_8b10e4'], { method: 'cate.data.read', args: { item: 'itm_7c2e19', record: 'note_8b10e4' } }],
    [['data', 'history', 'itm_7c2e19', '--record', 'note_8b10e4', '--since', '2026-11-12', '--limit', '4', '--cursor', 'h_0412'],
      { method: 'cate.data.history', args: { item: 'itm_7c2e19', record: 'note_8b10e4', since: '2026-11-12', limit: 4, cursor: 'h_0412' } }],
    [['data', 'join', 'Vendor renewal', '--narrative', 'I would like to add two clauses.'], { method: 'cate.data.join', args: { item: 'Vendor renewal', narrative: 'I would like to add two clauses.' } }],
    [['data', 'new', 'Client Tracker', 'Partner pilots', '--kind', 'pipeline', '--description', 'Pilots'],
      { method: 'cate.data.new', args: { extension: 'Client Tracker', name: 'Partner pilots', kind: 'pipeline', description: 'Pilots' } }],
    [['data', 'set', 'itm_7c2e19', '--name', 'Northwind renewal', '--description', '', '--setting', 'density=compact', '--setting', 'showDone=false'],
      { method: 'cate.data.set', args: { item: 'itm_7c2e19', name: 'Northwind renewal', description: '', settings: { density: 'compact', showDone: 'false' }, fromText: true } }],
    [['data', 'add', 'itm_7c2e19', 'note', '--set', 'color=pink', '--set', 'x=604', '--set', 'done=true', '--set', 'tags=pricing,legal', '--set', 'due=2026-03-01', '--set', 'group=group_77f3d1', '--body', 'Clause 9.2 renews for 24 months, not 12'],
      { method: 'cate.data.add', args: { item: 'itm_7c2e19', kind: 'note', set: { color: 'pink', x: '604', done: 'true', tags: 'pricing,legal', due: '2026-03-01', group: 'group_77f3d1' }, fromText: true, body: 'Clause 9.2 renews for 24 months, not 12' } }],
    [['data', 'add', 'itm_7c2e19', 'note', '--body', '--not an option'], { method: 'cate.data.add', args: { item: 'itm_7c2e19', kind: 'note', body: '--not an option' } }],
    [['data', 'edit', 'itm_7c2e19', 'note_8b10e4', '--set', 'color=pink', '--set', 'title=a=b', '--set', 'note=', '--unset', 'group', '--unset', 'tags'],
      { method: 'cate.data.edit', args: { item: 'itm_7c2e19', record: 'note_8b10e4', set: { color: 'pink', title: 'a=b', note: '' }, fromText: true, unset: ['group', 'tags'] } }],
    [['data', 'edit', 'itm_7c2e19', 'note_8b10e4', '--unset', 'group'], { method: 'cate.data.edit', args: { item: 'itm_7c2e19', record: 'note_8b10e4', unset: ['group'] } }],
    [['data', 'remove', 'itm_7c2e19', 'group_77f3d1'], { method: 'cate.data.remove', args: { item: 'itm_7c2e19', record: 'group_77f3d1' } }],
    [['data', 'attach', 'itm_7c2e19', 'note_3fa2c1', '~/Desktop/pricing-sheet.png', '--field', 'image'], { method: 'cate.data.attach', args: { item: 'itm_7c2e19', record: 'note_3fa2c1', file: '~/Desktop/pricing-sheet.png', field: 'image' } }],
    [['data', 'detach', 'itm_7c2e19', 'note_3fa2c1', 'pricing-sheet.png'], { method: 'cate.data.detach', args: { item: 'itm_7c2e19', record: 'note_3fa2c1', attachment: 'pricing-sheet.png' } }],
    [['data', 'archive', 'Conference follow-ups'], { method: 'cate.data.archive', args: { item: 'Conference follow-ups' } }],
    [['data', 'restore', 'itm_88a1f3'], { method: 'cate.data.restore', args: { item: 'itm_88a1f3' } }],
    [['data', 'backups', 'itm_51d0aa'], { method: 'cate.data.backups', args: { item: 'itm_51d0aa' } }],
    [['data', 'revert', 'itm_51d0aa', 'bk_0412a1'], { method: 'cate.data.revert', args: { item: 'itm_51d0aa', backup: 'bk_0412a1' } }],
  ] as const)('T-U-096: %j builds its host request', (argv, expected) => { expect(request([...argv])).toEqual(expected) })

  it.each(['=', '!=', '<', '<=', '>', '>=', '~'])('T-U-096: --where takes the %s operator, and several filters stay in order', (op) => {
    expect(request(['data', 'records', 'itm_7c2e19', '--where', `x${op}40`, '--where', 'color=blue']).args.where).toEqual([`x${op}40`, 'color=blue'])
  })

  it.each([
    [['data']], [['data', 'constructor']], [['data', 'uninstall', 'itm_7c2e19']], [['data', 'rm']], [['data', 'show']], [['data', 'show', 'a', 'b']], [['data', 'show', '   ']],
    [['data', 'list', '--bogus']], [['data', 'list', '--limit', 'ten']], [['data', 'list', '--limit', '0']], [['data', 'list', '--limit', '1.5']],
    [['data', 'list', '--limit', '5', '--limit', '6']], [['data', 'list', '--cursor']], [['data', 'list', '--archived', '--archived']],
    [['data', 'records']], [['data', 'records', '--extension', 'sticky-board']], [['data', 'records', '--kind', 'note']],
    [['data', 'records', 'itm_7c2e19', '--extension', 'sticky-board', '--kind', 'note']],
    [['data', 'records', 'itm_7c2e19', '--where', 'pricing']], [['data', 'records', 'itm_7c2e19', '--where', '~pricing']], [['data', 'records', 'itm_7c2e19', '--where']],
    [['data', 'join', 'itm_7c2e19']], [['data', 'join', 'itm_7c2e19', '--narrative', '  ']],
    [['data', 'add', 'itm_7c2e19']], [['data', 'add', 'itm_7c2e19', 'note', '--set', 'color']], [['data', 'add', 'itm_7c2e19', 'note', '--set', '=pink']],
    [['data', 'add', 'itm_7c2e19', 'note', '--set', 'color=pink', '--set', 'color=blue']], [['data', 'add', 'itm_7c2e19', 'note', '--set']],
    [['data', 'add', 'itm_7c2e19', 'note', '--set', '-', '--set', 'color=pink']], [['data', 'add', 'itm_7c2e19', 'note', '--set', '-', '--body', '-']],
    [['data', 'add', 'itm_7c2e19', 'note', '--unset', 'group']], [['data', 'edit', 'itm_7c2e19', 'note_1', '--unset', ' ']],
    [['data', 'edit', 'itm_7c2e19', 'note_1', '--body', 'a', '--body', 'b']], [['data', 'set', 'itm_7c2e19', '--setting', 'density']],
    [['data', 'set', 'itm_7c2e19', '--set', 'color=pink']], [['data', 'show', 'itm_7c2e19', '--panel', 'p']],
  ])('T-U-096: %j is a usage error (exit 2) and nothing is sent', async (argv) => {
    expect(() => request(argv)).toThrow(UsageError)
    const fetch = vi.fn()
    expect(await run(argv, { fetch, env, stdout: vi.fn(), stderr: vi.fn(), readStdin: async () => '{}' })).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['delete', 'delete-item', 'destroy', 'purge', 'remove-item', 'rm-all'])('T-U-116: data %s is sent to the host, whose human-only refusal with the pointer to archive is printed with exit 1 (INV-01)', async (command) => {
    expect(request(['data', command, 'itm_7c2e19', '--force'])).toEqual({ method: `cate.data.${command}`, args: {} })
    const message = 'Only the user deletes an item, from its ⋯ menu. To put one away, use data archive <item>.'
    const fetch = respond({ ok: false, code: 'human-only', message })
    const stderr = vi.fn(); const stdout = vi.fn()
    expect(await run(['data', command, 'itm_7c2e19'], { fetch, env, stdout, stderr })).toBe(1)
    expect(sent(fetch)).toMatchObject({ method: `cate.data.${command}`, args: {} })
    expect(stderr.mock.calls.map(call => String(call[0]))).toEqual([`cooperate: cate.data.${command}: human-only: ${message}`])
    expect(stdout).not.toHaveBeenCalled()
  })

  it('T-U-116: data remove stays the record command, and --panel is still refused for a delete spelling', () => {
    expect(request(['data', 'remove', 'itm_7c2e19', 'note_1'])).toEqual({ method: 'cate.data.remove', args: { item: 'itm_7c2e19', record: 'note_1' } })
    expect(() => request(['data', 'delete', 'itm_7c2e19', '--panel', 'p'])).toThrow(UsageError)
  })

  it('T-U-096: --body - reads the record text from stdin', async () => {
    const fetch = respond({ record: { id: 'note_b7713c', kind: 'note', fields: {}, body: 'Line one\nLine two' } })
    expect(await run(['data', 'add', 'itm_7c2e19', 'note', '--set', 'color=pink', '--body', '-', '--json'], { fetch, env, stdout: vi.fn(), stderr: vi.fn(), readStdin: async () => 'Line one\nLine two\n' })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.data.add', args: { item: 'itm_7c2e19', kind: 'note', set: { color: 'pink' }, fromText: true, body: 'Line one\nLine two' } })
  })

  it('T-U-096: --set - reads every field as one JSON object from stdin, already typed', async () => {
    const fetch = respond({ record: { id: 'note_1', kind: 'note', fields: {} }, changed: ['x', 'tags'] })
    const stdout = vi.fn()
    expect(await run(['data', 'edit', 'itm_7c2e19', 'note_1', '--set', '-', '--unset', 'group', '--json'], { fetch, env, stdout, stderr: vi.fn(), readStdin: async () => '{ "x": 604, "done": true, "tags": ["pricing", "legal"], "title": "a, b = c" }' })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.data.edit', args: { item: 'itm_7c2e19', record: 'note_1', set: { x: 604, done: true, tags: ['pricing', 'legal'], title: 'a, b = c' }, unset: ['group'] } })
    expect(sent(fetch).args).not.toHaveProperty('fromText')
    expect(stdout).toHaveBeenCalledWith(JSON.stringify({ record: { id: 'note_1', kind: 'note', fields: {} }, changed: ['x', 'tags'] }))
  })

  it.each(['not json', '[1, 2]', 'null', '"text"', ''])('T-U-096: --set - with %j on stdin is a usage error (exit 2)', async (input) => {
    const fetch = vi.fn(); const stderr = vi.fn()
    expect(await run(['data', 'add', 'itm_7c2e19', 'note', '--set', '-'], { fetch, env, stdout: vi.fn(), stderr, readStdin: async () => input })).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledWith('cooperate: --set - expects a JSON object on stdin')
  })

  it('T-U-096: help prints the reference usage block plus backups and revert, with no delete', async () => {
    const stdout = vi.fn()
    expect(await run(['data', '--help'], { fetch: vi.fn(), env: {}, stdout, stderr: vi.fn() })).toBe(0)
    const help = String(stdout.mock.calls[0][0])
    for (const line of ['Usage: cooperate data <command> [args] [--json]', '  list [--extension e] [--kind k] [--archived] [--limit n] [--cursor c]', '  records --extension e --kind k [--where f<op>v]... [--limit n] [--cursor c]',
      '  edit <item> <record> [--set f=v]... [--unset f]... [--body text|-]', '  apply <item> -', '  archive <item> | restore <item>', '  backups <item>', '  revert <item> <backup>', 'an item you made. Only the user deletes an item.']) expect(help.split('\n')).toContain(line)
    expect(help).not.toMatch(/^\s+delete\b/m)
  })

  it('T-U-096: new from a terminal carries the terminal as its placement group', async () => {
    const fetch = respond({ item: { id: 'itm_d4e8f0', name: 'Partner pilots' } })
    await send('cate.data.new', { extension: 'client-tracker', name: 'Partner pilots' }, { fetch, env: { ...env, [ENV_NAMES.PANEL_ID]: 'term-1' }, timeout: 1000 })
    expect(sent(fetch).args).toEqual({ extension: 'client-tracker', name: 'Partner pilots', placementGroupId: 'term-1' })
  })

  it('T-U-098: board and map commands keep the form they had for no-actor and disabled', async () => {
    const exit = async (argv: string[], refusal: Record<string, unknown>) => {
      const stderr = vi.fn()
      return { code: await run(argv, { fetch: respond(refusal), env, stdout: vi.fn(), stderr }), stderr: stderr.mock.calls.map(call => String(call[0])) }
    }
    expect(await exit(['board', 'list'], { ok: false, code: 'no-actor', message: 'This terminal has no agent identity.' })).toEqual({ code: 3, stderr: ['This terminal has no agent identity.'] })
    expect(await exit(['map', 'list'], { ok: false, code: 'disabled', message: 'Agent control is off.' })).toEqual({ code: 4, stderr: ['cooperate: disabled: Agent control is off.'] })
  })

  it('T-U-098: no-actor exits 3, disabled exits 4, and every other refusal exits 1 naming the method, code and message', async () => {
    const exit = async (argv: string[], refusal: Record<string, unknown>) => {
      const stderr = vi.fn(); const stdout = vi.fn()
      const code = await run(argv, { fetch: respond(refusal), env, stdout, stderr })
      expect(stdout).not.toHaveBeenCalled()
      return { code, stderr: stderr.mock.calls.map(call => String(call[0])) }
    }
    expect(await exit(['data', 'list'], { ok: false, code: 'no-actor', message: 'This terminal has no agent identity.' })).toEqual({ code: 3, stderr: ['cooperate: cate.data.list: no-actor: This terminal has no agent identity.'] })
    expect(await exit(['data', 'add', 'itm_7c2e19', 'note', '--set', 'x=1'], { ok: false, code: 'disabled', message: 'Agent control is off.' })).toEqual({ code: 4, stderr: ['cooperate: cate.data.add: disabled: Agent control is off.'] })
    expect(await exit(['data', 'add', 'itm_7c2e19', 'note', '--set', 'color=purple'], { ok: false, code: 'field-invalid', field: 'color', reason: 'not-allowed', allowed: ['yellow', 'pink', 'blue', 'green'], message: 'color must be one of yellow, pink, blue, green' }))
      .toEqual({ code: 1, stderr: ['cooperate: cate.data.add: field-invalid: color must be one of yellow, pink, blue, green'] })
    expect(await exit(['data', 'edit', 'itm_7c2e19', 'note_1', '--set', 'color=pink'], { ok: false, code: 'not-in-control', message: 'Ask for control with data join.' }))
      .toEqual({ code: 1, stderr: ['cooperate: cate.data.edit: not-in-control: Ask for control with data join.'] })
    expect(await exit(['data', 'show', 'Vendor'], { ok: false, code: 'ambiguous-item', candidates: [{ id: 'itm_1' }, { id: 'itm_2' }], message: 'Vendor matches 2 items.' }))
      .toEqual({ code: 1, stderr: ['cooperate: cate.data.show: ambiguous-item: Vendor matches 2 items.'] })
    expect((await exit(['data', 'edit', 'itm_7c2e19', 'note_1', '--set', 'color=pink'], { ok: false, code: 'paused', message: 'This agent is paused.' })).code).toBe(1)
  })

  it('T-U-098: no connection exits 3 before anything is sent', async () => {
    const stderr = vi.fn(); const fetch = vi.fn()
    expect(await run(['data', 'list'], { fetch, env: {}, stdout: vi.fn(), stderr })).toBe(3)
    expect(fetch).not.toHaveBeenCalled()
    expect(await run(['data', 'list'], { fetch: vi.fn(async () => { throw new Error('ECONNREFUSED') }), env, stdout: vi.fn(), stderr })).toBe(3)
  })

  it('T-U-115: data apply <item> - reads a JSON array from stdin into ops', async () => {
    expect(request(['data', 'apply', 'itm_7c2e19', '-'])).toEqual({ method: 'cate.data.apply', args: { item: 'itm_7c2e19', ops: '-' } })
    const ops = [
      { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal', color: 'pink' } },
      { op: 'edit', record: 'note_3fa2c1', set: { group: '$g1', x: 436, y: 58 } },
      { op: 'remove', record: 'note_e5a001' },
    ]
    const result = { applied: 3, added: [{ ref: 'g1', id: 'group_c00e12', kind: 'group' }], edited: ['note_3fa2c1'], removed: ['note_e5a001'] }
    const fetch = respond(result); const stdout = vi.fn()
    expect(await run(['data', 'apply', 'itm_7c2e19', '-', '--json'], { fetch, env, stdout, stderr: vi.fn(), readStdin: async () => JSON.stringify(ops, null, 2) })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.data.apply', args: { item: 'itm_7c2e19', ops } })
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(result))
  })

  it('T-U-096: rows for reading ask the host for the names they use; --json asks for nothing and prints the host result as it is', async () => {
    const result = { removed: { id: 'group_77f3d1', kind: 'group' }, linkedFrom: 2 }
    const named = { ...result, labels: { item: 'Vendor renewal', linkedFrom: '2 notes' } }
    let fetch = respond(named); let stdout = vi.fn()
    expect(await run(['data', 'remove', 'itm_7c2e19', 'group_77f3d1'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.data.remove', args: { item: 'itm_7c2e19', record: 'group_77f3d1', withLabels: true } })
    expect(stdout).toHaveBeenCalledWith('Removed group_77f3d1 (group) from Vendor renewal. 2 notes linked to it now show no group.')
    fetch = respond(result); stdout = vi.fn()
    expect(await run(['data', 'remove', 'itm_7c2e19', 'group_77f3d1', '--json'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.data.remove', args: { item: 'itm_7c2e19', record: 'group_77f3d1' } })
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(result))
    // An older host that sends no names: the line is still whole, from the arguments.
    fetch = respond(result); stdout = vi.fn()
    expect(await run(['data', 'remove', 'Vendor renewal', 'group_77f3d1'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(stdout).toHaveBeenCalledWith('Removed group_77f3d1 (group) from Vendor renewal. 2 records linked to it now show no group.')
    // No other command family asks.
    fetch = respond({ boards: [] })
    await run(['board', 'list'], { fetch, env, stdout: vi.fn(), stderr: vi.fn() })
    expect(sent(fetch).args).not.toHaveProperty('withLabels')
  })

  it('T-U-068: cooperate extension asks the host for what its lines for a person use, and with --json asks for nothing and prints the reference\'s shape as it comes', async () => {
    // reload: the result names the extension by id; the line names it by name, from the labels.
    const reloaded = { extension: 'sticky-board', version: 5, reloaded: ['pnl_6f10ab', 'pnl_91cc02'] }
    let fetch = respond({ ...reloaded, labels: { name: 'Sticky Board' } }); let stdout = vi.fn()
    expect(await run(['extension', 'reload', 'sticky-board'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.extension.reload', args: { extension: 'sticky-board', withLabels: true } })
    expect(stdout).toHaveBeenCalledWith('Reloaded 2 open panels of Sticky Board (version 5).')
    fetch = respond(reloaded); stdout = vi.fn()
    expect(await run(['extension', 'reload', 'sticky-board', '--json'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch)).toEqual({ method: 'cate.extension.reload', args: { extension: 'sticky-board' } })
    expect(stdout).toHaveBeenCalledWith(JSON.stringify(reloaded))
    expect(Object.keys(JSON.parse(stdout.mock.calls[0]![0] as string))).toEqual(['extension', 'version', 'reloaded'])

    // add from a terminal: under Needs input, said from the labels; --json carries the reference's six keys.
    const pending = { status: 'pending', extension: { id: 'sticky-board', name: 'Sticky Board' }, installedVersion: null, newVersion: 1, moreAccess: [], requestId: 'int_a91c44' }
    fetch = respond({ ...pending, labels: { extension: { ...pending.extension, icon: 'note' }, accessEntries: [], needsInput: true } }); stdout = vi.fn()
    expect(await run(['extension', 'add', '/tmp/sticky-board'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch).args).toMatchObject({ withLabels: true })
    expect(stdout).toHaveBeenCalledWith('Waiting for the user: the request to install Sticky Board (version 1) is under Needs input.')
    fetch = respond(pending); stdout = vi.fn()
    expect(await run(['extension', 'add', '/tmp/sticky-board', '--json'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(sent(fetch).args).not.toHaveProperty('withLabels')
    expect(Object.keys(JSON.parse(stdout.mock.calls[0]![0] as string))).toEqual(['status', 'extension', 'installedVersion', 'newVersion', 'moreAccess', 'requestId'])

    // An older host that sends no labels: every line is still whole.
    fetch = respond(reloaded); stdout = vi.fn()
    expect(await run(['extension', 'reload', 'sticky-board'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(stdout).toHaveBeenCalledWith('Reloaded 2 open panels of sticky-board (version 5).')
  })

  it('reports a capped extension fit in both text and JSON output', async () => {
    const fitted = { status: 'fitted', capped: true }
    const result = { item: { id: 'itm_7c2e19', name: 'Vendor renewal' }, alreadyOpen: true, fit: fitted }
    const fetch = respond(result)
    const stdout = vi.fn()
    expect(await run(['extension', 'open', 'itm_7c2e19', '--fit'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(stdout).toHaveBeenCalledWith('Vendor renewal (itm_7c2e19) is already open. Fitted to the canvas size limit. Some content may still need scrolling.')
    expect(await run(['extension', 'open', 'itm_7c2e19', '--fit', '--json'], { fetch, env, stdout, stderr: vi.fn() })).toBe(0)
    expect(stdout).toHaveBeenLastCalledWith(JSON.stringify(result))
  })

  it.each(['[ { "op": "add" ', '{ "op": "add" }', '', 'null'])('T-U-115: data apply with %j on stdin is a usage error (exit 2)', async (input) => {
    const fetch = vi.fn(); const stderr = vi.fn()
    expect(await run(['data', 'apply', 'itm_7c2e19', '-'], { fetch, env, stdout: vi.fn(), stderr, readStdin: async () => input })).toBe(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(stderr).toHaveBeenCalledWith('cooperate: data apply expects a JSON array on stdin')
  })

  it.each([[['data', 'apply', 'itm_7c2e19']], [['data', 'apply', 'itm_7c2e19', 'ops.json']], [['data', 'apply', 'itm_7c2e19', '-', 'extra']], [['data', 'apply', 'itm_7c2e19', '-', '--set', 'x=1']]])(
    'T-U-115: %j is a usage error (exit 2) and stdin is never read', async (argv) => {
      const readStdin = vi.fn(async () => '[]')
      expect(await run(argv, { fetch: vi.fn(), env, stdout: vi.fn(), stderr: vi.fn(), readStdin })).toBe(2)
      expect(readStdin).not.toHaveBeenCalled()
    })
})

// Video Support Test Plan §4.5.4 (REQ-020): the `cooperate media` group.
describe('cooperate media (Video Support)', () => {
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }

  it('T-U-043 builds every media form with the right method and args', () => {
    expect(request(['media', 'open', 'rec/call.mp4'])).toEqual({ method: 'cate.media.open', args: { path: 'rec/call.mp4' } })
    expect(request(['media', 'open', 'rec/call.mp4', '--at', '14:32'])).toEqual({ method: 'cate.media.open', args: { path: 'rec/call.mp4', at: '14:32' } })
    expect(request(['media', 'play', 'rec/call.mp4'])).toEqual({ method: 'cate.media.control', args: { path: 'rec/call.mp4', action: 'play' } })
    expect(request(['media', 'pause', '--panel', 'doc-1'])).toEqual({ method: 'cate.media.control', args: { panelId: 'doc-1', action: 'pause' }, resolvePanel: 'panel' })
    expect(request(['media', 'seek', '4.5', 'rec/call.mp4'])).toEqual({ method: 'cate.media.control', args: { path: 'rec/call.mp4', action: 'seek', value: '4.5' } })
    expect(request(['media', 'seek', '0:01:30', '--panel', 'doc-1'])).toEqual({ method: 'cate.media.control', args: { panelId: 'doc-1', action: 'seek', value: '0:01:30' }, resolvePanel: 'panel' })
    expect(request(['media', 'speed', '2', 'rec/call.mp4'])).toEqual({ method: 'cate.media.control', args: { path: 'rec/call.mp4', action: 'speed', value: 2 } })
    expect(request(['media', 'play', 'rec/call.mp4', '--from', '1', '--to', '2'])).toEqual({ method: 'cate.media.playRange', args: { path: 'rec/call.mp4', from: '1', to: '2' } })
    expect(request(['media', 'play', 'rec/call.mp4', '--from', '1:00', '--to', '1:30', '--loop'])).toEqual({ method: 'cate.media.playRange', args: { path: 'rec/call.mp4', from: '1:00', to: '1:30', loop: true } })
    expect(request(['media', 'state', 'rec/call.mp4'])).toEqual({ method: 'cate.media.state', args: { path: 'rec/call.mp4' } })
    expect(request(['media', 'state', '--panel', 'doc-1', '--json'])).toEqual({ method: 'cate.media.state', args: { panelId: 'doc-1' }, resolvePanel: 'panel' })
    expect(request(['media', 'frame', 'rec/call.mp4', '--at', '14:32'])).toEqual({ method: 'cate.media.frame', args: { path: 'rec/call.mp4', at: '14:32' } })
    expect(request(['media', 'frame', 'rec/call.mp4', '--at', '1', '--at', '2', '--out', 'shots/'])).toEqual({ method: 'cate.media.frame', args: { path: 'rec/call.mp4', at: ['1', '2'], savePath: 'shots/' } })
    expect(request(['media', 'transcript', 'rec/call.mp4', '--query', 'export button', '--speaker', 'Sam', '--from', '0:10', '--to', '0:20', '--limit', '5'])).toEqual({
      method: 'cate.media.transcript', args: { path: 'rec/call.mp4', query: 'export button', speaker: 'Sam', from: '0:10', to: '0:20', limit: 5 },
    })
  })

  it('T-U-043 every command passes --transcript as transcriptPath', () => {
    for (const argv of [
      ['media', 'open', 'a.mp4'], ['media', 'play', 'a.mp4'], ['media', 'seek', '3', 'a.mp4'], ['media', 'state', 'a.mp4'],
      ['media', 'play', 'a.mp4', '--from', '1', '--to', '2'], ['media', 'frame', 'a.mp4', '--at', '1'], ['media', 'transcript', 'a.mp4'],
    ]) {
      expect(request([...argv, '--transcript', 'notes/call.vtt']).args.transcriptPath, argv.join(' ')).toBe('notes/call.vtt')
    }
  })

  it('T-U-044 missing arguments and unknown commands raise a UsageError carrying the media usage', () => {
    for (const argv of [
      ['media'], ['media', 'rewind', 'a.mp4'], ['media', 'open'], ['media', 'seek'], ['media', 'play'], ['media', 'state'],
      ['media', 'frame', 'a.mp4'], ['media', 'play', 'a.mp4', '--from', '1'], ['media', 'play', 'a.mp4', '--to', '2'],
      ['media', 'transcript', 'a.mp4', '--from', '1'], ['media', 'transcript', 'a.mp4', '--limit', '0'],
      ['media', 'open', 'a.mp4', '--panel', 'doc-1'], ['media', 'state', 'a.mp4', '--panel', 'doc-1'],
      ['media', 'open', 'a.mp4', '--bogus', '1'], ['media', 'open', 'a.mp4', '--at'], ['media', 'state', 'a.mp4', 'b.mp4'],
      ['media', 'seek', '1', 'a.mp4', '--at', '2'], ['media', 'open', 'a.mp4', '--at', '1', '--at', '2'],
    ]) {
      let error: unknown
      try { request(argv) } catch (e) { error = e }
      expect(error, argv.join(' ')).toBeInstanceOf(UsageError)
      expect((error as Error).message, argv.join(' ')).toContain('cooperate media open <path> [--at <time>]')
    }
  })

  it('T-U-044 cooperate media --help lists every form', async () => {
    const out: string[] = []
    expect(await run(['media', '--help'], { fetch: vi.fn(), env: {}, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    const help = out.join('\n')
    for (const form of ['media open <path>', 'media play|pause', 'media seek <time>', 'media speed <rate>', '--from <time> --to <time> [--loop]', 'media state', 'media frame <path> --at <time>', 'media transcript <path>', '--transcript <file>']) {
      expect(help).toContain(form)
    }
    const top: string[] = []
    await run(['--help'], { fetch: vi.fn(), env: {}, stdout: line => top.push(line), stderr: vi.fn() })
    expect(top.join('\n')).toContain('cooperate media ')
  })

  it('T-U-043 human output shows time labels and one cue per line', () => {
    expect(formatHuman('cate.media.state', { path: '/ws/rec/colors.mp4', open: true, timeLabel: '0:04', durationLabel: '0:06', playing: true, speed: 2, range: null, transcript: null }))
      .toBe('colors.mp4 · 0:04 / 0:06 · playing · 2×')
    expect(formatHuman('cate.media.open', { panelId: 'doc-1', created: true, state: { path: '/ws/a.mp4', open: true, timeLabel: '0:00', durationLabel: '0:06', playing: false } }))
      .toBe('a.mp4 · 0:00 / 0:06 · paused\nopened panel doc-1')
    expect(formatHuman('cate.media.state', { path: '/ws/a.mp4', open: false, durationLabel: '1:49:30', transcript: null }))
      .toBe('a.mp4 · 1:49:30 · not open')
    expect(formatHuman('cate.media.transcript', { cues: [{ start: 12, speaker: 'Matt Genovese', text: 'Hi, Dana!' }, { start: 3725, text: 'No speaker here' }] }))
      .toBe('[0:00:12] Matt Genovese: Hi, Dana!\n[1:02:05] No speaker here')
    // Checkpoint B (REQ-016): more pages, search hits, and no transcript.
    expect(formatHuman('cate.media.transcript', { cues: [{ start: 3, startLabel: '0:03', text: 'a' }], nextCursor: '200' }))
      .toBe('[0:03] a\nmore: --cursor 200')
    expect(formatHuman('cate.media.transcript', { transcriptPath: '/ws/c.vtt', hits: [{ startLabel: '0:03', speakers: ['Sam', 'Dana'], snippet: 'the  export\nbutton', firstLine: 16 }, { startLabel: '1:00', speakers: [], snippet: 'x' }] }))
      .toBe('[0:03] Sam, Dana · the export button (line 16)\n[1:00] x')
    expect(formatHuman('cate.media.transcript', { transcriptPath: '/ws/c.vtt', hits: [] })).toBe('(no matches)')
    expect(formatHuman('cate.media.transcript', { transcriptPath: '/ws/c.vtt', hits: [{ startLabel: '0:05', speakers: ['Sam'], snippet: ' … a deadline ' }] })).toBe('[0:05] Sam · … a deadline')
    expect(formatHuman('cate.media.transcript', { transcriptPath: null, candidates: [{ path: '/ws/rec/notes.md', reason: 'failed-coverage' }] }))
      .toBe('no transcript found\n  notes.md: failed-coverage')
    expect(request(['media', 'transcript', 'rec/call.mp4', '--cursor', '200'])).toEqual({ method: 'cate.media.transcript', args: { path: 'rec/call.mp4', cursor: '200' } })
    expect(() => request(['media', 'transcript', 'rec/call.mp4', '--cursor', 'x'])).toThrow(/invalid <cursor>/)
    expect(() => request(['media', 'state', 'rec/call.mp4', '--cursor', '2'])).toThrow(/--cursor is not valid/)
    // Frames (REQ-023 AC5): one line per saved frame, then any that failed.
    expect(formatHuman('cate.media.frame', { frames: [{ timeLabel: '0:02', path: '/ws/.cooperate/frames/cli/colors 0-00-02.png' }], failed: [{ requested: 9, error: 'seeked-timeout' }], transcriptPath: null }))
      .toBe('[0:02] /ws/.cooperate/frames/cli/colors 0-00-02.png\n9s: seeked-timeout')
  })
})

// PPTX Presentations Test Plan §4.2.1 (REQ-004 AC5) and §4.3.2 (REQ-014 AC3): the `cooperate pptx` group.
describe('cooperate pptx (PPTX Presentations)', () => {
  const env = { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }
  const respond = (result: unknown) => vi.fn(async () => new Response(JSON.stringify({ result })))
  const request = (argv: string[]) => { const parsed = parseCli(argv); return buildRequest(parsed.positionals, parsed.flags) }

  it('T-U-020 builds outline, render and pdf requests', () => {
    expect(request(['pptx', 'outline', 'decks/a.pptx'])).toEqual({ method: 'cate.pptx.outline', args: { path: 'decks/a.pptx' } })
    expect(request(['pptx', 'outline', 'decks/a.pdf', '--cursor', '20'])).toEqual({ method: 'cate.pptx.outline', args: { path: 'decks/a.pdf', cursor: '20' } })
    expect(request(['pptx', 'render', 'a.pptx', '--slide', '2', '--slide', '4', '--out', 'shots'])).toEqual({ method: 'cate.pptx.render', args: { path: 'a.pptx', slides: [2, 4], out: 'shots' } })
    expect(request(['pptx', 'pdf', 'a.pptx'])).toEqual({ method: 'cate.pptx.pdf', args: { path: 'a.pptx' } })
    expect(request(['pptx', 'pdf', 'a.pptx', '--out', 'x.pdf', '--hidden', '--no-open'])).toEqual({ method: 'cate.pptx.pdf', args: { path: 'a.pptx', out: 'x.pdf', hidden: true, open: false } })
  })

  it('T-U-020 run sends the script file\'s text', () => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'pptx-'))
    const script = path.join(dir, 'edit.ts')
    fs.writeFileSync(script, 'export default ({ deck }) => {}')
    expect(request(['pptx', 'run', 'new.pptx', script, '--from', 'Brand/T.potx', '--keep-slides'])).toEqual({
      method: 'cate.pptx.run', args: { path: 'new.pptx', script: 'export default ({ deck }) => {}', from: 'Brand/T.potx', keepSlides: true },
    })
  })

  it('T-U-020 missing or wrong arguments raise a UsageError carrying the pptx usage', () => {
    for (const argv of [
      ['pptx'], ['pptx', 'show', 'a.pptx'], ['pptx', 'outline'], ['pptx', 'render', 'a.pptx'], ['pptx', 'render', 'a.pptx', '--slide', 'x'],
      ['pptx', 'run', 'a.pptx'], ['pptx', 'run', 'a.pptx', '/no/such/script.ts'], ['pptx', 'outline', 'a.pptx', '--hidden'],
      ['pptx', 'pdf', 'a.pptx', '--out'], ['pptx', 'outline', 'a.pptx', 'b.pptx'], ['pptx', 'outline', 'a.pptx', '--panel', 'p1'],
    ]) {
      let error: unknown
      try { request(argv) } catch (e) { error = e }
      expect(error, argv.join(' ')).toBeInstanceOf(UsageError)
      expect((error as Error).message, argv.join(' ')).toContain('cooperate pptx run <deck.pptx> <script.ts>')
    }
  })

  it('T-U-020 a refusal prints its code and reason and exits non-zero', async () => {
    const stderr = vi.fn(); const stdout = vi.fn()
    const fetch = respond({ ok: false, code: 'pptx/open-in-powerpoint', message: 'a.pptx is open in PowerPoint' })
    expect(await run(['pptx', 'outline', 'a.pptx'], { fetch, env, stdout, stderr })).not.toBe(0)
    expect(String(stderr.mock.calls[0]?.[0])).toContain('pptx/open-in-powerpoint: a.pptx is open in PowerPoint')
  })

  it('T-U-072 cooperate editor open on a deck prints the use-pdf error and exits non-zero', async () => {
    const stderr = vi.fn(); const stdout = vi.fn()
    const fetch = respond({ error: 'pptx/use-pdf: open a deck by saving it as a PDF with pptx_pdf (cooperate pptx pdf)' })
    expect(await run(['editor', 'open', 'deck.pptx'], { fetch, env, stdout, stderr })).not.toBe(0)
    expect(String(stderr.mock.calls[0]?.[0])).toContain('pptx/use-pdf')
    expect(stdout).not.toHaveBeenCalled()
  })

  it('cooperate pptx --help lists every form', async () => {
    const out: string[] = []
    expect(await run(['pptx', '--help'], { fetch: vi.fn(), env: {}, stdout: line => out.push(line), stderr: vi.fn() })).toBe(0)
    for (const form of ['pptx outline <deck.pptx|deck.pdf>', 'pptx run <deck.pptx> <script.ts>', 'pptx render <deck.pptx> --slide <n>', 'pptx pdf <deck.pptx>']) expect(out.join('\n')).toContain(form)
  })
})

describe('the command name in help and errors comes from the registry', () => {
  const SUBCOMMANDS = ['map', 'board', 'artifact', 'data', 'extension', 'show', 'ask', 'media', 'pptx', 'notify', 'browser', 'agent', 'coding-agent', 'panel', 'search', 'context', 'editor', 'terminal', 'workspace', 'lock']
  const OLD_COMMAND = new RegExp(`\\b${BRAND.pinned.cliCommand}\\b(?![.-])`, 'g')

  async function output(module: { run: typeof run }, argv: string[]): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
    const stdout: string[] = []
    const stderr: string[] = []
    const code = await module.run(argv, { fetch: vi.fn(), env: {}, stdout: line => stdout.push(line), stderr: line => stderr.push(line) })
    return { code, stdout, stderr }
  }

  async function withSwappedCli<T>(body: (swapped: typeof import('./workspaceCli')) => Promise<T>): Promise<T> {
    vi.resetModules()
    vi.doMock('../shared/brand', () => swappedBrandModule())
    try {
      return await body(await import('./workspaceCli'))
    } finally {
      vi.doUnmock('../shared/brand')
      vi.resetModules()
    }
  }

  it('T-U-20.1.12 under the registry swap every --help block names the configured command where the real one names the old', async () => {
    await withSwappedCli(async swapped => {
      for (const argv of [['--help'], ...SUBCOMMANDS.map(sub => [sub, '--help'])]) {
        const real = (await output({ run }, argv)).stdout.join('\n')
        const help = (await output(swapped, argv)).stdout.join('\n')
        expect(help, argv.join(' ')).toBe(real.replace(OLD_COMMAND, 'zzcmd'))
        expect(help, argv.join(' ')).not.toMatch(OLD_COMMAND)
        const lines = help.split('\n')
        // Every usage line starts with the command: `Usage: zzcmd …` or `Usage:` then `  zzcmd …` lines.
        if (lines[0] === 'Usage:') {
          const block = lines.slice(1, lines.findIndex((line, index) => index > 0 && !line.startsWith('  ')))
          for (const line of block.filter(line => !line.startsWith('    ') && !line.startsWith('   ['))) expect(line, argv.join(' ')).toMatch(/^ {2}zzcmd /)
        } else {
          expect(lines[0], argv.join(' ')).toMatch(/^Usage: zzcmd /)
        }
      }
    })
  })

  it('T-U-20.1.12 under the registry swap a usage error prints zzcmd: … and points to zzcmd --help', async () => {
    await withSwappedCli(async swapped => {
      expect(await output(swapped, ['no-such-command'])).toEqual({
        code: 2, stdout: [], stderr: ['zzcmd: unknown command: no-such-command', "Try 'zzcmd --help' for usage."],
      })
      const pptx = await output(swapped, ['pptx'])
      expect(pptx.code).toBe(2)
      expect(pptx.stderr[0]).toMatch(/^zzcmd: missing <pptx command>\nUsage:\n {2}zzcmd pptx outline /)
      expect(pptx.stderr.join('\n')).not.toMatch(OLD_COMMAND)
      expect(await output(swapped, ['--version'])).toEqual({ code: 0, stdout: [`zzcmd cli ${CLI_VERSION}`], stderr: [] })
      const bare = await output(swapped, [])
      expect(bare.code).toBe(2)
      expect(bare.stderr[0]).toMatch(/^Usage:\n {2}zzcmd browser /)
    })
  })

  it('T-U-20.1.12 with the real registry the help and errors name the old command, unchanged', async () => {
    expect((await output({ run }, ['--help'])).stdout[0]).toMatch(new RegExp(`^Usage:\\n {2}${BRAND.pinned.cliCommand} browser `))
    expect((await output({ run }, ['no-such-command'])).stderr).toEqual([
      `${BRAND.pinned.cliCommand}: unknown command: no-such-command`, `Try '${BRAND.pinned.cliCommand} --help' for usage.`,
    ])
  })
})

describe('External tools CLI', () => {
  function fixture(reply: unknown, input = '', leading = '') {
    const stdout = vi.fn()
    const stderr = vi.fn()
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(leading + JSON.stringify({ result: reply })))
    const env = { [ENV_NAMES.API]: 'http://127.0.0.1:4001', [ENV_NAMES.TOKEN]: 'fixture' }
    const execute = (...argv: string[]) => run(['tool', ...argv], { fetch, stdout, stderr, env, readStdin: async () => input })
    const request = () => JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    return { execute, request, stdout, stderr }
  }

  it('T-U-21b.1.01 lists, describes and sends JSON or newline-delimited JSON from stdin', async () => {
    const list = fixture({ tools: [] })
    await expect(list.execute('list', '--json')).resolves.toBe(0)
    expect(list.request()).toMatchObject({ method: 'cate.tools.list', args: {} })

    const describe = fixture({ id: 'demo', status: 'connected', name: 'Demo', actions: [] })
    await expect(describe.execute('describe', 'demo')).resolves.toBe(0)
    expect(describe.request()).toMatchObject({ method: 'cate.tools.describe', args: { tool: 'demo' } })

    const call = fixture({ result: 'echo' }, '{"count":1}')
    await expect(call.execute('call', 'demo', 'echo', '--json', '-')).resolves.toBe(0)
    expect(call.request()).toMatchObject({ method: 'cate.tools.call', args: { tool: 'demo', action: 'echo', args: { count: 1 } } })

    const batch = fixture({ results: [{ result: 'one' }, { result: 'two' }] }, '{"id":1}\n{"id":2}\n')
    await expect(batch.execute('call-many', 'demo', 'echo', '--jsonl', '-')).resolves.toBe(0)
    expect(batch.request()).toMatchObject({ method: 'cate.tools.callMany', args: { tool: 'demo', action: 'echo', items: [{ id: 1 }, { id: 2 }] } })
    expect(batch.stdout.mock.calls).toEqual([['{"result":"one"}'], ['{"result":"two"}']])
  })

  it.each([
    ['DECLINED: Sample refused 1 call: not allowed by you.', 2, 'Sample refused 1 call: not allowed by you.', true],
    ['REFUSED_OFF: The action is off.', 2, 'REFUSED_OFF: The action is off.', false],
    ['TOOL_FAILED: Sample did not respond.', 1, 'TOOL_FAILED: Sample did not respond.', false],
    ['cli-tools-read-disabled', 2, 'cli-tools-read-disabled', false],
    ['cli-tools-control-disabled', 2, 'cli-tools-control-disabled', false],
    ['cli-disabled', 2, 'cli-disabled', false],
  ])('T-U-21b.1.02 reports %s as a failure or refusal', async (error, code, reason, waits) => {
    const cli = fixture({ error }, '', waits ? ' \t' : ' ')
    await expect(cli.execute('call', 'sample', 'read', '--json', '{}')).resolves.toBe(code)
    expect(cli.stdout).not.toHaveBeenCalled()
    expect(cli.stderr.mock.calls).toEqual(waits ? [[`Waiting for approval in ${BRAND.name}…`], [reason]] : [[reason]])
  })
})

it('T-U-115 types named flags from the installed action and reads markdown on the caller side', async () => {
  const fields = Object.fromEntries(Object.entries({flag:'yesno',file:'file',body:'markdown',other:'markdown',amount:'number',tags:'list',id:'record',date:'date',status:'choice'}).map(([name,type]) => [name,{type,...(type==='list'?{of:'text'}:{})}]))
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({result:{ok:true,result:{edit:{inputs:fields}}}})))
    .mockResolvedValueOnce(new Response(JSON.stringify({result:{ok:true,action:'edit',changed:[]}})))
  const deps = {env:{[ENV_NAMES.API]:'http://localhost', [ENV_NAMES.TOKEN]:'secret'},fetch,cwd:__dirname,stdout:vi.fn(),stderr:vi.fn(),readStdin:async ()=>'typed'}
  expect(await run(['crm','edit','--item','People','--no-flag','--file','draft.txt','--body','-','--other','@workspaceCli.test.ts','--amount','5','--tags','a,b','--tags','c','--id','123','--date','2026-01-02','--status','done','--wait','1'], deps)).toBe(0)
  const body = JSON.parse(String(fetch.mock.calls[1][1].body))
  expect(body).toMatchObject({method:'cate.extension.call',args:{item:'People',waitMs:1000,input:{flag:false,file:path.join(__dirname,'draft.txt'),body:'typed',other:fs.readFileSync(__filename,'utf8'),amount:5,tags:['a,b','c'],id:'123',date:'2026-01-02',status:'done'}}})
})

it('T-U-117 prints action envelopes and preserves usage, failure, unexpected and disabled exit codes',async () => {
  for (const [code, exit] of [['invalid-input',2],['source-missing',1],['unexpected',3],['disabled',4]] as const) {
    const result = {ok:false,code,message:'Message',details:{}}
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({result})))
    const deps = {env:{[ENV_NAMES.API]:'http://localhost',[ENV_NAMES.TOKEN]:'token'},fetch,stdout:vi.fn(),stderr:vi.fn()}
    expect(await run(['crm','edit','--input','{}','--json'],deps)).toBe(exit)
    expect(deps.stderr).toHaveBeenCalledWith(`${BRAND.pinned.cliCommand}: crm.edit: ${code}: Message`)
    expect(deps.stdout).toHaveBeenCalledWith(JSON.stringify(result))
  }
})

it('T-U-112 short action, refresh and undo requests preserve their target and built-in groups retain dispatch', () => {
  const request = (args: string[]) => {const parsed=parseCli(args);return buildRequest(parsed.positionals,parsed.flags)}
  expect(request(['crm','add-contact','--input','{"name":"Jane"}'])).toEqual({method:'cate.extension.call',args:{extension:'crm',action:'add-contact',input:{name:'Jane'}}})
  expect(request(['crm','undo','ch_1'])).toEqual({method:'cate.extension.call',args:{extension:'crm',action:'undo',input:{change:'ch_1'}}})
  expect(request(['crm','refresh','--item','Clients'])).toEqual({method:'cate.extension.call',args:{extension:'crm',action:'refresh',item:'Clients'}})
  expect(request(['data','list']).method).toBe('cate.data.list')
  expect(()=>request(['data','add-contact'])).toThrow(UsageError)
})

it('T-U-115 reads an object with --input @file from the CLI cwd and T-U-117 prints the short summary',async () => {
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({result:{ok:true,action:'refresh',changed:[]}})))
  const deps={env:{[ENV_NAMES.API]:'http://localhost',[ENV_NAMES.TOKEN]:'test'},fetch,stdout:vi.fn(),stderr:vi.fn(),cwd:path.resolve(__dirname,'../..')}
  expect(await run(['crm','refresh','--input','@package.json'],deps)).toBe(0)
  const body=JSON.parse(fetch.mock.calls[0][1].body)
  expect(body.args.input).toEqual(JSON.parse(fs.readFileSync(path.join(deps.cwd,'package.json'),'utf8')))
  expect(deps.stdout).toHaveBeenCalledWith('Refreshed.')
  const offline={...deps,fetch:vi.fn().mockRejectedValue(new TypeError('network unavailable'))}
  expect(await run(['crm','refresh'],offline)).toBe(3)
})

it('T-U-117 prints a bounded plain list summary and preserves the complete JSON result', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `person-${i}`, fields: { name: `Person ${i}` } }))
  const envelope = { ok: true, action: 'list-contacts', result: rows, changed: [] }
  const stdout = vi.fn()
  const deps = { fetch: vi.fn(async () => new Response(JSON.stringify({ result: envelope }))), env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'test' }, stdout, stderr: vi.fn() }
  expect(await run(['crm', 'list-contacts'], deps)).toBe(0)
  expect(stdout).toHaveBeenLastCalledWith('list-contacts: 20 results')
  expect(await run(['crm', 'list-contacts', '--json'], deps)).toBe(0)
  expect(JSON.parse(stdout.mock.lastCall![0])).toEqual(envelope)
})

it.each([['crm', 'list'], ['extension', 'call', 'crm', 'list']])('T-U-117 returns the actionable error envelope for malformed local input to %s', async (...command) => {
  const deps = { env: {}, stdout: vi.fn(), stderr: vi.fn(), fetch: vi.fn() }
  expect(await run([...command, '--input', '{not json}', '--json'], deps)).toBe(2)
  const message = '--input needs a JSON object.'
  expect(deps.stderr).toHaveBeenCalledWith(`${BRAND.pinned.cliCommand}: crm.list: invalid-input: ${message}`)
  expect(JSON.parse(deps.stdout.mock.lastCall![0])).toEqual({ ok: false, code: 'invalid-input', message, details: {} })
  expect(deps.fetch).not.toHaveBeenCalled()
})

it('T-U-117 gives a named unexpected error and exit 3 when the action has no connection', async () => {
  const deps = { env: {}, stdout: vi.fn(), stderr: vi.fn(), fetch: vi.fn() }
  expect(await run(['crm', 'list', '--json'], deps)).toBe(3)
  const refusal = JSON.parse(deps.stdout.mock.lastCall![0])
  expect(refusal).toEqual({ ok: false, code: 'unexpected', message: expect.any(String), details: {} })
  expect(deps.stderr).toHaveBeenCalledWith(`${BRAND.pinned.cliCommand}: crm.list: unexpected: ${refusal.message.replace(/\s*[\r\n]+\s*/g, ' ')}`)
  expect(deps.stderr.mock.lastCall![0]).not.toMatch(/[\r\n]/)
  expect(deps.fetch).not.toHaveBeenCalled()
})

it('T-U-115 treats panel as an extension input for both action call spellings', () => {
  for (const args of [['crm', 'select'], ['extension', 'call', 'crm', 'select']]) {
    const parsed = parseCli([...args, '--panel', 'North'])
    expect(buildRequest(parsed.positionals, parsed.flags)).toEqual({
      method: 'cate.extension.call', args: { extension: 'crm', action: 'select', cliFlags: { panel: ['North'] } },
    })
  }
})

it('prints the held source on stderr before the action response is complete', async () => {
  let finish!: () => void
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    finish = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ result: { ok:true, action:'add-contact', changed:['people:a'] } }))); controller.close() }
  } })
  const deps = { env: { [ENV_NAMES.API]: 'http://localhost', [ENV_NAMES.TOKEN]: 'test' },
    fetch: vi.fn().mockResolvedValue(new Response(body, { headers: { 'x-cooperate-waiting-for': encodeURIComponent('Customers & leads.xlsx') } })), stdout: vi.fn(), stderr: vi.fn() }
  const pending = run(['crm','add-contact','--item','Suppliers','--json'],deps)
  await vi.waitFor(() => expect(deps.stderr).toHaveBeenCalledWith('Waiting for Customers & leads.xlsx…'))
  expect(deps.stdout).not.toHaveBeenCalled()
  finish()
  expect(await pending).toBe(0)
  expect(deps.stdout).toHaveBeenCalledOnce()
})

it('T-U-116 missing and suggested sources, pending install approval and an untested connector report their code without prompting',async()=>{
  const cases=[
    ['source-missing',"CRM can't find contacts.xlsx. Locate it in CRM."],
    ['source-missing','Confirm the suggested source in Data sources…'],
    ['approval-required','Approve the pending install.'],
    ['connector-untested','Run its examples before writing.'],
  ]
  for (const [code,message] of cases){
    const refusal={ok:false,code,message,details:{}}
    const deps={env:{[ENV_NAMES.API]:'http://localhost',[ENV_NAMES.TOKEN]:'token'},
      fetch:vi.fn().mockResolvedValue(new Response(JSON.stringify({result:refusal}))),readStdin:vi.fn(),stdout:vi.fn(),stderr:vi.fn()}
    expect(await run(['crm','add-contact','--input','{}','--json'],deps)).toBe(1)
    expect(deps.readStdin).not.toHaveBeenCalled()
    expect(deps.fetch).toHaveBeenCalledOnce()
    expect(deps.stdout).toHaveBeenCalledWith(JSON.stringify(refusal))
    expect(deps.stderr).toHaveBeenCalledWith(`${BRAND.pinned.cliCommand}: crm.add-contact: ${code}: ${message}`)
  }
})

it('T-U-114 dispatches the long help forms, including a built-in name, and attaches the required options to an action',()=>{
  const request=(args:string[])=>{const parsed=parseCli(args);return buildRequest(parsed.positionals,parsed.flags)}
  expect(request(['extension','describe','map','--action','mark'])).toEqual({method:'cate.extension.describe',args:{extension:'map',action:'mark'}})
  expect(request(['extension','call','map','mark','--dry-run','--limit','120','--cursor','c_50','--jsonl','-'])).toEqual({method:'cate.extension.call',args:{extension:'map',action:'mark',dryRun:true,limit:120,cursor:'c_50',jsonlFile:'-'}})
  expect(()=>request(['crm','add','--jsonl','-','--name','Someone'])).toThrow('Use --jsonl')
})
it('T-U-114 a built-in added later wins over an installed extension of that name; the long form still reaches it and --help says so beside it',async()=>{
  const request=(args:string[])=>{const parsed=parseCli(args);return buildRequest(parsed.positionals,parsed.flags)}
  expect(request(['map','list']).method).not.toBe('cate.extension.call')
  expect(request(['extension','call','map','mark'])).toEqual({method:'cate.extension.call',args:{extension:'map',action:'mark'}})
  expect(request(['extension','undo','map','ch_1'])).toMatchObject({method:'cate.extension.call',args:{extension:'map',action:'undo',input:{change:'ch_1'}}})
  expect(request(['extension','refresh','map','--item','Clients'])).toMatchObject({method:'cate.extension.call',args:{extension:'map',action:'refresh',item:'Clients'}})
  const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({result:{extensions:[{id:'map',whenToUse:'Plan the route.'},{id:'crm',whenToUse:'Track clients.'}]}})))
  const deps={env:{[ENV_NAMES.API]:'http://localhost',[ENV_NAMES.TOKEN]:'test'},fetch,stdout:vi.fn(),stderr:vi.fn()}
  expect(await run(['--help'],deps)).toBe(0)
  const help=String(deps.stdout.mock.lastCall?.[0])
  const said=cliText('actionHelp.builtInName',{command:`${BRAND.pinned.cliCommand} extension call map <action>`})
  expect(help).toContain('  map  Plan the route.'+said)
  expect(help).toContain('  crm  Track clients.\n')
  expect(help).not.toContain('  crm  Track clients.'+said)
})
it('T-U-118 ends action usage refusals with its own help command',async()=>{
  const deps={env:{},stdout:vi.fn(),stderr:vi.fn(),fetch:vi.fn()}
  expect(await run(['crm','add-contact','--input','bad'],deps)).toBe(2)
  expect(deps.stderr.mock.lastCall?.[0]).toBe('Run `cooperate crm add-contact --help`.')
})

describe('a top-level command that is neither built in nor an installed extension', () => {
  /** A workspace that answers each method with its result, or fails the request when the result is an Error. */
  const connected = (results: Record<string, unknown>) => {
    const fetch = vi.fn(async (_url: string, init: { body: string }) => {
      const result = results[JSON.parse(init.body).method]
      if (result instanceof Error) throw result
      return new Response(JSON.stringify({ result }))
    })
    return { env: { [ENV_NAMES.API]: 'http://localhost', [ENV_NAMES.TOKEN]: 'token' }, fetch: fetch as unknown as typeof globalThis.fetch, calls: fetch, stdout: vi.fn(), stderr: vi.fn() }
  }
  const methods = (deps: ReturnType<typeof connected>) => deps.calls.mock.calls.map(([, init]) => JSON.parse(init.body).method)
  const installed = { extensions: [{ id: 'crm', name: 'Client Tracker', whenToUse: 'Clients.' }] }
  const notInstalled = { ok: false, code: 'not-found', message: 'This extension is not installed.', details: {} }
  const unknown = (name: string) => [`${BRAND.pinned.cliCommand}: unknown command: ${name}`, `Run \`${BRAND.pinned.cliCommand} extension list\` to see the installed extensions.`]

  it('a typo of a built-in is an unknown command with the command that lists extensions, whatever its arguments and options', async () => {
    for (const command of [['brwoser', 'open', 'https://example.com'], ['brwoser', 'open', '--panel', 'pnl_1'], ['brwoser', 'tabs'], ['brwoser', 'open', '--input', '{"url":"x"}']]) {
      const deps = connected({ 'cate.extension.call': notInstalled, 'cate.extension.describeActions': notInstalled, 'cate.extension.list': installed })
      expect(await run(command, deps), command.join(' ')).toBe(2)
      expect(deps.stderr.mock.calls.map(call => call[0]), command.join(' ')).toEqual(unknown('brwoser'))
      expect(deps.stdout).not.toHaveBeenCalled()
      expect(methods(deps).at(-1)).toBe('cate.extension.list')
    }
  })

  it('its help is an unknown command too', async () => {
    const deps = connected({ 'cate.extension.describe': { ok: false, code: 'no-such-extension', message: 'There is no installed extension "brwoser"' }, 'cate.extension.list': installed })
    expect(await run(['brwoser'], deps)).toBe(2)
    expect(deps.stderr.mock.calls.map(call => call[0])).toEqual(unknown('brwoser'))
  })

  it('an installed extension keeps its own refusal for an action it does not have, by id or by name', async () => {
    const noAction = { ok: false, code: 'not-found', message: 'There is no such action: frobnicate', details: {} }
    for (const extensions of [installed, { extensions: [{ id: 'client-tracker', name: 'CRM', whenToUse: 'Clients.' }] }]) {
      const deps = connected({ 'cate.extension.call': noAction, 'cate.extension.list': extensions })
      expect(await run(['crm', 'frobnicate'], deps)).toBe(1)
      expect(deps.stderr.mock.calls.map(call => call[0])).toEqual([`${BRAND.pinned.cliCommand}: crm.frobnicate: not-found: There is no such action: frobnicate`])
    }
  })

  it('when the installed extensions cannot be listed, or there is no connection, the error is shown as it came', async () => {
    const deps = connected({ 'cate.extension.call': notInstalled, 'cate.extension.list': new TypeError('network unavailable') })
    expect(await run(['brwoser', 'open'], deps)).toBe(1)
    expect(deps.stderr.mock.calls.map(call => call[0])).toEqual([`${BRAND.pinned.cliCommand}: brwoser.open: not-found: This extension is not installed.`])
    const offline = { env: {}, fetch: vi.fn(), stdout: vi.fn(), stderr: vi.fn() }
    expect(await run(['brwoser', 'open', 'https://example.com'], offline)).toBe(2)
    expect(offline.stderr).toHaveBeenCalledWith(`${BRAND.pinned.cliCommand}: brwoser.open: invalid-input: Unexpected argument https://example.com.`)
    expect(offline.fetch).not.toHaveBeenCalled()
  })
})


it('T-U-24.1.43 sends a flag note including an empty one, and rejects oversize notes before transport', async () => {
  const stdout = vi.fn()
  const stderr = vi.fn()
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ result: { ok: true, message: 'Synthetic flag saved' } })))
  const deps = { fetch, stdout, stderr, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'fixture-token' } }
  for (const note of ['', 'Synthetic flag', 'X'.repeat(60_000)]) {
    expect(await run(['flag', note], deps)).toBe(0)
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({ method: 'journal.flag', args: { note } })
  }
  expect(await run(['flag', 'X'.repeat(60_001)], deps)).not.toBe(0)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining(cliText('errors.flagTooLong')))
  expect(await run(['--help'], { ...deps, env: {} })).toBe(0)
  expect(stdout.mock.calls.flat().join('\n')).toContain('flag "<note>"')
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('T-U-24.1.43 prints the host\'s refusal of a flag as its own message on standard error and exits 1', async () => {
  for (const [code, message] of [
    ['unavailable', cliText('errors.flagUnavailable')],
    ['capture-off', cliText('errors.flagOff')],
    ['failed', cliText('errors.flagFailed')],
  ] as const) {
    const stdout = vi.fn()
    const stderr = vi.fn()
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ result: { ok: false, code, message } })))
    const deps = { fetch, stdout, stderr, env: { [ENV_NAMES.API]: 'http://127.0.0.1:1', [ENV_NAMES.TOKEN]: 'fixture-token' } }
    expect(await run(['flag', 'Synthetic flag'], deps)).toBe(1)
    expect(stderr.mock.calls.map(call => call[0])).toEqual([`${BRAND.pinned.cliCommand}: ${message}`])
    expect(stdout).not.toHaveBeenCalled()
  }
  expect(cliText('errors.flagUnavailable')).toBe("Couldn't flag this moment. The journal folder isn't available. Choose a folder in Global Settings › Advanced › Optimization capture.")
})
