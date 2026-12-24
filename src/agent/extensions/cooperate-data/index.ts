import { refuseOnFailure, toolFailure } from '../../../shared/toolFailure'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import { DATA_COMMANDS } from '../../../shared/dataCommands'
import { cliText } from '../../../shared/i18n/cliText'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type, type TSchema } from 'typebox'
import { registerBuildMode } from './buildMode'

// Extension data (Extensions REQ-036): one `data_<command>` tool for every
// entry of DATA_COMMANDS, with the entry's fields and options as named
// parameters. The installed pack is one self-contained file beside
// buildMode.ts: the
// installer writes the command table and the CLI text in place of their imports.

type OptionKind = 'text' | 'int' | 'flag' | 'set' | 'unset' | 'where' | 'setting' | 'body' | 'object'
interface Definition { fields: readonly string[]; optionalFields?: readonly string[]; options: Readonly<Record<string, OptionKind>>; required?: readonly string[]; description: string }

const COMMANDS = Object.entries(DATA_COMMANDS) as Array<[string, Definition]>
export const DATA_TOOL_NAMES = COMMANDS.map(([command]) => `data_${command}`)

const HELP: Record<string, string> = {
  item: 'Item id (itm_…) or its name when that is unambiguous',
  extension: 'Extension id (sticky-board) or name',
  target: 'An extension (id or name) or an item (id or unambiguous name)',
  record: 'Record id; it starts with its kind (note_3fa2c1)',
  kind: 'A kind of item or record, as the extension declared it',
  file: 'Workspace-relative path, absolute path or ~/ path of the file',
  source: 'A source id the extension declares (contacts)',
  sheet: 'The sheet\'s name, exactly as in the workbook',
  header: 'The row the column headings are on (1 by default)',
  attachment: 'The attachment\'s file name',
  backup: 'Backup id (bk_…), from data_backups',
  narrative: 'One sentence saying what you want to do with the item',
  since: 'Only changes after this time (ISO 8601)',
  limit: 'How many to return (default 50, at most 200)',
  cursor: 'nextCursor from the previous call',
}
const fields = () => Type.Record(Type.String(), Type.Unknown(), { description: 'Field values by field name, typed as the extension declared them' })
const OPERATIONS = Type.Array(Type.Object({
  op: Type.Union([Type.Literal('add'), Type.Literal('edit'), Type.Literal('remove')]),
  kind: Type.Optional(Type.String({ minLength: 1, description: 'add: the kind of record' })),
  record: Type.Optional(Type.String({ minLength: 1, description: 'edit and remove: the record id, or "$<ref>" for a record added earlier in this call' })),
  set: Type.Optional(fields()),
  unset: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  body: Type.Optional(Type.String()),
  ref: Type.Optional(Type.String({ minLength: 1, description: 'add: a name later operations use as "$<ref>"' })),
}, { additionalProperties: false }), { minItems: 1, maxItems: 500 })

// A file source takes the path chosen in a file question; a server source the server and data
// chosen in a server question. Access comes from the user's answer, never from these.
const SERVER_SELECTION = Type.Object({
  serverId: Type.String({ minLength: 1, description: 'The server chosen in this chat’s server question' }),
  dataset: Type.Union([Type.String({ minLength: 1 }), Type.Null()], { description: 'The data chosen on that server, or null for the whole server' }),
}, { additionalProperties: false })
const SOURCES = Type.Record(Type.String(), Type.Union([Type.String({ minLength: 1 }), SERVER_SELECTION]),
  { description: 'Source IDs mapped to the path chosen in this chat’s file question, or to the serverId and dataset chosen in its server question. Access comes from the user’s answer.' })

