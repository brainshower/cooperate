import type { ToolFailureDiagnostic, ToolRecord } from '../../shared/externalTools/types'
import { createJournalRedactor } from './redact'
import { exceptionRecord } from './errorRecord'
import type { JournalInput } from './envelope'

const phase = { initialize: 'connect', refresh: 'refresh', discover: 'list', resources: 'resources', call: 'call' } as const

export function parseMcpDiagnostic(value: unknown): ToolFailureDiagnostic | undefined {
  if (!value || typeof value !== 'object') return
  const { stage, kind, reference, httpStatus, mcpCode, networkCode, providerCode } = value as Record<string, unknown>
  if (typeof stage !== 'string' || !Object.hasOwn(phase, stage) ||
      typeof kind !== 'string' || !['http', 'protocol', 'network', 'response', 'tool', 'timeout', 'unknown'].includes(kind) ||
      typeof reference !== 'string' || !/^[A-Za-z0-9_-]{4,64}$/.test(reference)) return
  return {
    stage: stage as ToolFailureDiagnostic['stage'], kind: kind as ToolFailureDiagnostic['kind'], reference,
    ...(typeof httpStatus === 'number' && Number.isInteger(httpStatus) && { httpStatus }),
    ...(typeof mcpCode === 'number' && Number.isInteger(mcpCode) && { mcpCode }),
    ...(typeof networkCode === 'string' && { networkCode }),
    ...(typeof providerCode === 'string' && { providerCode }),
  }
}

export function serverErrorText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const pieces = content.flatMap(item => item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string' ? [item.text] : [])
  return pieces.join('\n') || undefined
}

export function safeServerErrorText(value: string | undefined, credentials: readonly string[], home: string): string | undefined {
  if (!value) return undefined
  const sanitized = createJournalRedactor({ home, secrets: credentials })(value)
  return typeof sanitized === 'string' ? sanitized : undefined
}

export function displayServerErrorText(text: string): string {
  if (text.length <= 1000) return text
  return text.slice(0, 970) + `… [+${text.length - 970} chars]`
}

export function mcpErrorRecord(
  diagnostic: ToolFailureDiagnostic, code: string, hints: { text?: string; error?: unknown; tool?: ToolRecord }
) {
  const { stage, kind } = diagnostic
  // REQ-053 AC2: only an HTTP failure or a timeout during a sign-in refresh is `auth`; a
  // protocol error stays `protocol` at every stage.
  const layer = kind === 'network' ? 'connection'
    : stage === 'refresh' && (kind === 'http' || kind === 'timeout') ? 'auth'
    : kind === 'http' ? 'transport'
      : kind === 'protocol' ? 'protocol'
        : kind === 'response' ? 'interpretation'
          : kind === 'tool' ? 'server'
            : kind === 'timeout' ? stage === 'call' ? 'server' : 'connection'
              : undefined
  // A request that was sent and not answered (a call, a sign-in refresh) stalled on the far
  // side; one that never got a connection stalled on the connection.
  const timedOutSide = kind === 'timeout' ? stage === 'call' || stage === 'refresh' ? 'server' : 'connection' : undefined
  return {
    code, layer, reference: diagnostic.reference, diagnostic,
    timing: { phase: phase[stage], timedOutSide },
    upstream: {
      httpStatus: diagnostic.httpStatus,
      providerCode: diagnostic.providerCode,
      jsonrpcCode: diagnostic.mcpCode,
      ...(hints.text && { serverText: hints.text, message: hints.text }),
      ...(kind === 'response' && { outputSchemaFailed: true })
    },
    connection: {
      ...(hints.tool ? { transport: hints.tool.kind === 'program' ? 'stdio' : 'http', server: hints.tool.name } : {}),
      networkCode: diagnostic.networkCode
    },
    ...(hints.error !== undefined && { exception: exceptionRecord(hints.error) })
  }
}


export function mcpFailureEvent(tool: ToolRecord, diagnostic: ToolFailureDiagnostic, cause: unknown, credentials: readonly string[], home: string) {
  const code = 'mcp-' + diagnostic.kind
  const evidence = mcpErrorRecord(diagnostic, code, { error: cause, tool })
  const error = {
    ...evidence,
    connection: { ...evidence.connection, healthAfter: diagnostic.stage === 'refresh' ? 'needs-sign-in' : 'not-working' },
  }
  const sanitize = createJournalRedactor({ home, secrets: credentials })
  const event: JournalInput = {
    kind: 'mcp.fail',
    data: { tool: tool.id, phase: phase[diagnostic.stage], code, message: sanitize(error.exception?.message ?? ''), error: sanitize(error) },
  }
  return { event, details: sanitize(error) }
}

export function mcpServerExitEvent(
  tool: string, exitCode: number | null, signal: string | null, stderrTail?: string
): JournalInput {
  const code = 'server-exited'
  return { kind: 'mcp.server.exit',
    data: { tool, exitCode, signal, message: stderrTail ?? '', stderrTail,
      error: { code, layer: 'server', process: { exitCode, signal, stderrTail: stderrTail?.slice(-600) } } }
  }
}


interface McpCallEvidence {
  error: Record<string, unknown>
  details: unknown
}

const callFailures = new Map<string, McpCallEvidence>()

export function rememberMcpCallFailure(context: {
  tool: ToolRecord
  diagnostic: ToolFailureDiagnostic
  action: string
  args: Record<string, unknown>
  credentials: readonly string[]
  home: string
  reused: boolean
  ageMs?: number
  healthAfter: string
  upstream?: { message?: string; data?: unknown }
  exit?: { exitCode: number | null; signal: string | null; stderrTail?: string }
  cause?: unknown
}): void {
  const { tool, diagnostic, action, args, credentials, home, upstream, exit, cause } = context
  const sanitize = createJournalRedactor({ home, secrets: credentials })
  const parsed = tool.url ? URL.parse(tool.url) : null
  const query = parsed ? [...new Set([...parsed.searchParams.keys(), ...(tool.credentialQuery ?? [])])] : []
  if (parsed) { parsed.search = ''; parsed.hash = ''; parsed.username = ''; parsed.password = '' }
  const serverText = safeServerErrorText(upstream?.message, credentials, home)
  const record = mcpErrorRecord(diagnostic, 'mcp-' + diagnostic.kind, { error: cause, tool, text: serverText?.slice(0, 400) })
  const evidence = {
    ...record,
    request: {
      tool: tool.id, action, args, url: parsed?.href, query,
      headers: Object.keys(tool.headers ?? {}), environment: Object.keys(tool.env ?? {}),
    },
    connection: { ...record.connection, reused: context.reused, ageMs: context.ageMs, healthAfter: context.healthAfter },
    ...(exit && { process: { ...exit, stderrTail: exit.stderrTail?.slice(-600) } }),
  }
  const error = sanitize(evidence)
  if (!error || typeof error !== 'object' || Array.isArray(error)) return
  if (callFailures.size >= 128) callFailures.delete(callFailures.keys().next().value!)
  callFailures.set(diagnostic.reference, { error: error as Record<string, unknown>,
    details: sanitize({ ...evidence, upstream: { ...record.upstream, message: serverText, data: upstream?.data }, process: exit }) })
}

export function takeMcpCallFailure(reference: string): McpCallEvidence | undefined {
  const evidence = callFailures.get(reference)
  callFailures.delete(reference)
  return evidence
}
