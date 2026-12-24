import { refuseOnFailure, toolFailure } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

/** Phase 12.1 W1/W7: workspace search for Pi agents. Each tool forwards to the
 *  host's existing `cate.workspace.*` method, which keeps the CLI permission
 *  (`cliWorkspaceReadEnabled`) and records reads in the agent's files list. */
export const WORKSPACE_TOOL_NAMES = ['workspace_search', 'workspace_read', 'workspace_outline']
export const WORKSPACE_SECTION = [
  '## Workspace files',
  '',
  '- Do not write paths for files you made or changed unless asked.',
  '- `workspace_search` searches the files in this workspace, including the text inside PDF, Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, CSV and HTML files. Each hit gives a `path`, a `section` handle, a section label and a snippet.',
  '- The default `rank` mode orders matching sections by relevance to your words. Use `literal` for an exact phrase, `regex` for a pattern, and `filename` to match file names instead of contents. Narrow a search with `includes` and `excludes` globs, such as `*.pdf`.',
  '- Results come a page at a time. When a result has a `cursor`, more hits exist: repeat the same search with that `cursor` to get the next page.',
  '- Choose how to read a document by what you already know:',
  '  - From a search hit: `workspace_read` with the hit\'s `path` and `section`. You already know where the answer is, so read just that section.',
  '  - A long document whose relevant part you don\'t know yet: `workspace_outline` first, then `workspace_read` the sections you need. Reading a whole long document fills your context with text you won\'t use.',
  '  - A short document you need in full: `workspace_read` without `section`, which returns the whole document.',
  '- `read`, `grep` and `find` cannot see inside PDF and Office documents. Use these tools for those files, and keep the others for plain text.',
  '- Search also covers Kanban boards and knowledge maps, wherever they are saved: boards, cards, maps, map items, their descriptions, link notes and comments. A hit from one has an `item` field: its `kind` (`board`, `card`, `map`, `mapItem`), its `container` board or map, its `id` and `title`, its `location` (column or parent item), and the `part` that matched; a comment hit adds the comment\'s `index`, `author` and time. Follow such a hit with the board and map tools (`board_*`, `map_*`), not `workspace_read`.',
  '- Search also finds artifacts by their label (never by what is inside them). An artifact hit has an `artifact` field with its `id` and `label`, and no path or snippet. Follow it with the artifact tools (`artifact_open`, `artifact_show`), not `workspace_read`.',
  '- Search also covers what the installed extensions keep in this workspace: the text and the field values of every record of every item (numbers are not searched), wherever it is saved, and each item by its own name. A record hit has an `item` field with the item\'s `id`, its `extension` and its `kind` (plus its `name`, the record\'s kind and summary, and the `part` that matched: `body` or a field name) and a `record` field with the record\'s id; its section label reads `<record kind> · <item name>`. A hit for an item itself (its name matched) has the `item` field with `id`, `extension`, `kind` and `name` and no `record`; its section label is the item\'s kind. Follow such hits with the data tools (`data_read` with the item and the record, `data_show` with the item), not `workspace_read`.',
  '- Tell an extension hit from a board or map hit by its fields, never by `item.kind`. An extension hit\'s `item` always has `extension` (the extension\'s id) and never `container`; a board or map hit\'s `item` always has `container` and never `extension`. On an extension hit `item.kind` is the extension\'s own word for its items and can be any word, `board` or `map` included, so a hit with `item.kind: "board"` and an `extension` is that extension\'s item, not a Kanban board: use the data tools on it, never `board_*` or `map_*`. `kinds` and `kindCounts` count it as `extension`.',
  '- `kinds` narrows a search to `file`, `board`, `map`, `chat`, `artifact` or `extension` results; `kindCounts` in the result says how many of each matched, and `extensions` how many each extension has. With `kinds: ["extension"]`, `extensions` (a list of extension ids) narrows the search to those extensions. Archived chats (including closed quick chats), boards, cards, maps and items, and the records of archived extension items, are left out unless you pass `includeArchived: true`.',
  '- When `stats.indexing` is in a result, files are still being read into the search index, so results may be incomplete: tell the user and search again shortly. `stats.onlineOnly` counts files kept only in cloud storage (not on this computer); search does not cover them.',
  `- These tools cover this workspace only. \`${BRAND.pinned.cliCommand} search\` searches the web.`,
  '- When the user explicitly asks to see an item, use `show_target` with its exact id after finding it. It supports panels, browser refs, terminal text, files (a video or audio file at a time, with `at`), artifacts, boards and cards, maps and nodes, and extension items and records. Check the result before saying a specific item is visible; do not change the item to highlight it.',
].join('\n')

/** Added when this workspace lets agents search its past chats. */
export const CHAT_SEARCH_SECTION = [
  '- Search also covers past chats in this workspace: their titles, what the user wrote, the replies, and the titles and addresses of pages read and web search results. A chat hit has a `chat` field: its `id`, `link`, `title`, `parent` chat for a worker, the `part` that matched (`title`, `user`, `reply`, `webResult`, `pageRead`), its `author` and time `at`. Use `kinds: ["chat"]` to search only chats.',
  '- To read the conversation around a chat hit, call `workspace_read` with the hit\'s `path` and `section`: it returns that message with the three before and after.',
  '- What the user wrote in an earlier chat records what they wanted then; check whether it still applies before acting on it.',
].join('\n')

/** Asks the host whether this workspace lets agents search its chats. */
async function chatSearchAllowed(): Promise<boolean> {
  const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
  if (!api || !token) return false
  try {
    const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'cate.workspace.chatSearch', args: {} }), signal: AbortSignal.timeout(2000) })
    const envelope = await response.json() as { result?: { enabled?: unknown } }
    return envelope.result?.enabled === true
  } catch { return false }
}

