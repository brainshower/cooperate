import type { JournalRunDecision, JournalRunRequest } from '../../shared/journalRun'
import type { JournalInput } from './envelope'
import { badArgsRecord } from './badArgsRefusal'

interface CliContext {
  ws: string
  method: string
  actor?: string
  panel?: string
  requestStart: number
  toolCall?: string
  toolContext?: Pick<JournalInput, 'model' | 'runtime' | 'ref' | 'parent'>
  terminal: boolean
  journalRun?: JournalRunRequest & { approval: JournalRunDecision }
}

function fields(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? input as Record<string, unknown> : {}
}

function normalizedCode(code: unknown): string | undefined {
  return typeof code === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(code) ? code : undefined
}

export function cliJournalEvents(ctx: CliContext, status: number, body: unknown, end: number, cause?: unknown): JournalInput[] {
  const envelope = fields(body)
  const result = fields(envelope.result)
  const resultError = fields(result.error ?? envelope.error)
  const failed = status >= 400 || envelope.error !== undefined || result.ok === false || result.allowed === false
  const code = [result.code, envelope.code, resultError.code, envelope.error].map(normalizedCode).find(Boolean) ??
    (status >= 400 ? 'http-' + status : failed ? 'error' : 'ok')
  const tags = [
    ...(ctx.terminal && ctx.actor ? ['session-level'] : []),
    ...(ctx.toolCall && !ctx.toolContext && !ctx.terminal ? ['unverified-tool-call'] : [])
  ]
  const base = { ...ctx.toolContext, ws: ctx.ws, actor: ctx.actor, panel: ctx.panel, tags }
  const method = /^[a-z][a-z0-9.]{0,119}$/i.test(ctx.method) ? ctx.method : 'unknown'
  const events: JournalInput[] = [{ ...base, kind: 'cli.call', data: { method, code, ms: Math.max(0, end - ctx.requestStart), ...(ctx.journalRun && { journalRun: ctx.journalRun }) } }]
  if (failed) {
    const networkError = [fields(cause), fields(fields(cause).cause)].find(error =>
      typeof error.code === 'string' && /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENOTFOUND)$/.test(error.code))
    const message = [result.message, resultError.message, envelope.message, networkError?.message, result.error, envelope.error]
      .find((value): value is string => typeof value === 'string') ?? code
    // The handler's own refusal names its layer before the HTTP status does (REQ-055 AC4): a
    // real argument check is the caller's (`model-args`), an approval refusal is policy, and a
    // `bad-args` that is not an argument check gets its own layer or none (`badArgsRecord`).
    const refusal = code === 'approval-refused' ? { layer: 'policy', validation: { rule: 'User approval required' } }
      : code === 'bad-args' ? badArgsRecord(message)
        : undefined
    const httpLayer = networkError ? 'connection' : status === 500 && envelope.reference ? 'host' : 'transport'
    events.push({ ...base, kind: 'cli.error', data: { method, message, code, error: { code,
      ...(status >= 400 && { layer: httpLayer, upstream: { httpStatus: status } }),
      ...refusal,
      ...(networkError && { connection: { networkCode: networkError.code } }),
      ...(typeof envelope.reference === 'string' && { reference: envelope.reference }) } } })
  }
  return events
}
