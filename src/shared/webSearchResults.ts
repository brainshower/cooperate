// =============================================================================
// Web searches in a Pi transcript: which tool calls are searches, and what came
// back. Pi searches the web with `cate search "…"` through its terminal tool,
// or with a web search MCP server's tool (Brave's, the one in use). The chat's
// search rows and workspace search's chat index both read them here.
// =============================================================================

import { toSearchMarkdown } from './search/markdown'
import { BRAND } from './brand'

export interface WebSearchCall {
  query: string
  via: 'cli' | 'mcp'
  /** The provider named in the call (`--provider`, or the MCP server's). */
  provider?: string
  /** The terminal command, for a search run through the terminal. */
  command?: string
  /** Settings that narrowed the search, as short labels ("Past month", "US"). */
  settings: string[]
  /** Results asked for, when the call names a number. */
  limit?: number
}

/** `crumb` replaces the site path under the title (a page section's place on its page). */
export interface WebHit { title: string; url: string; snippet?: string; content?: string; favicon?: string; crumb?: string }
export interface WebResults { provider?: string; hits: WebHit[] }

export interface WorkspaceSearchCall { query: string; command: string; mode?: string; limit?: number }

// -----------------------------------------------------------------------------
// Shell commands
// -----------------------------------------------------------------------------

/** Splits a shell command into simple commands, each a list of words, with
 *  quotes removed. Enough for reading `cate …` invocations; not a shell. */
export function shellCommands(command: string): string[][] {
  const commands: string[][] = [[]]
  let word = '', quote: '"' | "'" | null = null, inWord = false
  const end = () => { if (inWord) commands.at(-1)!.push(word); word = ''; inWord = false }
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < command.length && '"\\$`'.includes(command[i + 1])) word += command[++i]
      else word += ch
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; inWord = true; continue }
    if (ch === '\\' && i + 1 < command.length) { word += command[++i]; inWord = true; continue }
    if (/\s/.test(ch)) { end(); continue }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n') {
      end()
      if (commands.at(-1)!.length) commands.push([])
      if ((ch === '|' || ch === '&') && command[i + 1] === ch) i++
      continue
    }
    word += ch; inWord = true
  }
  end()
  return commands.filter(words => words.length)
}

