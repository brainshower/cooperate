import { BRAND } from '../../shared/brand'
import type { JournalRunDecision, JournalRunRequest } from '../../shared/journalRun'
import { waitForToolApproval, type ToolCaller } from '../externalTools/approvals'
import type { createToolAllowances } from '../externalTools/allowances'
import type { InterruptStore } from '../interrupts/interruptStore'

const TOOL_ID = 'cooperate-journal'
const ACTION = 'read-journal'
type Caller = Omit<ToolCaller, 'actor'> & { actor?: ToolCaller['actor']; callId?: string }

const quote = (value: string) => /[\s"'\\$`]/.test(value) || value === '' ? JSON.stringify(value) : value

// Options whose parsed value is a default the person didn't type, or derived from another.
const IMPLIED: Record<string, string | boolean> = { format: 'md', tz: 'local' }
const OPTION: Record<string, string> = { sinceMark: '--since-mark', maxSize: '--max-size' }

/**
 * The card's summary: the command line as run (REQ-064 AC2), filters, output folder and mark
 * file included. The CLI sends the words it runs; without them it is rebuilt from the request.
 * CLI-sent words that name a different folder, output folder or mark file are not used.
 */
export function journalCommandLine(request: JournalRunRequest, commandLine?: string[]): string {
  const head = [BRAND.pinned.cliCommand, 'dev', 'journal']
  // The words are used only when they name every folder, the output folder and the mark file
  // the request holds, so the summary never leaves out where the run reads or writes.
  const named = [...request.folders, request.filters.out, request.filters.sinceMark].filter((word): word is string => typeof word === 'string')
  if (commandLine && named.every(word => commandLine.includes(word))) return [...head, ...commandLine.map(quote)].join(' ')
  const words: string[] = [request.command]
  const { aroundId, around, range, ...filters } = request.filters
  if (request.command === 'around') words.push(...[aroundId, around].filter((word): word is string => typeof word === 'string'))
  words.push(...request.folders)
  if (range === '--today' || range === '--yesterday') words.push(range)
  for (const [key, value] of Object.entries(filters)) {
    if (IMPLIED[key] === value) continue
    const option = OPTION[key] ?? `--${key}`
    if (value === true) words.push(option)
    else for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string') words.push(option, item)
  }
  return [...head, ...words.map(quote)].join(' ')
}

export async function approveJournalRun(
  authority: InterruptStore,
  turns: ReturnType<typeof createToolAllowances>,
  caller: Caller,
  request: JournalRunRequest,
  commandLine?: string[]
): Promise<JournalRunDecision> {
  const { actor } = caller
  if (!actor || actor.kind !== 'agent') return 'not-asked'
  if (caller.signal?.aborted) return 'withdrawn'
  const turn = caller.callerKind === 'terminal' ? turns.touchTerminal(actor.id) : turns.current(actor.id)
  if (turn && turns.covers(actor.id, turn, TOOL_ID, ACTION)) return 'turn-allowed'

  const signals = [caller.signal, turn && turns.signalForTurn(actor.id, turn)].filter((signal): signal is AbortSignal => !!signal)
  const signal = signals.length ? AbortSignal.any(signals) : undefined
  const fields = { ...request }
  const summary = journalCommandLine(request, commandLine)
  const ask = () => waitForToolApproval(authority, { ...caller, actor, signal }, {
    variant: 'journal', callId: caller.callId, toolId: TOOL_ID, service: BRAND.name,
    action: ACTION, group: 'reads', catchAll: false
  }, fields, {
    type: 'object', properties: {
      command: { type: 'string' }, folders: { type: 'array', items: { type: 'string' } }, filters: { type: 'object' }
    }
  }, summary)
  try {
    const { record } = turn ? await turns.waitForApproval(actor.id, turn, ask) : await ask()
    switch (record.resolution) {
      case 'accept':
        if (record.answer?.toolApproval?.choice === 'allow-turn') {
          if (turn) turns.allow(actor.id, turn, TOOL_ID, ACTION)
          return 'allow-turn'
        }
        return 'allow-once'
      case 'decline': return 'declined'
      case 'cancel': return record.cancelledBy === 'human' ? 'skipped' : 'withdrawn'
      default: return 'withdrawn'
    }
  } catch (error) {
    if (signal?.aborted) return 'withdrawn'
    throw error
  }
}
