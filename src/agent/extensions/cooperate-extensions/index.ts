import { completeToolFailure, refuseOnFailure, throwToolFailure, toolFailure } from '../../../shared/toolFailure'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import { EXTENSION_COMMANDS } from '../../../shared/extensionCommands'
import { cliText } from '../../../shared/i18n/cliText'
import { resizeImage, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type, type TSchema } from 'typebox'
import { readFile } from 'node:fs/promises'

// Building extensions (Extensions REQ-024): one `extension_<command>` tool for
// every entry of EXTENSION_COMMANDS, with the entry's fields and options as
// named parameters. The installed pack is one self-contained file: the
// installer writes the command table in place of its import.

type OptionKind = 'text' | 'int' | 'flag' | 'set' | 'unset' | 'where' | 'setting' | 'body' | 'object'
interface Definition { fields: readonly string[]; optionalFields?: readonly string[]; options: Readonly<Record<string, OptionKind>>; required?: readonly string[]; description: string }

const COMMANDS = Object.entries(EXTENSION_COMMANDS) as Array<[string, Definition]>
export const EXTENSION_TOOL_NAMES = COMMANDS.map(([command]) => `extension_${command}`)

const HELP: Record<string, string> = {
  extension: 'Extension id (sticky-board) or name',
  folder: `The extension's source folder, e.g. ~/${BRAND.pinned.homeDirName}/apps/sticky-board`,
  target: 'An item (id or unambiguous name), or an extension whose kind is single',
  record: 'Record id to land on',
  show: 'Bring the panel into view; with record, request a visible highlight',
  item: 'Show this item (read-only) instead of the sample data',
  width: 'Panel width in CSS px, 200–2400 (default 600)',
  theme: '"light", "dark" or a theme id; defaults to the active theme',
  out: 'Where to write the PNG; defaults to a temporary file',
  since: 'Only entries after this time (ISO 8601)',
  limit: 'How many entries to return (default 50, at most 200)',
  cursor: 'The next value from the previous page, to get the page after it',
}

function optionSchema(option: string, kind: OptionKind, required: boolean): [string, TSchema] {
  const described = HELP[option] ? { description: HELP[option] } : {}
  if (kind === 'object') return [option, Type.Record(Type.String(), Type.Unknown())]
  if (kind === 'int') return [option, Type.Integer({ minimum: 1, ...described })]
  if (kind === 'flag') return [option, Type.Boolean(described)]
  if (kind === 'set') return ['set', Type.Record(Type.String(), Type.Unknown())]
  if (kind === 'unset') return ['unset', Type.Array(Type.String({ minLength: 1 }))]
  if (kind === 'where') return ['where', Type.Array(Type.String({ minLength: 1 }))]
  if (kind === 'setting') return ['settings', Type.Record(Type.String(), Type.Unknown())]
  if (kind === 'body') return ['body', Type.String()]
  return [option, Type.String({ ...(required ? { minLength: 1 } : {}), ...described })]
}

/** A command's tool parameters: positionals required, everything else optional. */
export function commandParameters(definition: Definition) {
  const properties: Record<string, TSchema> = {}
  for (const field of definition.fields) properties[field] = Type.String({ minLength: 1, ...(HELP[field] ? { description: HELP[field] } : {}) })
  for (const field of definition.optionalFields ?? []) properties[field] = Type.Optional(Type.String({ minLength: 1, ...(HELP[field] ? { description: HELP[field] } : {}) }))
  for (const [option, kind] of Object.entries(definition.options)) {
    const required = definition.required?.includes(option) === true
    const [key, schema] = optionSchema(option, kind, required)
    properties[key] = required ? schema : Type.Optional(schema)
  }
  return Type.Object(properties, { additionalProperties: false })
}

export const EXTENSIONS_SECTION = [
  '## Extensions',
  '',
  `- An extension is a panel the user keeps and reuses, with its own saved data. Read the \`${BRAND.pinned.skillPrefix}build-extension\` skill before building or changing one, and call \`extension_list\` first so you extend one that already does the job.`,
  '- Check your work before the user sees it: `extension_screenshot` (at two widths or more) and `extension_logs`. Only then call `extension_open` for a new extension, or `extension_reload` after changing one that is open.',
  '- `extension_add` installs an extension or replaces the installed one. Only the user approves an install, on the card in the chat: when the result is "pending", wait for their answer. Only the user removes an extension.',
].join('\n')