function optionSchema(option: string, kind: OptionKind, required: boolean): [string, TSchema] {
  if (option === 'sources') return [option, SOURCES]
  const described = HELP[option] ? { description: HELP[option] } : {}
  if (kind === 'int') return [option, Type.Integer({ minimum: 1, ...described })]
  if (kind === 'flag') return [option, Type.Boolean(described)]
  if (kind === 'set') return ['set', fields()]
  if (kind === 'unset') return ['unset', Type.Array(Type.String({ minLength: 1 }), { description: 'Optional fields to clear' })]
  if (kind === 'where') return ['where', Type.Array(Type.String({ minLength: 1 }), { description: 'Filters, all of which must hold: "field<op>value" with =, !=, <, <=, >, >= or ~ (contains)' })]
  if (kind === 'setting') return ['settings', Type.Record(Type.String(), Type.Unknown(), { description: 'Declared item settings by key' })]
  if (kind === 'body') return ['body', Type.String({ description: 'The record\'s text' })]
  return [option, Type.String({ ...(required ? { minLength: 1 } : {}), ...described })]
}

/** A command's tool parameters: positionals required, everything else optional. */
export function commandParameters(definition: Definition) {
  const properties: Record<string, TSchema> = {}
  for (const field of definition.fields) properties[field] = field === 'ops' ? OPERATIONS : Type.String({ minLength: 1, ...(HELP[field] ? { description: HELP[field] } : {}) })
  for (const field of definition.optionalFields ?? []) properties[field] = Type.Optional(Type.String({ minLength: 1, ...(HELP[field] ? { description: HELP[field] } : {}) }))
  for (const [option, kind] of Object.entries(definition.options)) {
    const required = definition.required?.includes(option) === true
    const [key, schema] = optionSchema(option, kind, required)
    properties[key] = required ? schema : Type.Optional(schema)
  }
  return Type.Object(properties, { additionalProperties: false })
}

export const DATA_SECTION = [
  '## Extension data',
  '',
  '- Extensions save what the user makes with them as items (a board, a list), each holding records. `data_list` shows every item in this workspace; `data_describe` says what an extension\'s records hold. Any agent can read any item: `data_show`, `data_records`, `data_read`, `data_history`.',
  '- Each installed extension has a tool of its own, named after it, whose description says when to use it. Call it before working with that extension: it returns what the extension\'s records hold, its items in this workspace, and the tools that change them.',
  '- Changing an item needs control. You control an item you made with `data_new` or the item this chat is attached to. If you do not have control of an item, ask with `data_join`, then wait for the user\'s answer instead of asking again.',
  '- Change data only with the data tools (`data_add`, `data_edit`, `data_remove`, or `data_apply` for several changes at once). Never write or edit an item\'s files directly.',
  '- Nothing deletes an item. `data_archive` puts one away; only the user deletes one.',
].join('\n')

/** A host refusal (`{ ok: false, … }`) is thrown so the call is recorded as failed. */
function hostToolResult(result: unknown, action: string, okFalseOnly = false) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) }, okFalseOnly)
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
}

/** The host took the call and hasn't answered within the agent's network limit: it may still do it.
 *  That isn't a host that can't be reached. */
function unanswered(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause as { code?: unknown } | undefined : undefined
  return cause?.code === 'UND_ERR_HEADERS_TIMEOUT' || cause?.code === 'UND_ERR_BODY_TIMEOUT'
}

/** `cate.<method>` on the host. A host that can't be reached answers as a refusal. */
async function callHost(action: string, method: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
  const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
  if (!api || !token) return toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action })
  try {
    const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }), signal })
    const envelope = await response.json() as { result?: unknown }
    return envelope.result ?? envelope
  } catch (error) {
    if (signal?.aborted) throw error
    if (unanswered(error)) return toolFailure('still-working', cliText('agentExtensions.stillWorking'), { action, cause: error })
    return toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), { action, cause: error })
  }
}

export default function (pi: ExtensionAPI) {
  registerBuildMode(pi)
  pi.on('before_agent_start', async (event) => {
    const active = pi.getActiveTools()
    if (!DATA_TOOL_NAMES.some(name => active.includes(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${DATA_SECTION}` }
  })
  for (const [command, definition] of COMMANDS) {
    const name = `data_${command}`
    pi.registerTool({
      name, label: name, description: definition.description, parameters: commandParameters(definition),
      async execute(_id, args, signal) { return hostToolResult(await callHost(name, `cate.data.${command}`, args, signal), name, true) },
    })
  }
}
