// Test Plan: external-tools §4.3.5
import { expect, test } from 'vitest'
import { parsePaste } from './pasteParse'

test('T-U-21a.3.08 parses single and multiple MCP servers and marks both kinds of secrets', () => {
  const result = parsePaste(JSON.stringify({ mcpServers: {
    Sample: { command: 'npx', args: ['example'], env: { SAMPLE_KEY: 'example-secret', REGION: 'eu' } },
    Web: { url: 'https://example.invalid/mcp', headers: { 'X-Custom': 'Bearer example-token' } },
  } }))
  expect(result).toMatchObject({ tools: [
    { record: { id: 'sample', env: { SAMPLE_KEY: { secret: true }, REGION: { secret: false, value: 'eu' } } }, credentials: { 'env:SAMPLE_KEY': 'example-secret' } },
    { record: { id: 'web', headers: { 'X-Custom': { secret: true } } }, credentials: { 'header:X-Custom': 'Bearer example-token' } },
  ] })
  expect(parsePaste('{"name":"Solo","command":"uvx"}')).toMatchObject({ tools: [{ record: { id: 'solo', kind: 'program' } }] })
})

test('T-U-21a.3.09 reports the line and column of invalid JSON', () => {
  expect(parsePaste('{\n  "name": ,\n}')).toStrictEqual({
    error: { key: 'externalTools:paste.parseError', params: { line: 2, column: 11 } },
  })
})

test('T-U-21a.3.10 redirects the official Brave and Firecrawl MCP configurations to the built-ins', () => {
  expect(parsePaste('{"command":"npx","args":["-y","@brave/brave-search-mcp-server"]}')).toMatchObject({ tools: [{ builtIn: 'brave' }] })
  expect(parsePaste('{"url":"https://mcp.firecrawl.dev/mcp"}')).toMatchObject({ tools: [{ builtIn: 'firecrawl' }] })
})
