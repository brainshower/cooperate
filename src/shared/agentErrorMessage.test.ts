import { BRAND } from './brand'
import { describe, expect, it } from 'vitest'
import { AGENT_ERROR_CODES, AgentFailure, agentErrorCode, agentErrorMessage, agentErrorText, agentFailure, failureOf } from './agentErrorMessage'
import { messageText } from './i18n'
import { tagErrors } from './i18n/messageError'
import { isLoopbackAddress, modelServerAddress, unreachablePlace } from './modelServerPlace'

describe('agentErrorMessage', () => {
  it('hides extension paths and runtime diagnostics', () => {
    const raw =
      'Agent process exited (code 1). Error: Failed to load extension ' +
      '"/Users/anton/Dev/repo/.cooperate/agent/extensions/cooperate-orchestrator/index.ts": ' +
      'Extension runtime not initialized. Action methods cannot be called during extension loading.'

    const message = agentErrorMessage(raw)

    expect(message).toBe(
      `${BRAND.name} couldn't load its agent tools. Restart ${BRAND.name} and start a new chat.`,
    )
    expect(message).not.toContain('/Users/')
    expect(message).not.toContain('Extension runtime')
  })

  it('maps common provider failures to actionable copy', () => {
    expect(agentErrorMessage('HTTP 429 rate_limit_exceeded')).toContain('rate-limiting')
    expect(agentErrorMessage('model not supported')).toContain('Choose another model')
    expect(agentErrorMessage('connect ECONNREFUSED 127.0.0.1')).toContain('Check your connection')
  })

  it('recognizes the unrecoverable tool-call failure without treating unrelated tool errors as the same failure', () => {
    const raw = 'Model output contains an unrecoverable tool call. Previously delivered tool calls must not be executed again on retry.'
    expect(agentErrorCode(raw)).toBe('unrecoverableToolCall')
    expect(agentErrorText('unrecoverableToolCall')).toContain('may already have run')
    expect(agentErrorCode('Tool call failed: permission denied')).toBe('generic')
  })

  it('never echoes an unknown raw failure', () => {
    expect(agentErrorMessage('secret internal stack and /private/path')).toBe(
      'The agent ran into a problem. Try again.',
    )
  })
})

describe('agentErrorMessage codes', () => {
  it('passes through copy that is already bounded, recognised by its code', () => {
    for (const code of AGENT_ERROR_CODES) {
      expect(agentErrorMessage(agentFailure(code))).toBe(agentErrorText(code))
      expect(agentErrorMessage(new AgentFailure(code))).toBe(agentErrorText(code))
    }
    expect(agentErrorMessage(new AgentFailure('couldNotStart'))).toBe(
      'The agent could not start. Try again.',
    )
  })

  it('does not recognise bounded copy by its wording', () => {
    expect(agentErrorMessage('The agent could not start. Try again.')).toBe('The agent ran into a problem. Try again.')
  })

  it('does not pass through text that merely starts like bounded copy', () => {
    expect(agentErrorMessage('The agent leaked /private/path')).toBe(
      'The agent ran into a problem. Try again.',
    )
  })

  it('uses the fallback code when nothing matches', () => {
    expect(agentErrorMessage('boom', 'startFailedNewChat')).toBe(
      `${BRAND.name} couldn't start the agent. Start a new chat and try again.`,
    )
    expect(agentErrorMessage('', 'startFailedResend')).toBe(
      `${BRAND.name} couldn't start the agent. Try sending your message again.`,
    )
  })
})

