import { refuseOnFailure, toolFailure } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { TOOL_MANIFEST } from '../../../shared/toolManifest'

const text = () => Type.String({ minLength: 1 })
const optionalText = () => Type.Optional(text())
const position = Type.Union([Type.Literal('top'), Type.Literal('bottom'), Type.Integer({ minimum: 1 })])
const visibility = Type.Union([Type.Literal('private'), Type.Literal('workspace')])
const fields = { title: optionalText(), description: Type.Optional(Type.String()) }
const tools = [
  ['board_create', 'create', 'Create a research board. Set temporary only for scratch work to archive on success. Give it a description that says what it is for.', { name: text(), temporary: Type.Optional(Type.Boolean()), description: Type.Optional(Type.String({ maxLength: 500 })), columns: Type.Optional(Type.Array(text(), { minItems: 1 })), template: optionalText(), at: optionalText(), visibility: Type.Optional(visibility) }],
  ['board_list', 'list', 'Discover boards registered in this workspace, including private boards with discovery metadata only until approved.', { archived: Type.Optional(Type.Boolean()) }],
  ['board_show', 'show', 'Survey a board without claiming work. Your role chooses whether to survey or claim.', { board: text(), column: optionalText() }],
  ['board_read', 'readCard', 'Read one card and its complete comment stream. Use this for card details instead of board_show.', { card: text() }],
  ['board_changes', 'changes', 'Read the delta against your own marker. On a release, call without since: the brief cursor is provenance only. Fan out board_read on the brief ids in parallel with this call.', { board: text(), since: optionalText(), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) }],
  ['board_history', 'history', 'Read board history, optionally bounded by timestamps.', { board: text(), since: optionalText(), until: optionalText() }],
  ['board_add', 'add', 'Add a research task. Non-owner participants hold cards they add without assign. Owners and humans leave them unassigned unless assign is supplied; explicit assign is owner/human-only.', { board: text(), ...fields, title: text(), column: optionalText(), assign: optionalText(), position: Type.Optional(position) }],
  ['board_edit', 'edit', 'Edit a card you hold, or a card on a board you own.', { card: text(), ...fields }],
  ['board_move', 'move', 'Move one card or an ordered group. Supply card or cards. Omit column to reorder within the current column; position is top, bottom, or a 1-based number. Omitted position appends.', { card: optionalText(), cards: Type.Optional(Type.Array(text(), { minItems: 1, uniqueItems: true })), column: optionalText(), position: Type.Optional(position) }],
  ['board_reorder', 'reorder', 'Place a card within its current column.', { card: text(), position }],
  ['board_assign', 'assign', 'Set a card assignee as board owner. Never assign work to a peer; peers use board_next to claim existing unassigned work.', { card: text(), actor: Type.Union([text(), Type.Null()]) }],
  ['board_comment', 'comment', 'Append to the research log: record findings, decisions, evidence and questions as comments.', { card: text(), text: Type.String() }],
  ['board_link', 'link', 'Link a dependency; supply exactly one of blocks or waitsFor.', { card: text(), blocks: optionalText(), waitsFor: optionalText() }],
  ['board_unlink', 'unlink', 'Remove a dependency; supply exactly one of blocks or waitsFor.', { card: text(), blocks: optionalText(), waitsFor: optionalText() }],
  ['board_set_blocked', 'setBlocked', 'Record what blocks progress, or clear it with null.', { card: text(), blockedOn: Type.Union([text(), Type.Null()]) }],
  ['board_archive', 'archive', 'Archive a card while preserving its record.', { card: text() }],
  ['board_restore', 'restore', 'Restore an archived card to the bottom of its column.', { card: text() }],
  ['board_next', 'next', 'Claim the next unassigned card. This assigns work to you; use board_show to survey. Your role chooses.', { board: text(), column: optionalText() }],
  ['board_join', 'join', 'Request human-approved participation by board ID or unambiguous name. Explain your contribution in narrative. Returns a pending Interrupt; success does not grant membership. Wait for the decision notification rather than polling or requesting again.', { board: text(), narrative: text() }],
  ['todo_board', 'todo', "Return this chat's to-do board, creating a temporary tracker when needed. A worker gets its spawner's board and never creates one. If the human has taken over the board's panel, the result says how to ask for it back; it never makes a replacement.", {}],
] as const

/** Phase 12 D2/D5: this extension's part of the system prompt. Pi drops
 *  promptGuidelines under Cate's --system-prompt, so the guidance travels here. */
