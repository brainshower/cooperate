import { refuseOnFailure, toolFailure } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { TOOL_MANIFEST } from '../../../shared/toolManifest'

const text = () => Type.String({ minLength: 1 })
const optionalText = () => Type.Optional(text())
const parent = Type.Union([text(), Type.Null()])
const after = Type.Optional(parent)
const position = Type.Union([Type.Literal('top'), Type.Literal('bottom'), Type.Integer({ minimum: 1 })])
const visibility = Type.Union([Type.Literal('private'), Type.Literal('workspace')])
const read = { map: optionalText(), archived: Type.Optional(Type.Boolean()) }
const ops = Type.Union([
  Type.Object({ op: Type.Literal('add'), parent, title: Type.String(), body: Type.Optional(Type.String()), after }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('edit'), id: text(), title: Type.Optional(Type.String()), body: Type.Optional(Type.String()), ifVersion: optionalText() }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('move'), id: optionalText(), ids: Type.Optional(Type.Array(text(), { minItems: 1, uniqueItems: true })), parent: Type.Optional(parent), position: Type.Optional(position), after, ifVersion: optionalText(), ifVersions: Type.Optional(Type.Record(Type.String(), text())) }, {
    additionalProperties: false,
    oneOf: [
      { required: ['id'], not: { anyOf: [{ required: ['ids'] }, { required: ['ifVersions'] }] } },
      { required: ['ids'], not: { anyOf: [{ required: ['id'] }, { required: ['after'] }, { required: ['ifVersion'] }] } },
    ],
    anyOf: [{ required: ['parent'] }, { required: ['position'] }, { required: ['after'] }],
    not: { required: ['after', 'position'] },
  }),
  Type.Object({ op: Type.Literal('comment'), id: text(), text: Type.String() }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('link'), a: text(), b: text(), note: Type.Optional(Type.String()) }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('unlink'), a: text(), b: text() }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('archive'), id: text() }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('restore'), id: text() }, { additionalProperties: false }),
])
const tools = [
  ['map_create', 'create', 'Create a map with immediate creator access. Give it a description that says what it is for. Use map_apply afterwards to add nodes.', { name: text(), description: Type.Optional(Type.String({ maxLength: 500 })), at: optionalText(), visibility: Type.Optional(visibility) }],
  ['map_list', 'list', 'Discover maps registered in this workspace, including private maps with discovery metadata only until approved.', { archived: Type.Optional(Type.Boolean()) }],
  ['map_join', 'join', 'Request human-approved participation by map ID or unambiguous name. Explain your contribution in narrative. Returns a pending Interrupt; success does not grant membership. Wait for the decision notification rather than polling or requesting again.', { map: text(), narrative: text() }],
  ['map_relocate', 'relocate', 'Move the complete map folder to a new path in the workspace. Only the owner or human may relocate. Returns its resulting class, visibility, and folder.', { map: text(), path: text(), visibility: Type.Optional(visibility) }],
  ['map_read', 'read', 'Read a map or node with stable node ids, related paths and archived child counts.', { ...read, id: optionalText(), from: optionalText(), depth: Type.Optional(Type.Integer({ minimum: 1 })) }],
  ['map_search', 'search', 'Find nodes by title in one narrow call. Include archived nodes before proposing additions.', { ...read, query: text() }],
  ['map_apply', 'apply', 'Atomically apply node changes to an existing map as one history group. Cannot create a map; use map_create first. Move accepts id or ordered ids, optional parent, and position top/bottom/1-based N. Omit parent to reorder siblings; omitted position appends. Returns applied count and marker.', { map: optionalText(), ops: Type.Array(ops, { minItems: 1 }) }],
  ['map_changes', 'changes', 'Read changes against your own marker. On a release, omit since: the brief cursor is provenance only. Fan out map_read on the brief ids in parallel with this call.', { map: optionalText(), since: optionalText(), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) }],
] as const
/** A host refusal (`{ ok: false, code, message }`, e.g. `no-such-map`) is
 *  thrown, so Pi records the call as failed: the thread draws it failed and a
 *  voice repeat guard forgets it (Voice REQ-029 c3, INV-11). The thrown text is
 *  the same JSON the model saw before. Kept inline: the installed extension is
 *  one self-contained file. */
function hostToolResult(result: unknown, action: string, okFalseOnly = false) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) }, okFalseOnly)
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
}

/** Phase 12 D2: the map part of the system prompt. Pi drops promptGuidelines
 *  under Cate's --system-prompt, so the guidance travels here instead. */
export const MAP_TOOL_NAMES = tools.map(([name]) => name) as string[]
export const MAP_SECTION = [
  '## Maps',
  '',
  '- `map_create` makes a map you can use at once. Add nodes with `map_apply`, which edits an existing map and cannot create one.',
  '- `map_relocate` moves a map you own into the project tree to save it in git. Supply map and path; visibility defaults follow storage unless explicitly set.',
  '- `map_list` discovers workspace maps. Discovering a private map shows its metadata, not its contents.',
  '- `not-participant` may mean an existing private map requires access. Use `map_join` with your contribution narrative; wait for human approval before reading or writing.',
  "- To work in someone else's map, request participation with `map_join` and explain your contribution. A successful request means approval is pending, not access: wait for the decision notification without polling or asking again, continue other permitted work, and respect a decline.",
  '- Read with `map_read`, find nodes by title with `map_search` (include archived nodes before proposing additions), and see what changed with `map_changes`.',
  '- Maps hold nodes and boards hold cards. Follow the entity named in your assignment or release brief: an open map does not imply a board. If the tools you need are not available, report the missing capability rather than substituting commands for another entity.',
].join('\n')

/** Phase 12.2 R6: the boards and maps this agent can use. cate-kanban appends
 *  it when board tools are active; this extension does only when they are not,
 *  so the list appears once. Kept inline: the installed extension is one file. */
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
async function peekResources(): Promise<ResourcePeek | null> {
  const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
  if (!api || !token) return null
  try {
    const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `${TOOL_MANIFEST.board.hostNamespace}.resources`, args: {} }), signal: AbortSignal.timeout(3000) })
    const envelope = await response.json() as { result?: unknown }
    const result = (envelope.result ?? envelope) as ResourcePeek
    return result && typeof result === 'object' && result.ok === true ? result : null
  } catch { return null }
}
const boardToolActive = (names: string[]) => names.some(name => name.startsWith('board_') || name === 'todo_board')

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = pi.getActiveTools()
    if (!MAP_TOOL_NAMES.some(name => active.includes(name))) return
    const listed = boardToolActive(active) ? undefined : resourceSection(await peekResources())
    return { systemPrompt: `${event.systemPrompt}\n\n${MAP_SECTION}${listed ? `\n\n${listed}` : ''}` }
  })
  for (const [name, operation, description, properties] of tools) pi.registerTool({
    name, label: name, description, parameters: Type.Object(properties),
    async execute(_id, args, signal) {
      let result: unknown
      const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: name })
      else {
        try {
          const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `${TOOL_MANIFEST.map.hostNamespace}.${operation}`, args }), signal })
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
