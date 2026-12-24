// Test Plan: provenance-foundations §4.3.3
import { BRAND } from '../../../shared/brand'
import { afterEach, expect, vi, test } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import register, { BROWSER_SECTION } from './index'
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
test('REQ030 supplies browser tools without shell and forwards existing host authority', async () => {
  const tools: Array<{ name: string; execute: (...args: unknown[]) => Promise<unknown> }> = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool as unknown as typeof tools[number]), on: () => {} } as unknown as ExtensionAPI)
  expect(tools.map(tool => tool.name)).toStrictEqual(['browser_open','browser_search','browser_read','browser_snapshot','browser_navigate','browser_click','browser_close'])
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN','test')
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ json: async () => ({ result: { ok: true } }) })); vi.stubGlobal('fetch',fetch)
  await tools[0].execute('call', { url: 'https://example.test' })
  // Phase 12 D4: browser_open asks the host to reuse the caller's own browser.
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toStrictEqual({ method: 'cate.browser.open', args: { url: 'https://example.test', newPanel: true, reuseOwn: true } })
  await tools.at(-1)!.execute('call', { panelId:'p' })
  expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toStrictEqual({ method: 'cate.panel.close', args: { panelId:'p', ifUnshared:true, panelType:'browser' } })
})

test('T-I-25.1.25 T-I-25.1.27 T-U-092 a browser call the host refuses reaches Pi as a failed call, with the refusal as its text; a success is unchanged', async () => {
  const tools: Array<{ name: string; execute: (...args: unknown[]) => Promise<{ content: { text: string }[]; details: unknown }> }> = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool as unknown as typeof tools[number]), on: () => {} } as unknown as ExtensionAPI)
  const named = (name: string) => tools.find(tool => tool.name === name)!
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const refusal = { ok: false, code: 'claim-held-by-human', message: 'The human owns this browser.' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: refusal }) })))
  // The refusal keeps its code and message and names the tool (24c REQ-071).
  const thrown = async (call: Promise<unknown>) => JSON.parse((await call.then(() => { throw new Error('resolved') }, (error: Error) => error)).message)
  for (const [name, args] of [['browser_open', { url: 'https://example.test' }], ['browser_navigate', { panelId: 'p', url: 'https://example.test' }], ['browser_click', { panelId: 'p', ref: '@e1' }], ['browser_close', { panelId: 'p' }]] as const) {
    await expect(thrown(named(name).execute('call', args))).resolves.toStrictEqual({ ...refusal, action: name, ...('panelId' in args ? { panelId: 'p' } : {}) })
  }
  for (const error of ['panel-not-in-window', 'no-such-browser', 'navigation-timeout', 'consent-denied', 'timeout']) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { error } }) })))
    await expect(thrown(named('browser_click').execute('call', { panelId: 'p', ref: '@e1' }))).resolves.toMatchObject({ ok: false, code: error, action: 'browser_click', panelId: 'p' })
  }
  // A success is unchanged: a string result verbatim, an object as JSON.
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: '# Page' }) })))
  await expect(named('browser_read').execute('call', { panelId: 'p' })).resolves.toStrictEqual({ content: [{ type: 'text', text: '# Page' }], details: '# Page' })
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: true, panelId: 'p' } }) })))
  await expect(named('browser_open').execute('call', { url: 'https://example.test' })).resolves.toStrictEqual({ content: [{ type: 'text', text: '{"ok":true,"panelId":"p"}' }], details: { ok: true, panelId: 'p' } })
  const page = { url: 'https://orbit.test/a?b=3', title: 'Violet', markdown: 'Body' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: page }) })))
  const read = await named('browser_read').execute('call', {})
  expect(read.details).toStrictEqual(page)
  expect(JSON.parse(read.content[0].text)).toStrictEqual(page)
  const search = await named('browser_search').execute('call', { query: 'Violet' })
  expect(search.details).toStrictEqual(page)
  expect(JSON.parse(search.content[0].text)).toStrictEqual(page)
  const blocked = { empty: true, reason: 'bot-challenge' }
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: blocked }) })))
  const challenge = await named('browser_read').execute('call', {})
  expect(challenge.details).toStrictEqual(blocked)
  expect(JSON.parse(challenge.content[0].text)).toStrictEqual(blocked)
  // Without a host connection the call fails, saying so.
  vi.stubEnv('COOPERATE_API', ''); vi.stubEnv('COOPERATE_TOKEN', '')
  await expect(thrown(named('browser_open').execute('call', { url: 'https://example.test' }))).resolves.toStrictEqual({ ok: false, code: 'host-unavailable', message: `${BRAND.name} host connection unavailable`, action: 'browser_open' })
})