export const BOARD_TOOL_NAMES = tools.map(([name]) => name) as string[]
type TodoPeek = { ok?: boolean; board?: { id: string; name: string } | null; scope?: 'chat' | 'inherited' | 'voice' }
export function boardLine(peek: TodoPeek | null, worker: boolean): string {
  const board = peek?.ok ? peek.board : undefined
  if (board) {
    const shared = peek!.scope === 'inherited' ? ' It belongs to the agent that spawned you; cards you add are yours to move.'
      : peek!.scope === 'voice' ? ' Every voice conversation in this workspace shares it. As a non-owner participant, cards you add are yours to move; the owner must pass assign to hold its own cards.' : ''
    return `Your to-do board: ${board.name} (${board.id}).${shared}`
  }
  if (board === null) return worker ? 'The agent that spawned you has no to-do board. Do not create one.' : 'You have no to-do board yet. `todo_board` creates it the first time you need one.'
  return worker ? '`todo_board` returns the to-do board you share with the agent that spawned you.' : '`todo_board` returns your to-do board, creating it the first time you need one.'
}
export function boardSection(line: string, worker: boolean): string {
  return [
    '## Boards',
    '',
    line,
    '',
    worker
      ? '- Track your part of multi-step work on the to-do board you share with the agent that spawned you. Add a card per step; cards you add are yours to move as you work. `todo_board` returns the board and never creates one, and you need no join request.'
      : '- Track multi-step work on your to-do board. `todo_board` returns it, creating it the first time. Use it rather than `board_create` for your own tasks, so the user can follow your work. Finish the cards and report success with report_outcome done to archive a temporary tracker. Keep requested boards as deliverables. Create another board only for a distinct purpose that needs different columns.',
    '- Put one card on it per step, move cards across columns as you work, and write findings in card comments. Comments are the research log.',
    '- If the human takes over your to-do board, keep it rather than creating a replacement. When you need its panel back, ask with `ask_user` (`reason: claim-return-request`).',
    '- `board_create` makes a board you can use at once. `board_list` discovers boards; discovering a private board shows its metadata, not its contents.',
    '- `not-participant` may mean an existing private board requires access. Use `board_join` with your contribution narrative; wait for human approval before reading or writing.',
    "- To work on someone else's board, request participation with `board_join` and explain your contribution. A successful request means approval is pending, not access: wait for the decision notification without polling or asking again, and respect a decline.",
    '- On an assigned board, `board_next` claims the next unassigned card and `board_show` surveys without claiming; your role says which to use. Never use `board_assign` to hand work to a peer. Peers use `board_next` to claim existing unassigned work.',
    '- Boards hold cards and maps hold nodes. Board tools cannot change map nodes; use the map tools for those.',
  ].join('\n')
}

/** A host refusal (`{ ok: false, code, message }`, e.g. `no-such-map`) is
 *  thrown, so Pi records the call as failed: the thread draws it failed and a
 *  voice repeat guard forgets it (Voice REQ-029 c3, INV-11). The thrown text is
 *  the same JSON the model saw before. Kept inline: the installed extension is
 *  one self-contained file. */
function hostToolResult(result: unknown, action: string, okFalseOnly = false) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) }, okFalseOnly)
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
}

/** Phase 12.2 R6: the boards and maps this agent can use, rebuilt each turn. */
type ResourcePeek = { ok?: boolean; items?: Array<{ kind: 'board' | 'map'; id: string; name: string; description?: string }> }
export function resourceSection(peek: ResourcePeek | null): string | undefined {
  const items = peek?.ok ? peek.items ?? [] : []
  if (!items.length) return undefined
  return [
    '## Boards and maps',
    '',
    ...items.map(item => `- ${item.kind === 'board' ? 'Board' : 'Map'}: ${item.name} (${item.id})${item.description ? `: ${item.description}` : ''}`),
    '',
    'Use `board_list` or `map_list` for others.',
  ].join('\n')
}
async function peekResources(signal?: AbortSignal): Promise<ResourcePeek | null> {
  const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
  if (!api || !token) return null
  try {
    const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `${TOOL_MANIFEST.board.hostNamespace}.resources`, args: {} }), signal: signal ?? AbortSignal.timeout(3000) })
    const envelope = await response.json() as { result?: unknown }
    const result = (envelope.result ?? envelope) as ResourcePeek
    return result && typeof result === 'object' && result.ok === true ? result : null
  } catch { return null }
}

async function peekTodoBoard(signal?: AbortSignal): Promise<TodoPeek | null> {
  const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
  if (!api || !token) return null
  try {
    const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `${TOOL_MANIFEST.board.hostNamespace}.todo`, args: { create: false } }), signal: signal ?? AbortSignal.timeout(3000) })
    const envelope = await response.json() as { result?: unknown }
    const result = (envelope.result ?? envelope) as TodoPeek
    return result && typeof result === 'object' && result.ok === true ? result : null
  } catch { return null }
}

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = new Set(pi.getActiveTools())
    if (!BOARD_TOOL_NAMES.some(name => active.has(name))) return
    const worker = process.env[ENV_NAMES.ALLOWED_TOOLS] !== undefined
    const [todo, resources] = await Promise.all([peekTodoBoard(), peekResources()])
    const listed = resourceSection(resources)
    return { systemPrompt: `${event.systemPrompt}\n\n${boardSection(boardLine(todo, worker), worker)}${listed ? `\n\n${listed}` : ''}` }
  })
  for (const [name, operation, description, properties] of tools) pi.registerTool({
    name, label: name, description,
    parameters: Type.Object(properties, name === 'board_move' ? {
      oneOf: [{ required: ['card'], not: { required: ['cards'] } }, { required: ['cards'], not: { required: ['card'] } }],
      anyOf: [{ required: ['column'] }, { required: ['position'] }],
    } : {}),
    async execute(_id, args, signal) {
      let result: unknown
      const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: name })
      else {
        try {
          const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `${TOOL_MANIFEST.board.hostNamespace}.${operation}`, args }), signal })
          const envelope = await response.json() as { result?: unknown }
          result = envelope.result ?? envelope
        } catch (error) {
          if (signal?.aborted) throw error
          result = toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), { action: name, cause: error })
        }
      }
      return hostToolResult(result, name)
    },
  })
}