describe('failures the agent host reports', () => {
  it('keeps the English wording as the message and words the display from the resource', () => {
    const exit = new AgentFailure('processExited', { code: 1, detail: 'TypeError: x is undefined' })
    expect(exit.message).toBe('Agent process exited (code 1).\nTypeError: x is undefined')
    expect(messageText(exit.ref)).toBe(exit.message)
    expect(exit.info).toStrictEqual({ code: 'processExited', messageRef: { key: 'agent:errors.processExitedWithDetail', params: { code: 1, detail: 'TypeError: x is undefined' } } })
    expect(new AgentFailure('processExited', { code: 7 }).message).toBe('Agent process exited (code 7).')
    expect(new AgentFailure('piExited', { code: 9, detail: 'killed' }).message).toBe("The agent's process exited (code 9):\nkilled")
    expect(new AgentFailure('piExited', { code: 9 }).message).toBe("The agent's process exited (code 9)")
    expect(new AgentFailure('processEnded').message).toBe('Process ended')
    expect(new AgentFailure('agentError').message).toBe('agent error')
    expect(new AgentFailure('modelGone', { provider: 'faux', model: 'gone' }).message).toBe('Model faux/gone is no longer available. Choose another model.')
    expect(new AgentFailure('piTimeout', { command: 'get_state' }).message).toBe('Timeout waiting for response to get_state')
    expect(new AgentFailure('noSession', { panelId: 'p1' }).message).toBe("This chat's agent session is gone.")
  })

  it('classifies a process exit by its code, and by what the process printed', () => {
    expect(agentErrorMessage(new AgentFailure('piExited', { code: 1 }))).toBe(agentErrorText('stopped'))
    expect(agentErrorMessage(new AgentFailure('processExited', { code: 1, detail: 'HTTP 401' }))).toBe(agentErrorText('stopped'))
    expect(agentErrorMessage(new AgentFailure('piExitedDuringStartup'))).toBe(agentErrorText('stopped'))
    expect(agentErrorMessage(new AgentFailure('processExited', { code: 1, detail: 'Failed to load extension "/x.ts"' }))).toBe(agentErrorText('toolsLoadFailed'))
    // Other host failures have no bounded class of their own.
    // A gone model reads as the model-unavailable card (Always-On Server Fixes REQ-006 AC5), not the fallback.
    expect(agentErrorMessage(new AgentFailure('modelGone', { provider: 'a', model: 'b' }), 'startFailedNewChat')).toBe(agentErrorText('modelUnavailable'))
    // The wording alone no longer selects a class.
    expect(agentErrorMessage('pi process exited (code 1)')).toBe(agentErrorText('generic'))
  })

  it('reads the code from a result, and from a rejected invoke', async () => {
    expect(failureOf({ ok: false, error: 'x', code: 'modelGone', messageRef: { key: 'agent:errors.modelGone', params: { provider: 'a', model: 'b' } } })?.code).toBe('modelGone')
    expect(failureOf({ ok: false, error: 'name taken', code: 'name-taken' })).toBeUndefined()
    expect(failureOf(new Error('boom'))).toBeUndefined()
    const rejected = await tagErrors(async () => { throw new AgentFailure('piExited', { code: 1, detail: 'killed' }) })().catch((error: Error) => error)
    // What the window receives: Electron's wrapper around the tagged English.
    const arrived = new Error(`Error invoking remote method 'coding:prompt': Error: ${(rejected as Error).message}`)
    expect(failureOf(arrived)).toStrictEqual({ code: 'piExited', messageRef: { key: 'agent:errors.piExitedWithDetail', params: { code: 1, detail: 'killed' } } })
    expect(agentErrorMessage(arrived)).toBe(agentErrorText('stopped'))
  })
})

