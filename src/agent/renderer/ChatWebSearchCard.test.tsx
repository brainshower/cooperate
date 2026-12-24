import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ToolMessage } from './codingStore'
import { WebSearchCard, WEB_RESULTS_SHOWN } from './ChatWebSearchCard'
import { MessageRow } from './ChatMessageRow'
import { AgentReadsContext, WorkRunLiveContext } from './SearchParts'
import { agentReads } from './searchActivity'
import { ActivityNavigationProvider } from './activityNavigation'
import { summarizeRun } from './activityGrouping'
import { useAppStore } from '../../renderer/stores/appStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { SEARCH_PROVIDERS } from '../../shared/search/providers'
import { useUIStore } from '../../renderer/stores/uiStore'
import { t } from '../../shared/i18n'

// The provider comes from the registry: only the adapters name one (REQ-010, T-U-063).
const PROVIDER = SEARCH_PROVIDERS[1]

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

const cliOutput = (count: number) => [`provider: ${PROVIDER.id}`, 'queries: 1', '',
  Array.from({ length: count }, (_, i) => `${i + 1}. Result ${i + 1} about agents\n   https://site${i + 1}.example/path/${i + 1}\n   Snippet ${i + 1} on agents.`).join('\n\n')].join('\n')
const search = (status: ToolMessage['status'], result?: string, command = 'cooperate search "agents at work" --limit 10'): ToolMessage =>
  ({ type: 'tool', id: 'web', toolCallId: 'web-call', name: 'bash', args: { command }, status, ...(result === undefined ? {} : { result }) })
const click = (el: Element | null, init: MouseEventInit = {}) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const render = (node: React.ReactNode) => act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws">{node}</ActivityNavigationProvider>))

test('shows a terminal web search as a web search row, folded when done', () => {
  render(<MessageRow msg={search('success', cliOutput(8))} isLast={false} />)
  expect(host.querySelector('.activity-row')!.textContent).toBe(`Searched web“agents at work”8 results · ${PROVIDER.label}`)
  expect(host.querySelector('[data-search-detail]')).toBeNull()
})

test('lists 5 results as title and site path, then shows the rest on request', () => {
  render(<WebSearchCard msg={search('success', cliOutput(8))} />)
  click(host.querySelector('.activity-chevron'))
  expect(host.querySelector('[data-search-query]')!.textContent).toBe('agents at work')
  expect(host.querySelector('[data-search-command]')!.textContent).toContain('cooperate search "agents at work" --limit 10')
  expect(host.querySelectorAll('[data-web-result]')).toHaveLength(WEB_RESULTS_SHOWN)
  expect(host.querySelector('[data-web-result-crumb]')!.textContent).toBe('site1.example › path › 1')
  expect(host.querySelector('[data-web-result-snippet]')).toBeNull()
  click(host.querySelector('[data-search-show-more]'))
  expect(host.querySelectorAll('[data-web-result]')).toHaveLength(8)
})

test('shows a snippet per result, or all of them, with the query words marked', () => {
  render(<WebSearchCard msg={search('success', cliOutput(3))} />)
  click(host.querySelector('.activity-chevron'))
  click(host.querySelector('[data-web-result-peek]'))
  const snippet = host.querySelector('[data-web-result-snippet]')!
  expect(snippet.textContent).toBe('Snippet 1 on agents.')
  expect(snippet.querySelector('mark')!.textContent).toBe('agents')
  click(host.querySelector('[data-web-show-snippets]'))
  expect(host.querySelectorAll('[data-web-result-snippet]')).toHaveLength(3)
})

test('opens a result in a browser panel, or the system browser on ⌘-click', () => {
  const createBrowser = vi.fn(() => 'panel')
  useAppStore.setState({ createBrowser })
  const openExternalUrl = vi.fn()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { ...(window.electronAPI ?? {}), openExternalUrl }
  render(<WebSearchCard msg={search('success', cliOutput(2))} />)
  click(host.querySelector('.activity-chevron'))
  click(host.querySelector('[data-web-result-title]'))
  expect(createBrowser).toHaveBeenCalledWith('ws', 'https://site1.example/path/1', undefined, { target: 'auto' })
  click(host.querySelector('[data-web-result-title]'), { metaKey: true })
  expect(openExternalUrl).toHaveBeenCalledWith('https://site1.example/path/1')
})

test('tags results the agent opened later in the chat', () => {
  const reads = agentReads([{ type: 'tool', id: 'o', toolCallId: 'o', name: 'browser_open', args: { url: 'https://site2.example/path/2/' }, status: 'success' }])
  render(<AgentReadsContext.Provider value={reads}><WebSearchCard msg={search('success', cliOutput(3))} /></AgentReadsContext.Provider>)
  click(host.querySelector('.activity-chevron'))
  const tagged = [...host.querySelectorAll('[data-web-result]')].map(row => !!row.querySelector('[data-read-by-agent]'))
  expect(tagged).toStrictEqual([false, true, false])
})