/** A host refusal (`{ ok: false, … }`) is thrown so the call is recorded as failed. */
function refuse(result: unknown, action: string) {
  refuseOnFailure(result, { action, fallbackMessage: cliText('toolFailure.failed', { action }) }, true)
}

/** What the chat's cards are drawn from is the text of a tool's result, the one part a reopened chat
 *  still has. So the two tools that leave a card ask the host for what it uses beside the command's
 *  own keys (the icon and access list of an install, whether an open made the extension ready),
 *  which comes under `labels`, and lay it over the result. Every other tool asks for nothing and
 *  returns the command's own keys. */
const CARD_COMMANDS: ReadonlySet<string> = new Set(['add', 'open'])
function withLabelsLaidOver(result: unknown): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result
  const { labels, ...reference } = result as Record<string, unknown>
  return labels && typeof labels === 'object' && !Array.isArray(labels) ? { ...reference, ...(labels as Record<string, unknown>) } : result
}

/** The screenshot as an image part plus its findings as text, so a model
 *  without images still gets errors, failed loads and the outline. */
async function screenshotResult(result: unknown) {
  const shot = (result ?? {}) as { path?: unknown; width?: unknown; height?: unknown; errors?: unknown; loadFailures?: unknown; outline?: unknown; blank?: unknown; timedOut?: unknown }
  const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = []
  let attachedSize: { width: number; height: number } | undefined
  let imageError: string | undefined
  if (typeof shot.path === 'string') {
    // An empty image fails the model's whole request, so only a file with bytes is sent.
    try {
      const png = await readFile(shot.path)
      if (png.length > 0 && typeof shot.width === 'number' && typeof shot.height === 'number') {
        if (Math.max(shot.width, shot.height) > 3000) {
          const image = await resizeImage(png, 'image/png', { maxWidth: 3000, maxHeight: 3000 })
          if (image) { content.push({ type: 'image', data: image.data, mimeType: image.mimeType }); attachedSize = { width: image.width, height: image.height } }
          else imageError = 'The screenshot could not be resized for the model; see the screenshot path for the original file.'
        } else { content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }); attachedSize = { width: shot.width, height: shot.height } }
      }
    }
    catch { imageError = 'The screenshot could not be read or resized for the model; see the screenshot path for the original file.' }
  }
  const findings = JSON.stringify({ path: shot.path, width: shot.width, height: shot.height, attachedSize, imageError, errors: shot.errors ?? [], loadFailures: shot.loadFailures ?? [],
    outline: shot.outline ?? '', ...(shot.blank || !shot.outline ? { blank: true, note: cliText('packExtensions.blankOutline') } : {}), timedOut: shot.timedOut ?? false })
  content.push({ type: 'text', text: findings })
  return { content, details: result }
}

/** The host took the call and hasn't answered within the agent's network limit: it may still do it.
 *  That isn't a host that can't be reached. */
function unanswered(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause as { code?: unknown } | undefined : undefined
  return cause?.code === 'UND_ERR_HEADERS_TIMEOUT' || cause?.code === 'UND_ERR_BODY_TIMEOUT'
}

