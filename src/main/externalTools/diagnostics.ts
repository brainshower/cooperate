import { randomUUID } from 'node:crypto'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { englishT, type MessageRef } from '../../shared/i18n'
import type { ToolFailureDiagnostic, ToolRecord } from '../../shared/externalTools/types'
import log from '../logger'
import { OAuthRefreshHttpError } from './oauth'

type CallToolResult = Awaited<ReturnType<Client['callTool']>>

const networkCodes = new Set([
  'EACCES', 'EAI_AGAIN', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENOENT', 'ENOTFOUND', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
])
const providerCodes = new Set([
  'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'NOT_FOUND', 'PERMISSION_DENIED', 'UNAUTHENTICATED',
  'RESOURCE_EXHAUSTED', 'DEADLINE_EXCEEDED', 'INTERNAL', 'UNAVAILABLE',
  'access_denied', 'admin_policy_enforced', 'invalid_client', 'invalid_grant', 'invalid_request',
  'invalid_scope', 'invalid_token', 'insufficient_scope', 'unauthorized_client', 'temporarily_unavailable',
])

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function allowed(value: unknown, codes: ReadonlySet<string>): string | undefined {
  return typeof value === 'string' && codes.has(value) ? value : undefined
}

function providerCode(value: unknown): string | undefined {
  const data = fields(value)
  const nested = fields(data.error)
  return allowed(data.status ?? nested.status ?? data.code ?? nested.code ?? data.error, providerCodes)
}

function jsonProviderCode(text: string): string | undefined {
  if (text.length > 16_384 || !text.trimStart().startsWith('{')) return
  try { return providerCode(JSON.parse(text)) } catch { return undefined }
}

function classify(error: unknown, result?: CallToolResult): Omit<ToolFailureDiagnostic, 'reference' | 'stage'> {
  if (result) {
    const text = Array.isArray(result.content) ? fields(result.content.find(item => fields(item).type === 'text')).text : undefined
    const code = providerCode(result.structuredContent) ?? (typeof text === 'string' ? jsonProviderCode(text) : undefined)
    return { kind: 'tool', ...(code && { providerCode: code }) }
  }
  if (error instanceof StreamableHTTPError) {
    if (error.code === -1 && error.message.startsWith('Streamable HTTP error: Unexpected content type:')) return { kind: 'response' }
    const prefix = 'Streamable HTTP error: Error POSTing to endpoint: '
    const code = error.message.startsWith(prefix) ? jsonProviderCode(error.message.slice(prefix.length)) : undefined
    return { kind: 'http', ...(typeof error.code === 'number' && error.code >= 100 && error.code <= 599 && { httpStatus: error.code }),
      ...(code && { providerCode: code }) }
  }
  if (error instanceof McpError) {
    if (error.code === ErrorCode.ConnectionClosed && error.message === `MCP error ${ErrorCode.ConnectionClosed}: Connection closed`) {
      return { kind: 'network', mcpCode: error.code }
    }
    const responseFailure = /^MCP error -?\d+: (?:Structured content does not match the tool's output schema:|Failed to validate structured content:|Tool .+ has an output schema but did not return structured content$)/.test(error.message)
    const code = providerCode(error.data)
    return { kind: error.code === ErrorCode.RequestTimeout ? 'timeout' : responseFailure ? 'response' : 'protocol',
      mcpCode: error.code, ...(code && { providerCode: code }) }
  }
  if (error instanceof OAuthError) {
    const code = allowed(error.errorCode, providerCodes)
    return { kind: 'protocol', ...(code && { providerCode: code }) }
  }
  if (error instanceof OAuthRefreshHttpError) {
    const code = error.cause instanceof OAuthError ? allowed(error.cause.errorCode, providerCodes) : undefined
    return { kind: 'http', httpStatus: error.status, ...(code && { providerCode: code }) }
  }
  const { name, code, cause } = fields(error)
  const networkCode = allowed(code, networkCodes) ?? allowed(fields(cause).code, networkCodes)
  if (name === 'TimeoutError') return { kind: 'timeout' }
  if (networkCode) return { kind: 'network', networkCode }
  if (name === 'ZodError' || error instanceof SyntaxError) return { kind: 'response' }
  return { kind: 'unknown' }
}

export function recordToolFailure(
  tool: ToolRecord, stage: ToolFailureDiagnostic['stage'], error: unknown, credentials: readonly string[],
  action?: string, result?: CallToolResult,
): ToolFailureDiagnostic {
  const diagnostic: ToolFailureDiagnostic = { reference: randomUUID(), stage, ...classify(error, result) }
  const identifier = (value: string | undefined) => value && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value) &&
    !credentials.some(secret => secret && value.includes(secret)) ? value : undefined
  log.warn(englishT('externalTools:diagnostic.failure'), { toolId: identifier(tool.id), action: identifier(action), transport: tool.kind, ...diagnostic })
  return diagnostic
}

export function diagnosticReason(diagnostic: ToolFailureDiagnostic): MessageRef {
  if (diagnostic.kind === 'http' && diagnostic.httpStatus !== undefined) {
    return { key: 'externalTools:health.httpFailure' }
  }
  if (diagnostic.kind === 'response') return { key: 'externalTools:health.responseFailure' }
  if (diagnostic.kind === 'protocol') return { key: 'externalTools:health.protocolFailure' }
  if (diagnostic.kind === 'timeout') return { key: 'externalTools:health.timeout' }
  return { key: 'externalTools:health.operationFailure' }
}
