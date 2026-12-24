import { describe, expect, it } from 'vitest'
import type { CodingMessage } from './codingStore'
import { agentReads, comparableUrl, parseWebResults, parseWorkspaceSearchOutput, providerLabel, shellCommands, urlCrumbs, webSearchCall, workspaceSearchCall } from './searchActivity'
import { SEARCH_PROVIDERS } from '../../shared/search/providers'

// Providers come from the registry: only the adapters name one (REQ-010, T-U-063).
const [CONTENT_PROVIDER, SNIPPET_PROVIDER] = SEARCH_PROVIDERS

const CLI_OUTPUT = `provider: ${SNIPPET_PROVIDER.id}
queries: 3

1. How small firms put <strong>agents</strong> to work
   https://hbr.org/2026/09/small-firms-agents
   Survey of 400 firms: research &amp; proposal drafting.

2. Ask HN: Agents for non-engineering work?
   https://news.ycombinator.com/item?id=45512093
   We run one for vendor research.
   content: 4210 chars (use --json)`

describe(webSearchCall, () => {
  it('reads cooperate search from a terminal command, with its flags', () => {
    expect(webSearchCall('bash', { command: `cooperate search "AI agents non-coding" --limit 10 --provider ${SNIPPET_PROVIDER.id}` }))
      .toMatchObject({ query: 'AI agents non-coding', via: 'cli', provider: SNIPPET_PROVIDER.id, limit: 10 })
    expect(webSearchCall('bash', { command: 'cd /tmp && cooperate search agents for ops 2>&1 | head -40' })?.query).toBe('agents for ops')
  })
  it('ignores other cooperate commands and plain commands', () => {
    expect(webSearchCall('bash', { command: 'cooperate browser search "pricing"' })).toBeUndefined()
    expect(webSearchCall('bash', { command: 'cooperate workspace search "pricing"' })).toBeUndefined()
    expect(webSearchCall('bash', { command: 'grep -rn search src' })).toBeUndefined()
    expect(webSearchCall('read', { path: 'search.md' })).toBeUndefined()
  })
  it('leaves MCP tools that are not web searches alone (mcpWebSearch.test.tsx covers the rest)', () => {
    expect(webSearchCall('mcp', { tool: 'github_search', args: '{"query":"q1"}' })).toBeUndefined()
  })
})

describe(providerLabel, () => {
  it('names a provider as its adapter does, whatever the case', () => {
    expect(providerLabel(SNIPPET_PROVIDER.id)).toBe(SNIPPET_PROVIDER.label)
    expect(providerLabel(CONTENT_PROVIDER.id.toUpperCase())).toBe(CONTENT_PROVIDER.label)
  })
  it('shows an unknown provider as written, and nothing for none', () => {
    expect(providerLabel('someone-else')).toBe('someone-else')
    expect(providerLabel(undefined)).toBeUndefined()
  })
})

describe(workspaceSearchCall, () => {
  it('reads cooperate workspace search with its mode', () => {
    expect(workspaceSearchCall('bash', { command: 'cooperate workspace search "proposal template" --literal --limit 20' }))
      .toMatchObject({ query: 'proposal template', mode: 'literal', limit: 20 })
    expect(workspaceSearchCall('bash', { command: 'cooperate search x' })).toBeUndefined()
  })
  it('reads the JSON the terminal printed, ignoring a trailing note', () => {
    expect(parseWorkspaceSearchOutput('{"hits":[{"path":"a.md"}],"cursor":"20"}\n\nCommand exited with code 0')?.hits).toStrictEqual([{ path: 'a.md' }])
    expect(parseWorkspaceSearchOutput('usage: cooperate workspace search')).toBeUndefined()
  })
})

