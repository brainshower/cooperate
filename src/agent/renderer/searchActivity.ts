// =============================================================================
// Search rows in the Pi chat. Which tool calls are web or workspace searches,
// and what came back, is read in src/shared/webSearchResults.ts (re-exported
// here); this file adds the display helpers and what the agent went on to read.
// Nothing here changes what Pi sees.
// =============================================================================

import { searchProviderById } from '../../shared/search/providers'
import type { CodingMessage } from './codingStore'
import { cateWords, commandOf, isShellTool } from '../../shared/webSearchResults'
export * from '../../shared/webSearchResults'

// -----------------------------------------------------------------------------
// Display helpers
// -----------------------------------------------------------------------------

/** A provider's name as its adapter gives it; an unknown id as written. */
export const providerLabel = (id: string | undefined): string | undefined => id ? searchProviderById(id.toLowerCase())?.label ?? id : undefined

/** "hbr.org › 2026 › 09 › title": the site and up to three path parts. */
export function urlCrumbs(url: string): { host: string; crumbs: string[] } {
  try {
    const parsed = new URL(url)
    const parts = parsed.pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part) } catch { return part } })
    return { host: parsed.hostname.replace(/^www\./, ''), crumbs: parts.slice(0, 3) }
  } catch { return { host: url, crumbs: [] } }
}

/** A URL in the form used to match a result to a page the agent opened. */
export function comparableUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    const path = url.pathname.replace(/\/+$/, '')
    return `${url.hostname.replace(/^www\./, '').toLowerCase()}${path}${url.search}`
  } catch { return undefined }
}

// -----------------------------------------------------------------------------
// What the agent went on to read
// -----------------------------------------------------------------------------

export interface AgentReads { urls: Set<string>; paths: string[] }

const BROWSER_OPENS = new Set(['browser_open', 'browser_navigate'])
const FILE_READS = new Set(['read', 'view', 'workspace_read', 'workspace_outline'])

// Messages are replaced, not mutated, when they change, so each one is read once.
const readsByMessage = new WeakMap<CodingMessage, AgentReads>()

/** The pages a chat's agent opened and the files it read. Paths come back as
 *  written in the calls; callers resolve them against the workspace. */
export function agentReads(messages: CodingMessage[]): AgentReads {
  const urls = new Set<string>(), paths: string[] = []
  for (const message of messages) {
    let own = readsByMessage.get(message)
    if (!own) { own = messageReads(message); readsByMessage.set(message, own) }
    own.urls.forEach(url => urls.add(url))
    paths.push(...own.paths)
  }
  return { urls, paths }
}

function messageReads(message: CodingMessage): AgentReads {
  const urls = new Set<string>(), paths: string[] = []
  const addUrl = (value: unknown) => { const url = typeof value === 'string' ? comparableUrl(value) : undefined; if (url) urls.add(url) }
  if (message.type !== 'tool' || message.status === 'error' || message.status === 'denied') return { urls, paths }
  const args = message.args && typeof message.args === 'object' ? message.args as Record<string, unknown> : {}
  if (BROWSER_OPENS.has(message.name)) {
    addUrl(args.url)
    try {
      const result = JSON.parse(message.result ?? '') as Record<string, unknown>
      addUrl(result.url); addUrl((result.page as Record<string, unknown> | undefined)?.url)
    } catch { /* not JSON */ }
  } else if (FILE_READS.has(message.name)) {
    const path = args.path ?? args.file_path
    if (typeof path === 'string' && path) paths.push(path)
  } else if (isShellTool(message.name)) {
    const command = commandOf(args)
    for (const verb of ['open', 'navigate']) {
      const words = cateWords(command, ['browser', verb])
      words?.filter(word => !word.startsWith('--')).forEach(addUrl)
    }
  }
  return { urls, paths }
}