test('T-U-12.D4.01 only an explicit newPanel asks for a second browser; the description reserves it for parallel work', async () => {
  const tools: Array<{ name: string; description: string; parameters: { properties: Record<string, unknown> }; execute: (...args: unknown[]) => Promise<unknown> }> = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool as unknown as typeof tools[number]), on: () => {} } as unknown as ExtensionAPI)
  const open = tools.find(tool => tool.name === 'browser_open')!
  expect(Object.keys(open.parameters.properties)).toStrictEqual(['url', 'name', 'newPanel', 'size'])
  expect(open.description).toContain('navigates it instead of opening another')
  expect(open.description).toContain('newPanel: true only to run parallel work')
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ json: async () => ({ result: { ok: true } }) })); vi.stubGlobal('fetch', fetch)
  await open.execute('call', { url: 'https://example.test', newPanel: true })
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toStrictEqual({ method: 'cate.browser.open', args: { url: 'https://example.test', newPanel: true } })
  const size = { width: 1280, height: 800 }
  await open.execute('call', { url: 'https://example.test', size })
  expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toStrictEqual({ method: 'cate.browser.open', args: { url: 'https://example.test', newPanel: true, reuseOwn: true, size } })
})

test('T-U-12.D2.02 appends the Browser section, with the Agent jar rules, only when a browser tool is active', async () => {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  let active: string[] = ['read']
  register({ registerTool: () => {}, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as unknown as ExtensionAPI)
  await expect(hooks.get('before_agent_start')!({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  active = ['browser_read']
  const prompt = (await hooks.get('before_agent_start')!({ systemPrompt: 'Base' }))!.systemPrompt
  expect(prompt).toBe(`Base\n\n${BROWSER_SECTION}`)
  for (const text of ['Every agent-opened panel shares one Agent jar.', 'A human login there serves every present and future agent until signed out in Browser settings.', 'There is no verb to borrow, copy or merge cookies.', 'Do not open a replacement', '`reason: claim-return-request`', '`reason: acquire`', '`reason: bot-challenge`', 'same `panelId`', 'fresh `browser_snapshot`', 'retry the read once', 'On Decline']) expect(prompt).toContain(text)
})

test('supplies keyword search and section read, including refresh and conflict validation', async () => {
  const tools: Array<{ name: string; execute: (...args: unknown[]) => Promise<unknown> }> = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool as unknown as typeof tools[number]), on: () => {} } as unknown as ExtensionAPI)
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ json: async () => ({ result: { hits: [] } }) })); vi.stubGlobal('fetch', fetch)
  const named = (name: string) => tools.find(tool => tool.name === name)!
  await named('browser_search').execute('call', { query: 'cost seats', panelId: 'p', limit: 3, refresh: true })
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toStrictEqual({ method: 'cate.browser.search', args: { query: 'cost seats', panelId: 'p', limit: 3, refresh: true } })
  await named('browser_read').execute('call', { panelId: 'p', section: 'snap:h:cost' })
  expect(JSON.parse(String(fetch.mock.calls[1][1].body)).args.command).toStrictEqual(['read', '--section', 'snap:h:cost'])
  await expect(named('browser_read').execute('call', { section: 'snap:h:cost', selector: '#main' })).rejects.toThrow('section-selector-conflict')
  expect(BROWSER_SECTION).toContain('browser_search')
  expect(BROWSER_SECTION).toContain('refresh')
})

