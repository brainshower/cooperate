import type { AgentHookEvent } from '../../shared/agentHooks'
import type { JournalInput } from './envelope'

type TerminalScope = Pick<JournalInput, 'ws' | 'panel'>
type ShellEvent = { kind: 'start'; shell: string } | { kind: 'exit'; exitCode: number }

export function terminalJournalEvent(context: TerminalScope, event: ShellEvent): JournalInput {
  if (event.kind === 'exit') {
    return { ...context, kind: 'term.exit', data: { exitCode: Number.isInteger(event.exitCode) ? event.exitCode : null } }
  }
  const name = event.shell.split(/[\\/]/).at(-1) ?? ''
  return { ...context, kind: 'term.start', data: { shell: /^[\w.-]+$/.test(name) ? name : 'unknown' } }
}

export class TerminalAgentJournal {
  private seen = new Map<string, { actor: string; agent: string; session: string | null }>()

  observe(context: TerminalScope, hook: AgentHookEvent, actor: string): JournalInput | undefined {
    const { terminalId, kind, agentId, sessionId } = hook
    const previous = this.seen.get(terminalId)
    if (kind === 'session-end') {
      if (!sessionId || sessionId === previous?.session) this.close(terminalId)
      return
    }
    const sameAgent = previous?.actor === actor && previous.agent === agentId
    this.seen.set(terminalId, { actor, agent: agentId, session: sessionId ?? (sameAgent ? previous.session : null) })
    if (sameAgent && (!previous.session || !sessionId || previous.session === sessionId)) return
    return { ...context, kind: 'term.agent.detected', actor, data: { agent: agentId } }
  }

  close(terminalId: string): void {
    this.seen.delete(terminalId)
  }
}

export const terminalAgentJournal = new TerminalAgentJournal()