const path = () => Type.String({ minLength: 1, description: 'Workspace-relative path, or a path from a search hit.' })
const globs = (description: string) => Type.Optional(Type.Array(Type.String({ minLength: 1 }), { description }))

/** Pi sees the read's text once: the section list carries handles and labels,
 *  not a second copy of each section's text. */
function modelView(name: string, result: unknown): unknown {
  if (name !== 'workspace_read' || !result || typeof result !== 'object') return result
  const read = result as { sections?: Array<Record<string, unknown>> }
  if (!Array.isArray(read.sections)) return result
  return { ...read, sections: read.sections.map(({ text: _text, ...section }) => section) }
}

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = new Set(pi.getActiveTools())
    if (!WORKSPACE_TOOL_NAMES.some(name => active.has(name)) && !active.has('show_target')) return
    const chats = await chatSearchAllowed() ? `\n${CHAT_SEARCH_SECTION}` : ''
    return { systemPrompt: `${event.systemPrompt}\n\n${WORKSPACE_SECTION}${chats}` }
  })
  const tools = [
    { name: 'show_target', method: 'cate.show', description: 'When the user asks to see something, bring its panel into view and reveal its item when supported. Use exact IDs from search or list. For board and map, id is the container id and itemId is the card or node id; for extension, id is the item id and itemId is the record id; for terminal, id is the panel id and itemId is text to find; for browser, id is the panel id and itemId is a fresh browser snapshot ref; for file, id is its workspace path; line is optional for text and page is optional for PDFs; for a video or audio file, at is the time to show it at, paused (seconds, or a time like 1:05 or 0:05:03). The result reports whether the panel and target were shown.', parameters: Type.Object({
      kind: Type.Union([Type.Literal('panel'), Type.Literal('board'), Type.Literal('map'), Type.Literal('extension'), Type.Literal('file'), Type.Literal('artifact'), Type.Literal('terminal'), Type.Literal('browser')]),
      id: Type.String({ minLength: 1 }),
      itemId: Type.Optional(Type.String({ minLength: 1 })),
      line: Type.Optional(Type.Integer({ minimum: 1 })),
      page: Type.Optional(Type.Integer({ minimum: 1 })),
      at: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.String({ minLength: 1 })])),
    }, { additionalProperties: false }) },
    { name: 'workspace_search', method: 'cate.workspace.search', description: 'Search the files in this workspace, including the text inside PDFs and Office documents, and its Kanban boards and knowledge maps (cards, map items and their comments), and the records the installed extensions keep. Returns hits with path, section handle, section label and snippet, a page at a time; a board or map hit also has an item field, and a hit in an extension\'s data has an item field (id, extension, kind, name) and, for a record, a record field (an item found by its own name has none). The extension field is what marks an extension\'s hit: its item kind is the extension\'s own word and may also read board or map. A cursor in the result means more hits exist.', parameters: Type.Object({
      query: Type.String({ minLength: 1 }),
      mode: Type.Optional(Type.Union([Type.Literal('rank'), Type.Literal('literal'), Type.Literal('regex'), Type.Literal('filename')], { description: 'rank (default): relevance; literal: exact phrase; regex: pattern; filename: match file names.' })),
      includes: globs('Only files matching these globs, such as *.pdf.'),
      excludes: globs('Skip files matching these globs.'),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: 'Hits per page (default 20).' })),
      cursor: Type.Optional(Type.String({ minLength: 1, description: 'The cursor from the previous page of the same search.' })),
      matchCase: Type.Optional(Type.Boolean()),
      wholeWord: Type.Optional(Type.Boolean()),
      kinds: Type.Optional(Type.Array(Type.Union([Type.Literal('file'), Type.Literal('board'), Type.Literal('map'), Type.Literal('chat'), Type.Literal('artifact'), Type.Literal('extension')]), { minItems: 1, description: 'Only these kinds of results: file, board (boards and cards), map (maps and map items), chat (past chats, when the workspace allows it), artifact (artifacts, by label), extension (the records installed extensions keep). Default: all.' })),
      extensions: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description: 'With kinds ["extension"]: only the records of these extensions, by id.' })),
      includeArchived: Type.Optional(Type.Boolean({ description: 'Also return archived chats (including closed quick chats), boards, cards, maps and map items, and the records of archived extension items.' })),
    }) },
    { name: 'workspace_read', method: 'cate.workspace.read', description: 'Read a workspace file as text, including PDFs and Office documents. Pass a section handle from workspace_outline or a search hit to read only that section. With a chat hit\'s path and section, returns that message and the three before and after.', parameters: Type.Object({ path: path(), section: Type.Optional(Type.String({ minLength: 1 })) }) },
    { name: 'workspace_outline', method: 'cate.workspace.outline', description: "List a workspace document's sections (pages, headings, slides, sheets) with their handles, without their text.", parameters: Type.Object({ path: path() }) },
  ]
  for (const tool of tools) pi.registerTool({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
    async execute(_id, params, signal) {
      let result: unknown
      const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: tool.name })
      else {
        try {
          const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: tool.method, args: params }), signal })
          const envelope = await response.json() as { result?: unknown }
          result = envelope.result ?? envelope
        } catch (error) {
          if (signal?.aborted) throw error
          result = toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), { action: tool.name, cause: error })
        }
      }
      // A host refusal or failure (`{ ok: false }` or `{ error }`) is thrown,
      // so Pi records the call as failed, as cate-map and cate-browser do.
      refuseOnFailure(result, { action: tool.name, fallbackMessage: cliText('toolFailure.failed', { action: tool.name }) })
      return { content: [{ type: 'text' as const, text: JSON.stringify(modelView(tool.name, result)) }], details: result }
    },
  })
}