describe(parseWebResults, () => {
  it('reads cooperate search output, cleaning the snippet text', () => {
    const results = parseWebResults(CLI_OUTPUT)!
    expect(results.provider).toBe(SNIPPET_PROVIDER.id)
    expect(results.hits).toStrictEqual([
      { title: 'How small firms put agents to work', url: 'https://hbr.org/2026/09/small-firms-agents', snippet: 'Survey of 400 firms: research & proposal drafting.' },
      { title: 'Ask HN: Agents for non-engineering work?', url: 'https://news.ycombinator.com/item?id=45512093', snippet: 'We run one for vendor research.' },
    ])
  })
  it('reads an empty result list as no results', () => {
    expect(parseWebResults(`provider: ${SNIPPET_PROVIDER.id}\nqueries: 1\n\n(no results)`)).toStrictEqual({ provider: SNIPPET_PROVIDER.id, hits: [] })
  })
  it('reads JSON shapes: cooperate search --json, a search API\'s web.results, plain arrays and one object per line', () => {
    expect(parseWebResults(JSON.stringify({ provider: CONTENT_PROVIDER.id, queryCount: 1, results: [{ title: 'A', url: 'https://a.com/x', snippet: 's', content: 'page' }] })))
      .toStrictEqual({ provider: CONTENT_PROVIDER.id, hits: [{ title: 'A', url: 'https://a.com/x', snippet: 's', content: 'page' }] })
    expect(parseWebResults(JSON.stringify({ web: { results: [{ title: 'B', url: 'https://b.com', description: 'd', meta_url: { favicon: 'https://imgs.example/b.png' } }] } }))!.hits[0])
      .toStrictEqual({ title: 'B', url: 'https://b.com/', snippet: 'd', favicon: 'https://imgs.example/b.png' })
    expect(parseWebResults('{"url":"https://c.com","title":"C"}\n{"url":"https://d.com","title":"D"}')!.hits.map(hit => hit.title)).toStrictEqual(['C', 'D'])
  })
  it('reads labelled blocks and skips links that are not web pages', () => {
    expect(parseWebResults('Title: E\nURL: https://e.com/page\nDescription: e text\n\nTitle: F\nURL: javascript:alert(1)')!.hits)
      .toStrictEqual([{ title: 'E', url: 'https://e.com/page', snippet: 'e text' }])
  })
  it('returns undefined for errors and unknown text', () => {
    expect(parseWebResults('missing-key: no search key is set')).toBeUndefined()
    expect(parseWebResults('')).toBeUndefined()
  })
})

describe('helpers', () => {
  it('splits shell commands on operators and respects quotes', () => {
    expect(shellCommands(`echo 'a; b' && cooperate search "x | y"; ls`)).toStrictEqual([['echo', 'a; b'], ['cooperate', 'search', 'x | y'], ['ls']])
  })
  it('builds a site path and a comparable URL', () => {
    expect(urlCrumbs('https://www.hbr.org/2026/09/a-title/extra')).toStrictEqual({ host: 'hbr.org', crumbs: ['2026', '09', 'a-title'] })
    expect(comparableUrl('https://WWW.Example.com/a/#top')).toBe('example.com/a')
    expect(comparableUrl('https://example.com/a?b=1')).toBe('example.com/a?b=1')
    expect(comparableUrl('file:///etc/hosts')).toBeUndefined()
  })
})

describe(agentReads, () => {
  const tool = (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}): CodingMessage =>
    ({ type: 'tool', id: name + JSON.stringify(args), toolCallId: 'c', name, args, status: 'success', ...extra }) as CodingMessage
  it('collects pages opened and files read, skipping failed calls', () => {
    const reads = agentReads([
      tool('browser_open', { url: 'https://hbr.org/2026/09/small-firms-agents/' }, { result: JSON.stringify({ url: 'https://www.hbr.org/final' }) }),
      tool('bash', { command: 'cooperate browser open https://news.ycombinator.com/item?id=1 --json' }),
      tool('browser_open', { url: 'https://failed.example' }, { status: 'error' }),
      tool('read', { path: 'docs/notes.md' }),
      tool('workspace_read', { path: '/ws/a.pdf' }),
    ])
    expect([...reads.urls].sort()).toStrictEqual(['hbr.org/2026/09/small-firms-agents', 'hbr.org/final', 'news.ycombinator.com/item?id=1'])
    expect(reads.paths).toStrictEqual(['docs/notes.md', '/ws/a.pdf'])
  })
})