function browserTools() {
  const tools: Array<{ name: string; execute: (...args: unknown[]) => Promise<{ details: unknown }> }> = []
  register({ registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool as unknown as typeof tools[number]), on: () => {} } as unknown as ExtensionAPI)
  vi.stubEnv('COOPERATE_API', 'http://localhost'); vi.stubEnv('COOPERATE_TOKEN', 'test')
  return (name: string) => tools.find(tool => tool.name === name)!
}
function hostAnswers(...results: unknown[]) {
  const queue = [...results]
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => ({ json: async () => ({ result: queue.shift() }) }))
  vi.stubGlobal('fetch', fetch)
  return { fetch, sent: () => fetch.mock.calls.map(call => JSON.parse(String(call[1].body)) as { method: string; args: Record<string, unknown> }) }
}
const failureOf = async (call: Promise<unknown>) => JSON.parse((await call.then(() => { throw new Error('resolved') }, (error: Error) => error)).message)
const stale = { ok: false, code: 'stale-section', message: 'That section is gone.' }
const pricingPage = (section: string) => ({ panelId: 'p', url: 'https://shop.example.test/pricing', hits: [{ section, sectionLabel: 'Pricing', excerpt: 'Seats' }] })

test('browser_read finds a stale section again once, by the same search on the same page, and reads it', async () => {
  const named = browserTools()
  const host = hostAnswers(pricingPage('snap1:pricing'), stale, pricingPage('snap2:pricing'), '## Pricing\nSeats $10')
  await named('browser_search').execute('call', { query: 'pricing', panelId: 'p' })
  expect((await named('browser_read').execute('call', { panelId: 'p', section: 'snap1:pricing' })).details).toBe('## Pricing\nSeats $10')
  expect(host.sent().slice(2)).toStrictEqual([
    { method: 'cate.browser.search', args: { query: 'pricing', refresh: true, panelId: 'p' } },
    { method: 'cate.browser.readCommand', args: { panelId: 'p', section: 'snap1:pricing', command: ['read', '--section', 'snap2:pricing'] } },
  ])
})

test('browser_read reports a second stale answer, marked retried, and tries no third time', async () => {
  const named = browserTools()
  const host = hostAnswers(pricingPage('snap1:pricing'), stale, pricingPage('snap2:pricing'), stale)
  await named('browser_search').execute('call', { query: 'pricing', panelId: 'p' })
  await expect(failureOf(named('browser_read').execute('call', { panelId: 'p', section: 'snap1:pricing' }))).resolves.toMatchObject({ ok: false, code: 'stale-section', retried: true, action: 'browser_read' })
  expect(host.fetch).toHaveBeenCalledTimes(4)
})

test('browser_read does not read another page’s section: a page that moved on stays stale', async () => {
  const named = browserTools()
  const host = hostAnswers(pricingPage('snap1:pricing'), stale, { ...pricingPage('snap2:pricing'), url: 'https://shop.example.test/other' })
  await named('browser_search').execute('call', { query: 'pricing', panelId: 'p' })
  await expect(failureOf(named('browser_read').execute('call', { panelId: 'p', section: 'snap1:pricing' }))).resolves.toMatchObject({ code: 'stale-section', retried: true })
  expect(host.fetch).toHaveBeenCalledTimes(3)
})

test('browser_search answers stale once with a fresh search, and reports a second stale answer', async () => {
  const named = browserTools()
  let host = hostAnswers(stale, pricingPage('snap2:pricing'))
  expect((await named('browser_search').execute('call', { query: 'pricing', panelId: 'p' })).details).toStrictEqual(pricingPage('snap2:pricing'))
  expect(host.sent()[1]).toStrictEqual({ method: 'cate.browser.search', args: { query: 'pricing', panelId: 'p', refresh: true } })
  host = hostAnswers(stale, stale)
  await expect(failureOf(named('browser_search').execute('call', { query: 'pricing', panelId: 'p' }))).resolves.toMatchObject({ code: 'stale-section', retried: true })
  expect(host.fetch).toHaveBeenCalledTimes(2)
})
