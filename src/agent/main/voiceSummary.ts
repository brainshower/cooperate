import { englishT } from '../../shared/i18n'
// The per-turn summary for history search (Voice Interface REQ-032).
//
// After a voice turn settles, the conversation's own model writes one line
// about the conversation so far. The request is a short-lived Pi process with
// no tools, no extensions and no session file, so nothing it does can reach
// the conversation's context or thread. It is never awaited by a turn.
import type { CateAgentModelRef, CodingThinkingLevel } from '../../shared/types'
import { VOICE_SUMMARY_MAX } from '../../shared/voice'
import { stripContextBlocks } from '../../shared/contextCapture'
import { agentMessageText } from '../../shared/agentMessages'
import type { Runtime } from '../../main/runtime/types'
import { PiRpcClient } from './piRpcClient'
import { AgentLifecycleController, runAgentTurn } from './agentLifecycle'
import { recordLiveRequest } from '../../main/voice/liveLedger'

export const SUMMARY_SYSTEM = 'You write search summaries of conversations between a user and an assistant. Reply with one line of plain text, at most 140 characters, that says what the conversation is about and what was done. No quotes, no markdown, no preamble.'

export interface SummaryRequest {
  chatId: string
  model: CateAgentModelRef
  thinkingLevel: CodingThinkingLevel | null
  digest: string
}

export function summaryArgs(thinkingLevel: CodingThinkingLevel | null, extra: readonly string[] = []): string[] {
  return ['--no-session', '--no-extensions', '--no-tools', '--no-skills', '--no-context-files', '--no-prompt-templates',
    '--system-prompt', SUMMARY_SYSTEM, ...(thinkingLevel ? ['--thinking', thinkingLevel] : []), ...extra]
}

/** One stored line: the first line with words, unwrapped, clipped to 140. */
export function cleanSummary(text: string): string | null {
  const line = text.split('\n').map(part => part.trim()).find(part => part.length > 0)
  if (!line) return null
  const plain = line.replace(/^\*\*[^*]*\*\*\s*/, '').replace(/^(summary|title)\s*:\s*/i, '').replace(/^["'“‘`*_#\s]+|["'”’`*_\s]+$/g, '').trim()
  if (!plain) return null
  const characters = Array.from(plain)
  return characters.length <= VOICE_SUMMARY_MAX ? plain : `${characters.slice(0, VOICE_SUMMARY_MAX - 1).join('')}…`
}

/** The conversation so far as plain lines — what was said, not what tools
 *  returned. The newest part is kept when it is long. */
export function summaryDigest(messages: unknown, limit = 6000): string {
  if (!Array.isArray(messages)) return ''
  const lines: string[] = []
  for (const message of messages as { role?: unknown; content?: unknown }[]) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue
    const raw = typeof message.content === 'string' ? message.content : agentMessageText(message)
    const text = (message.role === 'user' ? stripContextBlocks(raw) : raw).replace(/\s+/g, ' ').trim()
    if (text) lines.push(`${message.role === 'user' ? 'User' : 'Assistant'}: ${text}`)
  }
  const digest = lines.join('\n')
  return digest.length <= limit ? digest : digest.slice(digest.length - limit)
}

interface SummaryDeps {
  run(request: SummaryRequest): Promise<string>
  store(chatId: string, summary: string): void
  warn(message: string): void
}

/** Schedules summaries. One request per conversation at a time; a settle that
 *  arrives meanwhile replaces any that is waiting, so the stored line is of
 *  the latest conversation. */
export class VoiceSummaries {
  private running = new Map<string, Promise<void>>()
  private waiting = new Map<string, SummaryRequest>()
  private discarded = new WeakSet<SummaryRequest>()
  private active = new Map<string, SummaryRequest>()
  constructor(private deps: SummaryDeps) {}

  schedule(request: SummaryRequest): void {
    if (!request.digest.trim()) return
    if (this.running.has(request.chatId)) { this.waiting.set(request.chatId, request); return }
    this.active.set(request.chatId, request)
    const work = this.run(request).finally(() => {
      this.running.delete(request.chatId)
      this.active.delete(request.chatId)
      const next = this.waiting.get(request.chatId)
      if (next) { this.waiting.delete(request.chatId); this.schedule(next) }
    })
    this.running.set(request.chatId, work)
  }

  forget(chatId: string): void {
    const request = this.active.get(chatId)
    if (request) this.discarded.add(request)
    this.waiting.delete(chatId)
  }

  private async run(request: SummaryRequest): Promise<void> {
    try {
      const summary = cleanSummary(await this.deps.run(request))
      if (summary && !this.discarded.has(request)) this.deps.store(request.chatId, summary)
    } catch {
      // The reason may quote a provider response; the log says only that it failed.
      this.deps.warn(`[voice] summary failed for ${request.chatId}; the previous summary is kept`)
    }
  }

  /** Tests: resolves when nothing is running or waiting. */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all(this.running.values())
  }
}

const SUMMARY_TIMEOUT_MS = 30_000

/** One tool-less request through Pi [ASSUMPTION-07]. */
export async function runSummaryOneShot(runtime: Runtime, options: {
  cwd: string
  env: Record<string, string>
  request: SummaryRequest
  extraArgs?: readonly string[]
}): Promise<string> {
  const { request } = options
  // A live test run counts this as a brain turn, and refuses it past the budget.
  recordLiveRequest('brain', 'summary')
  const client = new PiRpcClient(runtime, {
    cwd: options.cwd, env: options.env, provider: request.model.provider, model: request.model.model,
    args: summaryArgs(request.thinkingLevel, options.extraArgs),
  })
  await client.start()
  const lifecycle = new AgentLifecycleController(client, { publish: () => {}, cancelDialog: () => {}, onChange: () => {} })
  const off = client.onEvent(event => lifecycle.dispatch(event as { type: string }))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const turn = runAgentTurn(client, lifecycle, `Summarize this conversation in one line of at most ${VOICE_SUMMARY_MAX} characters.\n\n${request.digest}`)
    const result = await Promise.race([turn, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(englishT('agent:voiceSummary.timedOut'))), SUMMARY_TIMEOUT_MS)
    })])
    return result.text
  } finally {
    if (timer) clearTimeout(timer)
    off()
    lifecycle.dispose()
    try { client.rejectAllPending('Voice summary finished') } catch { /* noop */ }
    await client.stop().catch(() => {})
  }
}
