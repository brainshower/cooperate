// Web searches through an MCP server's tool. Like mcpWebSearch.ts, this names
// Brave's MCP server tools; that is an outside server, not one of CoOperate's
// search providers, so the provider rule (T-U-063) lists both files as unrelated.

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, test } from 'vitest'
import type { ToolMessage } from './codingStore'
import { MessageRow } from './ChatMessageRow'
import { ActivityNavigationProvider } from './activityNavigation'
import { summarizeRun } from './activityGrouping'
import { mcpWebSearchCall } from './mcpWebSearch'
import { webSearchCall } from './searchActivity'

describe(mcpWebSearchCall, () => {
  it('reads Brave MCP tools, direct or through the proxy tool', () => {
    expect(mcpWebSearchCall('brave_web_search', { query: 'agentic accuracy', freshness: 'pm', country: 'us', count: 6 }))
      .toMatchObject({ query: 'agentic accuracy', via: 'mcp', provider: 'brave', settings: ['Past month', 'US'], limit: 6 })
    expect(mcpWebSearchCall('brave-search_brave_news_search', { query: 'agents' })?.settings).toStrictEqual(['News'])
    expect(mcpWebSearchCall('mcp', { tool: 'brave_web_search', args: '{"query":"q1"}' })).toBeUndefined()
  })

  it('reaches the chat through webSearchCall', () => {
    expect(webSearchCall('brave_web_search', { query: 'agents' })).toMatchObject({ query: 'agents', via: 'mcp' })
  })

  it('ignores other tools, empty queries and unreadable proxy arguments', () => {
    expect(mcpWebSearchCall('mcp', { tool: 'github_search', args: '{"query":"q1"}' })).toBeUndefined()
    expect(mcpWebSearchCall('brave_web_search', { query: '   ' })).toBeUndefined()
    expect(mcpWebSearchCall('mcp', { tool: 'brave_web_search', args: '{not json' })).toBeUndefined()
    expect(mcpWebSearchCall('brave_web_search', { query: 'q', count: -2, country: 'ALL' })).toMatchObject({ settings: [], limit: undefined })
  })
})

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const command = (cmd: string, result: string): ToolMessage => ({ type: 'tool', id: cmd, toolCallId: cmd, name: 'bash', args: { command: cmd }, status: 'success', result })

test('shows a Brave MCP search as a web search row and counts web searches apart from commands', () => {
  const mcp: ToolMessage = { type: 'tool', id: 'm', toolCallId: 'm', name: 'brave_web_search', args: { query: 'agentic accuracy', freshness: 'pm' }, status: 'success',
    result: JSON.stringify({ web: { results: [{ title: 'Hype Cycle', url: 'https://gartner.com/x', description: 'd' }] } }) }
  act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws"><MessageRow msg={mcp} isLast={false} /></ActivityNavigationProvider>))
  expect(host.querySelector('.activity-row')!.textContent).toBe('Searched web“agentic accuracy”1 result · Brave Search · MCP')
  const summary = summarizeRun([mcp, command('cooperate search "agents"', '1. A\n   https://a.example'), command('cooperate workspace search notes', '{"hits":[]}'), command('ls', 'ok')]
    .map(message => ({ entry: { messages: [message], start: 0 } })))
  expect(summary).toMatchObject({ webSearches: 2, searches: 1, commands: 1 })
})