/** The CLI command word, bare or as a path (`/usr/local/bin/<command>`). */
const CLI_WORD = new RegExp(`(^|/)${BRAND.pinned.cliCommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
export const isCate = (word: string | undefined) => !!word && CLI_WORD.test(word)
export const commandOf = (args: unknown): string => {
  const value = args && typeof args === 'object' ? (args as Record<string, unknown>).command ?? (args as Record<string, unknown>).cmd : undefined
  return typeof value === 'string' ? value : ''
}
export const isShellTool = (name: string) => ['bash', 'shell', 'run_terminal_command'].includes(name.toLowerCase())

/** Finds `cate <path…>` in a command and returns the words after it. */
export function cateWords(command: string, path: string[]): string[] | undefined {
  for (const words of shellCommands(command)) {
    const at = words.findIndex(isCate)
    if (at < 0) continue
    if (path.every((part, i) => words[at + 1 + i] === part)) return words.slice(at + 1 + path.length)
  }
  return undefined
}

/** Reads flags out of the words after a command; the rest is the query. */
function readFlags(words: string[], valued: Set<string>): { query: string; flags: Map<string, string | true> } {
  const flags = new Map<string, string | true>()
  const rest: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word.startsWith('--')) {
      const [name, inline] = word.split(/=(.*)/s)
      if (inline !== undefined) flags.set(name, inline)
      else if (valued.has(name) && i + 1 < words.length) flags.set(name, words[++i])
      else flags.set(name, true)
    } else if (/^[0-9]?>/.test(word) || word === '2>&1') {
      // A redirect ends the query.
      break
    } else rest.push(word)
  }
  return { query: rest.join(' '), flags }
}

const positiveInt = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isInteger(n) && n > 0 ? n : undefined
}

// -----------------------------------------------------------------------------
// Web search calls
// -----------------------------------------------------------------------------

/** The web search a tool call makes, or undefined when it is not one. */
export function webSearchCall(name: string, args: unknown): WebSearchCall | undefined {
  if (isShellTool(name)) {
    const command = commandOf(args)
    const words = cateWords(command, ['search'])
    if (!words) return undefined
    const { query, flags } = readFlags(words, new Set(['--provider', '--limit']))
    if (!query) return undefined
    const provider = typeof flags.get('--provider') === 'string' ? String(flags.get('--provider')) : undefined
    return { query, via: 'cli', command: command.trim(), provider, settings: [], limit: positiveInt(flags.get('--limit')) }
  }
  return mcpWebSearchCall(name, args)
}

/** A `cate workspace search` run through the terminal, or undefined. */
export function workspaceSearchCall(name: string, args: unknown): WorkspaceSearchCall | undefined {
  if (!isShellTool(name)) return undefined
  const command = commandOf(args)
  const words = cateWords(command, ['workspace', 'search'])
  if (!words) return undefined
  const { query, flags } = readFlags(words, new Set(['--limit', '--cursor', '--include', '--exclude']))
  if (!query) return undefined
  const mode = ['--rank', '--regex', '--literal', '--files'].find(flag => flags.has(flag))?.slice(2)
  return { query, command: command.trim(), mode, limit: positiveInt(flags.get('--limit')) }
}

// -----------------------------------------------------------------------------
// Web search results
// -----------------------------------------------------------------------------

// Plain text: tags dropped (not turned into Markdown), entities decoded.
const clean = (value: unknown): string => typeof value === 'string' ? toSearchMarkdown(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : ''
const httpUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  try { const url = new URL(value.trim()); return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined } catch { return undefined }
}

function hitFrom(value: unknown): WebHit | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  const url = httpUrl(item.url ?? item.link)
  if (!url) return undefined
  const meta = item.meta_url && typeof item.meta_url === 'object' ? item.meta_url as Record<string, unknown> : {}
  const profile = item.profile && typeof item.profile === 'object' ? item.profile as Record<string, unknown> : {}
  const favicon = httpUrl(meta.favicon ?? item.favicon ?? profile.img)
  const snippet = clean(item.snippet ?? item.description)
  return {
    title: clean(item.title) || url,
    url,
    ...(snippet ? { snippet } : {}),
    ...(typeof item.content === 'string' && item.content.trim() ? { content: item.content.trim() } : {}),
    ...(favicon ? { favicon } : {}),
  }
}

function fromJson(value: unknown): WebResults | undefined {
  if (Array.isArray(value)) {
    const hits = value.map(hitFrom).filter((hit): hit is WebHit => !!hit)
    return hits.length || !value.length ? { hits } : undefined
  }
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const provider = typeof record.provider === 'string' ? record.provider : undefined
  for (const list of [record.results, (record.web as Record<string, unknown> | undefined)?.results, record.items]) {
    if (Array.isArray(list)) return { provider, hits: list.map(hitFrom).filter((hit): hit is WebHit => !!hit) }
  }
  const single = hitFrom(record)
  return single ? { hits: [single] } : undefined
}

/** The longest JSON value at the start of `text`, ignoring trailing notes. */
function leadingJson(text: string): unknown {
  const start = text.search(/[[{]/)
  if (start < 0) return undefined
  const body = text.slice(start)
  try { return JSON.parse(body) } catch { /* trailing text */ }
  // A few closing brackets from the end cover a trailing exit-code note.
  let tries = 0
  for (let end = body.length; end > 0 && tries < 20; end--) {
    if (body[end - 1] !== '}' && body[end - 1] !== ']') continue
    tries++
    try { return JSON.parse(body.slice(0, end)) } catch { /* keep shrinking */ }
  }
  return undefined
}

/** `cate search` human output: a header, then "1. Title / URL / snippet" blocks. */
function fromCliText(text: string): WebResults | undefined {
  const lines = text.split('\n')
  const provider = lines.map(line => /^provider:\s*(\S+)/.exec(line)?.[1]).find(Boolean)
  if (lines.some(line => line.trim() === '(no results)')) return { provider, hits: [] }
  const hits: WebHit[] = []
  for (let i = 0; i < lines.length; i++) {
    const head = /^\d+\.\s+(.*)$/.exec(lines[i])
    const url = head ? httpUrl(lines[i + 1]?.trim()) : undefined
    if (!head || !url) continue
    const rest: string[] = []
    let j = i + 2
    for (; j < lines.length && /^\s{2,}\S/.test(lines[j]); j++) if (!/^\s*content: \d+ chars/.test(lines[j])) rest.push(lines[j].trim())
    const snippet = clean(rest.join(' '))
    hits.push({ title: clean(head[1]) || url, url, ...(snippet ? { snippet } : {}) })
    i = j - 1
  }
  return hits.length || provider ? { provider, hits } : undefined
}

/** "Title: … / URL: … / Description: …" blocks, as some older MCP search servers print. */
function fromLabelledText(text: string): WebResults | undefined {
  const hits: WebHit[] = []
  for (const block of text.split(/\n\s*\n/)) {
    const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(block)?.[1]
    const hit = hitFrom({ title: field('Title'), url: field('URL'), description: field('Description') })
    if (hit) hits.push(hit)
  }
  return hits.length ? { hits } : undefined
}

/** Reads the results out of what the search returned. Undefined when the text
 *  holds no recognisable result list (an error, or an unknown format). */
export function parseWebResults(text: string | undefined): WebResults | undefined {
  if (!text?.trim()) return undefined
  const cli = fromCliText(text)
  if (cli) return cli
  // One JSON object per line.
  const lines = text.split('\n').map(line => { try { return hitFrom(JSON.parse(line)) } catch { return undefined } }).filter((hit): hit is WebHit => !!hit)
  if (lines.length > 1) return { hits: lines }
  const json = fromJson(leadingJson(text))
  if (json) return json
  return fromLabelledText(text)
}

/** Workspace search JSON printed to the terminal: `{ hits: [...] , cursor? }`. */
export function parseWorkspaceSearchOutput(text: string | undefined): Record<string, unknown> | undefined {
  const value = text ? leadingJson(text) : undefined
  return value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).hits) ? value as Record<string, unknown> : undefined
}

// -----------------------------------------------------------------------------
// MCP web search tools. Brave's MCP server is the one in use, so this names it;
// it is an outside server's tool names, not one of CoOperate's own search
// providers (those live in src/shared/search/providers).
// -----------------------------------------------------------------------------

const BRAVE_TOOL = /(^|_)brave_(web|news|local|video|image)_search$/
const FRESHNESS: Record<string, string> = { pd: 'Past day', pw: 'Past week', pm: 'Past month', py: 'Past year' }

function mcpArgs(name: string, args: unknown): { tool: string; args: Record<string, unknown> } | undefined {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  if (BRAVE_TOOL.test(name)) return { tool: name, args: record }
  return undefined
}

/** The web search an MCP tool call makes, or undefined when it is not one. */
export function mcpWebSearchCall(name: string, args: unknown): WebSearchCall | undefined {
  const mcp = mcpArgs(name, args)
  if (!mcp) return undefined
  const query = String(mcp.args.query ?? mcp.args.q ?? '').trim()
  if (!query) return undefined
  const settings: string[] = []
  const kind = /brave_(\w+?)_search$/.exec(mcp.tool)?.[1]
  if (kind && kind !== 'web') settings.push(kind[0].toUpperCase() + kind.slice(1))
  if (typeof mcp.args.freshness === 'string') settings.push(FRESHNESS[mcp.args.freshness] ?? mcp.args.freshness)
  if (typeof mcp.args.country === 'string' && mcp.args.country.toUpperCase() !== 'ALL') settings.push(mcp.args.country.toUpperCase())
  return { query, via: 'mcp', provider: 'brave', settings, limit: positiveInt(mcp.args.count) }
}
