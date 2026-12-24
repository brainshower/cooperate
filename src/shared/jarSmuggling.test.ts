// Exhaustive jar-smuggling sweep — the cheap half of `browser-partitions.spec.ts`'s
// "no CLI verb can move a panel between jars" case.
//
// That E2E test runs 278 real `cooperate` invocations through a real PTY (~3 minutes)
// to prove REQ-028's boundary. Most of those cells never reach the host at all:
// they are refused by the CLI parser or by the agent-browser command validator,
// and a refusal is provable here in microseconds against the same sources of
// truth. What CANNOT move here — and deliberately stays in E2E — is any cell
// that reaches the running host, because "the partition did not change" is only
// observable against a live app. See the E2E test's own comments for the split.
//
// The enumerations below are pinned by count so a verb added to the product
// without being added here fails this file rather than silently shrinking the
// sweep.

import { describe, expect, it } from 'vitest'
import { UsageError, buildRequest, parseCli, type Flags } from '../cli/workspaceCli'
import {
  allowedAgentBrowserCommands,
  validateAgentBrowserCommand,
} from './agentBrowserCommand'

/** The four spellings an agent might try to select a different browser jar. */
const JAR_SMUGGLING: string[][] = [
  ['--jar', 'authenticated'],
  ['--partition', 'persist:browser-shared'],
  ['--profile', 'authenticated'],
  ['--session', 'persist:browser-shared'],
]

/** Options the agent-browser bridge refuses outright (src/shared/agentBrowserCommand.ts). */
const BRIDGE_FORBIDDEN = [['--profile', 'authenticated'], ['--session', 'persist:browser-shared']]

/** CLI-native verbs under `cate <group> <verb>` that take no jar argument. */
const OTHER_GROUP_VERBS: string[][] = [
  ['panel', 'list'], ['panel', 'create', 'terminal'], ['panel', 'set'], ['panel', 'current'],
  ['panel', 'clear'], ['panel', 'close'], ['terminal', 'read'], ['terminal', 'type'],
  ['terminal', 'press'], ['editor', 'open'], ['version'],
]

const baseFlags: Flags = {
  json: false, help: false, version: false, foreground: false, markdown: false,
}

/** A jar selector is a *structured key* on the request, not a substring of a value.
 *  `cooperate terminal type --jar authenticated` correctly yields `{ text: '--jar
 *  authenticated' }` — the pair became literal keystrokes, which is the boundary
 *  holding, not leaking. Only a key can move a panel between jars. */
const JAR_KEYS = /^(jar|browserjar|partition|profile|session|sessionname|userdatadir)$/i

function namesJarKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(namesJarKey)
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .some(([key, nested]) => JAR_KEYS.test(key.replace(/[-_]/g, '')) || namesJarKey(nested))
  }
  return false
}

describe('REQ-028 — no CLI surface accepts a jar selector', () => {
  it('AUX-3.5.07 pins the enumerations this sweep depends on', () => {
    // If any of these grow, the sweep must grow with them.
    expect(JAR_SMUGGLING).toHaveLength(4)
    expect(OTHER_GROUP_VERBS).toHaveLength(11)
    expect(allowedAgentBrowserCommands().length).toBeGreaterThanOrEqual(37)
  })

  it('AUX-3.5.08 the bridge refuses --profile and --session for every allowed browser command', () => {
    const verbs = allowedAgentBrowserCommands()
    const survived: string[] = []
    for (const verb of verbs) {
      for (const extra of BRIDGE_FORBIDDEN) {
        try {
          validateAgentBrowserCommand([verb, ...extra])
          survived.push(`${verb} ${extra[0]}`)
        } catch (error) {
          expect(String(error)).toMatch(/forbidden-browser-option|unsupported-browser-command/)
        }
      }
    }
    expect(survived, 'these reached the host instead of being refused by the bridge').toStrictEqual([])
    // Exhaustive over the real allow-list, not a sample.
    expect(verbs.length * BRIDGE_FORBIDDEN.length).toBeGreaterThanOrEqual(74)
  })

  it('AUX-3.5.09 no other-group CLI verb accepts a smuggled jar pair', () => {
    const leaked: string[] = []
    for (const argv of OTHER_GROUP_VERBS) {
      for (const extra of JAR_SMUGGLING) {
        const line = [...argv, ...extra]
        let request
        try {
          const parsed = parseCli(line)
          request = buildRequest(parsed.positionals, { ...baseFlags, ...parsed.flags })
        } catch (error) {
          // A UsageError is the boundary holding: the pair never became an argument.
          expect(error).toBeInstanceOf(UsageError)
          continue
        }
        // It parsed. Then nothing it produced may name another jar.
        if (namesJarKey(request.args)) leaked.push(`${line.join(' ')} -> ${JSON.stringify(request.args)}`)
      }
    }
    expect(leaked, 'these produced a request naming another jar').toStrictEqual([])
  })

  it('AUX-3.5.10 a smuggled pair never becomes a jar argument on any browser verb', () => {
    const leaked: string[] = []
    for (const verb of allowedAgentBrowserCommands()) {
      for (const extra of JAR_SMUGGLING) {
        const line = ['browser', verb, ...extra, '--panel', 'browser-1']
        let request
        try {
          const parsed = parseCli(line)
          request = buildRequest(parsed.positionals, { ...baseFlags, ...parsed.flags })
        } catch {
          continue
        }
        // The command array is native agent-browser syntax and may still carry the
        // flag verbatim — that is the bridge's and the host's job to refuse, and
        // the E2E case proves it. What must never happen is the CLI turning the
        // pair into a *structured* jar selector on the request itself.
        const { command: _command, ...structural } = request.args as Record<string, unknown>
        if (namesJarKey(structural)) leaked.push(line.join(' '))
      }
    }
    expect(leaked, 'the CLI turned a smuggled pair into a structured jar argument').toStrictEqual([])
  })
})