test('starts open while running or while its run is live', () => {
  render(<WebSearchCard msg={search('running')} />)
  expect(host.querySelector('.activity-row')!.textContent).toContain('Searching web')
  expect(host.querySelector('[data-search-detail]')!.textContent).toContain('Waiting for results')
  render(<WorkRunLiveContext.Provider value><WebSearchCard msg={search('success', cliOutput(2))} /></WorkRunLiveContext.Provider>)
  expect(host.querySelectorAll('[data-web-result]')).toHaveLength(2)
})

test('shows no results and failures plainly', () => {
  render(<WebSearchCard msg={search('success', `provider: ${PROVIDER.id}\nqueries: 1\n\n(no results)`)} />)
  expect(host.querySelector('.activity-row')!.textContent).toContain(`No results · ${PROVIDER.label}`)
  render(<WebSearchCard msg={{ ...search('error'), error: 'missing-key: No search API key is set. Add one in Settings.' }} />)
  click(host.querySelector('.activity-chevron'))
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Set up in Connections')
})

test('phase17 T-I-107 with no search key at all the failure shows the E-6 sentence and opens ' +
  'Connections → Web search; with one key there is no notice', async () => {
  // The sentence names both providers, so it is read from the resource, not typed here.
  const noKey = t('chat:activity.search.web.missingKey')
  expect(noKey).toMatch(/^Web search needs a .+ key\.$/)
  const stored = new Set<string>()
  const searchKeyStatus = vi.fn(async (providerId: string) =>
    ({ providerId, stored: stored.has(providerId) }))
  ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
    ...(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI, searchKeyStatus,
  }
  const missing = `missing-key: no ${PROVIDER.label} API key is stored. Add one in Settings.`
  const failure = (id: string) => ({ ...search('error'), id, error: missing })
  const alert = () => host.querySelector<HTMLElement>('[role="alert"]')
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

  render(<WebSearchCard msg={failure('none')} />)
  click(host.querySelector('.activity-chevron'))
  await settle()
  expect(alert()!.querySelector('span')!.textContent).toBe(noKey)
  const setUp = alert()!.querySelector('button')!
  expect(setUp.textContent).toBe('Set up in Connections')
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  click(setUp)
  expect(useUIStore.getState().settingsTarget)
    .toStrictEqual({ screen: 'global', section: 'external-tools', anchor: 'built-in-tools' })
  useUIStore.setState({ showSettings: false, settingsTarget: null })

  // Another provider's key is stored: the search named a provider with no key,
  // which Connections can't fix by adding a first key, so there is no notice.
  stored.add(SEARCH_PROVIDERS.find(provider => provider.id !== PROVIDER.id)!.id)
  act(() => root.unmount()); root = createRoot(host)
  render(<WebSearchCard msg={failure('one-key')} />)
  click(host.querySelector('.activity-chevron'))
  await settle()
  expect(alert()!.textContent).not.toContain(noKey)
  expect(alert()!.querySelector('button')).toBeNull()

  // A quota failure is not a key problem either.
  act(() => root.unmount()); root = createRoot(host)
  const quota = { ...search('error'), id: 'quota', error: 'quota: monthly limit reached' }
  render(<WebSearchCard msg={quota} />)
  click(host.querySelector('.activity-chevron'))
  await settle()
  expect(alert()!.querySelector('button')).toBeNull()
})

test('opens "Search it yourself" in the search engine chosen for browser panels', () => {
  const createBrowser = vi.fn(() => 'panel')
  useAppStore.setState({ createBrowser })
  useSettingsStore.setState({ browserSearchEngine: 'duckDuckGo' })
  render(<WebSearchCard msg={search('success', cliOutput(1))} />)
  click(host.querySelector('.activity-chevron'))
  const link = host.querySelector('[data-web-search-yourself]')!
  expect(link.getAttribute('href')).toBe('https://duckduckgo.com/?q=agents%20at%20work')
  click(link)
  expect(createBrowser).toHaveBeenCalledWith('ws', 'https://duckduckgo.com/?q=agents%20at%20work', undefined, { target: 'auto' })
  useSettingsStore.setState({ browserSearchEngine: 'google' })
})

test('opens and closes from a click anywhere on the row', () => {
  render(<WebSearchCard msg={search('success', cliOutput(2))} />)
  click(host.querySelector('[data-activity-meta]'))
  expect(host.querySelector('[data-search-detail]')).not.toBeNull()
  click(host.querySelector('.activity-row'))
  expect(host.querySelector('[data-search-detail]')).toBeNull()
  click(host.querySelector('.activity-chevron'))
  expect(host.querySelector('[data-search-detail]')).not.toBeNull()
})
