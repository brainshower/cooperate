import { expect, test } from 'vitest'
import { summarizeAgentError } from './agentErrorSummary'

test('reads the message and status out of a provider error body', () => {
  const raw = '400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.251 does not support this model; version 2.1.280 or newer is required.","details":{"error_code":"claude_code_version_too_old"}},"request_id":"req_011"}'
  expect(summarizeAgentError(raw)).toStrictEqual({ summary: 'Claude Code 2.1.251 does not support this model; version 2.1.280 or newer is required.', status: '400' })
})
test('accepts a top-level message, a string error, and a body with no status', () => {
  expect(summarizeAgentError('500 {"message":"upstream down"}')).toStrictEqual({ summary: 'upstream down', status: '500' })
  expect(summarizeAgentError('403 {"code":"loopback-only","error":"plaintext requests are accepted only from loopback"}')).toStrictEqual({ summary: 'plaintext requests are accepted only from loopback', status: '403' })
  expect(summarizeAgentError('{"error":{"message":"no status"}}')).toStrictEqual({ summary: 'no status', status: undefined })
})
test('falls back to the first non-empty line', () => {
  expect(summarizeAgentError('Send failed. Please try again.')).toStrictEqual({ summary: 'Send failed. Please try again.' })
  expect(summarizeAgentError('\nAgent process exited (code 1).\nstack line')).toStrictEqual({ summary: 'Agent process exited (code 1).' })
  expect(summarizeAgentError('400 {"error":{"message":')).toStrictEqual({ summary: '400 {"error":{"message":' })
  expect(summarizeAgentError('500 {"trace":"upstream-7731"}')).toStrictEqual({ summary: '500 {"trace":"upstream-7731"}' })
  expect(summarizeAgentError('')).toStrictEqual({ summary: '' })
})