// Signal provenance is part of ASSUMPTION-06, not a claim that every provider
// exposes a distinct plan-limit body. Sources are inspected on 2026-11-07.
const limitSignals = [
  { provider: 'Anthropic', method: 'api_key', signal: 'Your credit balance is too low to access the Anthropic API.', expected: 'planLimit', source: 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers (credit exhaustion); Pi passes the SDK error message through.' },
  { provider: 'Claude', method: 'oauth', signal: 'HTTP 429 {"error":{"type":"rate_limit_error","message":"This request would exceed your account’s rate limit."}}', expected: 'rateLimited', source: "can't tell apart (ASSUMPTION-06): pi-ai/dist/api/anthropic-messages.js calls onResponse only on success; Q-32." },
  { provider: 'Anthropic', method: 'api_key', signal: 'HTTP 429 {"error":{"type":"rate_limit_error"}}', expected: 'rateLimited', source: 'Same Anthropic transport; a plain rate_limit_error does not prove exhaustion.' },
  { provider: 'OpenAI', method: 'api_key', signal: 'HTTP 429 {"error":{"code":"insufficient_quota"}}', expected: 'planLimit', source: 'pi-ai/dist/utils/retry.js:14 and https://developers.openai.com/api/docs/guides/error-codes' },
  { provider: 'ChatGPT', method: 'oauth', signal: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~15 min.', expected: 'planLimit', source: 'pi-ai/dist/api/openai-codex-responses.js:1233–1239 formats the usage_limit_reached response.' },
  { provider: 'GitHub Copilot', method: 'oauth', signal: 'HTTP 402 {"error":{"message":"You have exceeded your monthly quota","code":"quota_exceeded"}}', expected: 'planLimit', source: 'Observed Copilot SDK trace in https://github.com/microsoft/vscode/issues/334997 (2026-09-07); a first-person trace, not an invented body or a guarantee for every Copilot limit.' },
  { provider: 'GitHub Copilot', method: 'oauth', signal: "You've hit a rate limit", expected: 'rateLimited', source: "https://docs.github.com/en/copilot/how-tos/troubleshoot-copilot/troubleshoot-common-issues#error-youve-hit-a-rate-limit — plain rate-limit wording does not prove plan exhaustion." },
  { provider: 'Groq', method: 'api_key', signal: 'HTTP 429 Too Many Requests', expected: 'rateLimited', source: 'https://console.groq.com/docs/rate-limits#handling-rate-limits — daily and short-term limits share 429; no separate quota body verified (ASSUMPTION-06).' },
] as const
it.each(limitSignals)('phase17 T-U-048 $provider $method $expected: $source', ({ signal, expected }) => {
  expect(agentErrorCode(signal)).toBe(expected)
  expect(agentErrorCode('HTTP 429 Too many requests')).toBe('rateLimited')
})

it.each([
  'Your available balance is too low', 'out of budget', 'quota exceeded',
  'Monthly usage limit reached', 'GoUsageLimitError', 'FreeUsageLimitError',
  'HTTP 402 Payment Required', 'status 402',
])('phase17 T-U-048 recognizes the Pi terminal exhaustion signal %s', signal => {
  // pi-ai/dist/utils/retry.js:4–18; an explicit HTTP/status 402 means the plan's limit.
  expect(agentErrorCode(signal)).toBe('planLimit')
})
it.each([
  'The plan mode tool hit its iteration limit',
  'Tool exited with code 402', 'Model generated 402 tokens',
  'billing details required', 'HTTP 4020 unexpected response',
])('phase17 T-U-048 does not infer a plan limit from unrelated text: %s', signal => {
  expect(agentErrorCode(signal)).toBe('generic')
})

describe('REQ-014 a model server that can\'t be reached', () => {
  it('T-U-23.1.29 "Connection error." classifies as unreachable; existing classes unchanged', () => {
    // The OpenAI SDK's wording when nothing answers at the address.
    expect(agentErrorCode('Connection error.')).toBe('providerUnreachable')
    expect(agentErrorCode('Connection error')).toBe('providerUnreachable')
    // Classified, so never the unknown-reason copy.
    expect(agentErrorMessage('Connection error.')).toBe(agentErrorText('providerUnreachable'))
    // Every earlier class reads as before, including ones that mention a connection.
    for (const [message, code] of [
      ['HTTP 401 unauthorized', 'authFailed'],
      ['HTTP 429 insufficient_quota', 'planLimit'],
      ['HTTP 429 rate_limit_exceeded', 'rateLimited'],
      ['model not supported', 'modelUnavailable'],
      ['maximum context length exceeded', 'contextLimit'],
      ['connect ECONNREFUSED 127.0.0.1:443', 'providerUnreachable'],
      ['fetch failed', 'providerUnreachable'],
      ['Failed to load extension "x"', 'toolsLoadFailed'],
      ['403 "plaintext requests are accepted only from loopback"', 'generic'],
      ['The connection error was logged; see details', 'generic'],
      ['secret internal stack', 'generic'],
    ] as const) expect(agentErrorCode(message), message).toBe(code)

    // Where it happened, for a remote workspace: the address without /v1; the provider's name when unknown.
    expect(modelServerAddress('http://127.0.0.1:8000/v1')).toBe('http://127.0.0.1:8000')
    expect(modelServerAddress('http://192.168.1.20:8000/v1/')).toBe('http://192.168.1.20:8000')
    expect(modelServerAddress('https://llm.example.test/api/v1')).toBe('https://llm.example.test/api')
    expect(modelServerAddress('http://localhost:11434')).toBe('http://localhost:11434')
    for (const loopback of ['http://127.0.0.1:8000', 'http://localhost:1234', 'http://[::1]:8000']) expect(isLoopbackAddress(loopback), loopback).toBe(true)
    for (const other of ['http://192.168.1.20:8000', 'https://llm.example.test', 'Anthropic']) expect(isLoopbackAddress(other), other).toBe(false)
    const modelServers = [{ id: 'custom-openai-lab', baseUrl: 'http://127.0.0.1:8000/v1' }]
    expect(unreachablePlace('Connection error.', { server: 'me@build-box', provider: 'custom-openai-lab', modelServers })).toStrictEqual({ server: 'me@build-box', address: 'http://127.0.0.1:8000' })
    expect(unreachablePlace('Connection error.', { server: 'me@build-box', provider: 'anthropic', modelServers })).toStrictEqual({ server: 'me@build-box' })
    // A model server that answers with an error isn't "unreachable".
    expect(unreachablePlace('HTTP 401 unauthorized', { server: 'me@build-box', provider: 'custom-openai-lab', modelServers })).toBeUndefined()
  })
})

describe('REQ-014 any model-server address the server can\'t reach', () => {
  const server = 'me@home-mac'
  const modelServers = [
    { id: 'custom-openai-home', baseUrl: 'http://192.168.1.20:8000/v1' },
    { id: 'custom-openai-named', baseUrl: 'https://llm.example.test/api/v1/' },
    { id: 'custom-openai-loop', baseUrl: 'http://127.0.0.1:8000/v1' },
  ]
  const networkFailures = [
    'Request timed out.',
    'Request timed out',
    'Connection error.',
    'connect ECONNREFUSED 192.168.1.20:8000',
    'connect EHOSTUNREACH 192.168.1.20:8000',
    'connect ENETUNREACH 192.168.1.20:8000',
    'read ECONNRESET',
    'getaddrinfo EAI_AGAIN llm.example.test',
    'getaddrinfo ENOTFOUND llm.example.test',
    'connect ETIMEDOUT 192.168.1.20:8000',
    'Connection refused',
  ]

  it.each(networkFailures)('T-U-23.2.14 "%s" names the server and the address for every known address', failure => {
    expect(agentErrorCode(failure)).toBe('providerUnreachable')
    // Never the unknown-reason copy (AC3).
    expect(agentErrorMessage(failure)).toBe(agentErrorText('providerUnreachable'))
    expect(unreachablePlace(failure, { server, provider: 'custom-openai-home', modelServers })).toStrictEqual({ server, address: 'http://192.168.1.20:8000' })
    expect(unreachablePlace(failure, { server, provider: 'custom-openai-named', modelServers })).toStrictEqual({ server, address: 'https://llm.example.test/api' })
    expect(unreachablePlace(failure, { server, provider: 'custom-openai-loop', modelServers })).toStrictEqual({ server, address: 'http://127.0.0.1:8000' })
  })

  it('T-U-23.2.14 a model server that answered, or a timeout that is not a request\'s, is not "couldn\'t reach"', () => {
    for (const answered of ['HTTP 401 unauthorized', 'HTTP 429 rate_limit_exceeded', 'model not supported']) {
      expect(unreachablePlace(answered, { server, provider: 'custom-openai-home', modelServers }), answered).toBeUndefined()
    }
    for (const other of ['The tool request timed out after 30s', 'Timeout waiting for response to prompt']) {
      expect(agentErrorCode(other), other).toBe('generic')
    }
  })

  it('T-U-23.2.14 an unreachable provider with no known address still names the server', () => {
    expect(unreachablePlace('Request timed out.', { server, provider: 'anthropic', modelServers })).toStrictEqual({ server })
  })
})
