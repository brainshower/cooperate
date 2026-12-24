import { expect, test } from 'vitest'
import { parseWebResults, webSearchCall } from './webSearchResults'

test('T-U-008 web search calls and results are read in the shapes Pi produces', () => {
  expect(webSearchCall('mcp', { tool: 'brave_web_search', args: '{"query":"fly pricing"}' })).toBeUndefined()
  expect(webSearchCall('brave_web_search', { query: 'fly pricing' })).toMatchObject({ query: 'fly pricing', via: 'mcp' })
  expect(webSearchCall('bash', { command: 'cooperate search "fly pricing" --json' })).toMatchObject({ query: 'fly pricing', via: 'cli' })
  expect(webSearchCall('bash', { command: 'ls -la' })).toBeUndefined()

  const brave = parseWebResults(JSON.stringify({ web: { results: [{ title: 'Fly.io pricing', url: 'https://fly.io/docs/about/pricing', description: 'Plans' }] } }))
  expect(brave?.hits).toStrictEqual([expect.objectContaining({ title: 'Fly.io pricing', url: 'https://fly.io/docs/about/pricing' })])
  const text = parseWebResults(['provider: brave', 'queries: 1', '', '1. Render pricing', '   https://render.com/pricing', '   cheap'].join('\n'))
  expect(text?.hits).toStrictEqual([expect.objectContaining({ title: 'Render pricing', url: 'https://render.com/pricing' })])
  const json = parseWebResults(JSON.stringify({ results: [{ title: 'Railway', url: 'https://railway.app/pricing', snippet: 'x' }] }))
  expect(json?.hits.map(hit => hit.url)).toStrictEqual(['https://railway.app/pricing'])
  expect(parseWebResults('Error: rate limited')).toBeUndefined()
})