export default function (pi: ExtensionAPI) {
  type IndexRow = { id: string; name: string; version: number; whenToUse: string }
  let index: IndexRow[] | undefined
  let cursor: string | undefined
  pi.on('before_agent_start', async (event, ctx) => {
    const active = pi.getActiveTools()
    if (!EXTENSION_TOOL_NAMES.some(name => active.includes(name))) return
    const systemPrompt = `${event.systemPrompt}\n\n${EXTENSIONS_SECTION}`
    const api = process.env[ENV_NAMES.API], token = process.env[ENV_NAMES.TOKEN]
    if (!api || !token) return {systemPrompt}
    try {
      const saved = (ctx?.sessionManager?.getEntries?.() ?? []).findLast(entry => (entry.type === 'custom_message' || entry.type === 'custom') && entry.customType === 'extension-index')
      const savedState = (saved?.type === 'custom_message' ? saved.details : saved?.type === 'custom' ? saved.data : undefined) as {rows?: IndexRow[]; changeCursor?: string} | undefined
      const savedCursor = savedState?.changeCursor
      const response = await fetch(api,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...(process.env[ENV_NAMES.ACTOR_TOKEN] && {[BRAND.pinned.actorHeader]:process.env[ENV_NAMES.ACTOR_TOKEN]!})},body:JSON.stringify({method:'cate.extension.list',args:{forChatIndex:true,changeCursor:cursor ?? savedCursor,...(!index && savedState?.rows && {known:savedState.rows})}})})
      const envelope = await response.json() as {result?:{extensions?:IndexRow[];changes?:unknown[];changeCursor?:string}}
      const rows = envelope.result?.extensions
      if (!Array.isArray(rows)) return {systemPrompt}
      // The initial list and subsequent change notes are conversation messages. The stable
      // prompt and its cached tokens are independent of the installed extensions. The host
      // words the notes: a resumed chat sends the index it last saw (`known`) so the host can.

      const previous = index ?? savedState?.rows
      index = rows
      const changes = Array.isArray(envelope.result?.changes) ? envelope.result.changes.filter((note:unknown):note is string=>typeof note === 'string') : []
      cursor = envelope.result?.changeCursor ?? cursor ?? savedCursor
      // An empty workspace contributes zero index lines. Remember its cursor across
      // restarts without sending the model an extra user turn containing only a heading.
      if (!previous && !rows.length) {
        pi.appendEntry('extension-index', {rows, changeCursor:cursor})
        return {systemPrompt}
      }
      if (previous && !changes.length) return {systemPrompt}
      const content = previous ? cliText('agentExtensions.changed', { changes: changes.join(' ') })
        : [cliText('actionHelp.extensions'),...rows.map(row=>`${row.id}  ${row.whenToUse.trim().split(/(?<=[.!?])\s|\n/)[0]}`)].join('\n')
      return {systemPrompt,message:{customType:'extension-index',content,display:false,details:{rows,changeCursor:cursor}}}
    } catch { return {systemPrompt} }
  })
  for (const [command, definition] of COMMANDS) {
    const name = `extension_${command}`
    const card = CARD_COMMANDS.has(command)
    pi.registerTool({
      name, label: name, description: definition.description, parameters: commandParameters(definition),
      // Calls made together run side by side unless one asks to run in order. An add beside an edit
      // of the same folder would check the files as they were before the edit.
      ...(command === 'add' && { executionMode: 'sequential' as const }),
      async execute(_id, args, signal) {
        let result: unknown
        const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
        if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: name })
        else {
          try {
            const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: `cate.extension.${command}`, args: card ? { ...(args as Record<string, unknown>), withLabels: true } : args }), signal })
            const envelope = await response.json() as { result?: unknown }
            result = card ? withLabelsLaidOver(envelope.result ?? envelope) : envelope.result ?? envelope
          } catch (error) {
            if (signal?.aborted) throw error
            result = unanswered(error) ? toolFailure('still-working', cliText('agentExtensions.stillWorking'), { action: name, cause: error })
              : toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), { action: name, cause: error })
          }
        }
        if (command === 'call' && result && typeof result === 'object' && 'code' in result && result.code === 'invalid-input') {
          const target = args as { extension?: string; action?: string }
          const message = 'message' in result ? String(result.message) : cliText('agentExtensions.invalidInput')
          throwToolFailure(completeToolFailure({ ...result, message: cliText('agentExtensions.describeHint', { message, extension: String(target.extension), action: String(target.action) }) }, { action: name, fallbackMessage: message }))
        }
        refuse(result, name)
        if (command === 'describe' && result && typeof result === 'object' && 'help' in result) result = result.help
        return command === 'screenshot' ? screenshotResult(result) : { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result }
      },
    })
  }
}
