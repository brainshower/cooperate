import { agentMessageText } from '../../shared/agentMessages'
import { isContextEnvelope, parsePromptedText, type ContextLevelKind } from '../../shared/contextCapture'

interface BoardSelection { boardId: string; cardId?: string; columnId?: string }
interface Targets {
  panels: Map<string, string>
  boards: BoardSelection[]
  items: Set<string>
}

const active = new Map<string, { workspaceId: string; targets: Targets; terminalReads: Set<string> }>()

/** Read by host tools using their authenticated session binding. */
export function voiceSelection(workspaceId: string, sessionKey: string | undefined) {
  if (!sessionKey) return undefined
  const grant = active.get(sessionKey)
  if (!grant || grant.workspaceId !== workspaceId) return undefined
  const current = () => active.get(sessionKey) === grant
  return {
    panel: (id: string, type: string) => current() && grant.targets.panels.get(id) === type,
    board: (boardId: string, cardId?: string, columnId?: string) => current() && grant.targets.boards.some(target =>
      target.boardId === boardId
      && (target.cardId ? target.cardId === cardId : !target.columnId || target.columnId === columnId)),
    item: (id: string) => current() && grant.targets.items.has(id),
    terminalWasRead: (id: string) => current() && grant.terminalReads.has(id),
    noteTerminalRead(id: string) {
      if (current() && grant.targets.panels.get(id) === 'terminal') grant.terminalReads.add(id)
    },
  }
}

function targetsFor(workspaceId: string, text: string, attachments: unknown): Targets | undefined {
  if (!Array.isArray(attachments) || attachments.length === 0) return
  const { blocks } = parsePromptedText(text)
  const sent = new Set(blocks.map(block => JSON.stringify(block.envelope)))
  const targets: Targets = { panels: new Map(), boards: [], items: new Set() }
  for (const envelope of attachments) {
    if (!isContextEnvelope(envelope) || envelope.path[0].id !== workspaceId || !sent.has(JSON.stringify(envelope))) continue
    const focus = envelope.path.at(-1)?.kind
    if (focus === 'workspace' || focus === 'canvas') continue
    const id = (kind: ContextLevelKind) => envelope.path.find(level => level.kind === kind)?.id ?? undefined
    const panel = envelope.rendering.panel
    if (panel && typeof panel.id === 'string' && panel.id) targets.panels.set(panel.id, panel.type)
    const boardId = id('board')
    if (boardId && panel?.type === 'kanban') {
      const cardId = id('card')
      targets.boards.push({ boardId, cardId, columnId: cardId ? undefined : id('column') })
    }
    const itemId = id('item')
    if (itemId && panel?.type === 'extension') targets.items.add(itemId)
  }
  return targets.panels.size || targets.boards.length || targets.items.size ? targets : undefined
}

/** Pi echoes the user message when it starts processing it. Queued steering
 *  therefore cannot grant access to the tool calls it is still waiting behind. */
export class VoiceSelectionDelivery {
  private suspensions = 0
  private pending: Array<{ text: string; targets?: Targets }> = []

  constructor(private workspaceId: string, private sessionKey: string) {}

  async send(text: string, attachments: unknown, deliver: () => Promise<void>) {
    if (this.suspensions) return deliver()
    const entry = { text: text.trim(), targets: targetsFor(this.workspaceId, text, attachments) }
    this.pending.push(entry)
    try {
      await deliver()
    } catch (error) {
      this.pending = this.pending.filter(candidate => candidate !== entry)
      throw error
    }
  }

  onEvent(event: { type: string; message?: unknown; [key: string]: unknown }): void {
    if (event.type === 'agent_settled') this.clear()
    if (this.suspensions || event.type !== 'message_start' || (event.message as { role?: string })?.role !== 'user') return
    const index = this.pending.findIndex(entry => entry.text === agentMessageText(event.message))
    const targets = index >= 0 ? this.pending.splice(index, 1)[0].targets : undefined
    if (targets) active.set(this.sessionKey, { workspaceId: this.workspaceId, targets, terminalReads: new Set() })
    else active.delete(this.sessionKey)
  }

  async stop<T>(work: () => Promise<T>): Promise<T> {
    this.suspensions++
    this.clear()
    try { return await work() }
    finally { this.suspensions-- }
  }

  clear(): void {
    this.pending = []
    active.delete(this.sessionKey)
  }
}
