import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { CodingMessage, ToolMessage } from './codingStore'
import { PanelToolCard, SCREEN_LINES_SHOWN, sectionUrl } from './ChatPanelToolCard'
import { CanvasIndexContext } from './ChatCanvasCard'
import { buildCanvasIndex } from './canvasActivity'
import { ActivityNavigationProvider } from './activityNavigation'
import { MessageRow } from './ChatMessageRow'
import { WorkRunLiveContext } from './SearchParts'
import { useAppStore } from '../../renderer/stores/appStore'
import { useUIStore } from '../../renderer/stores/uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

let n = 0
function tool(name: string, args: Record<string, unknown>, result?: unknown, status: ToolMessage['status'] = 'success', extra: Partial<ToolMessage> = {}): ToolMessage {
  n++
  return { type: 'tool', id: `p${n}`, toolCallId: `pc${n}`, name, args, status, ...(result === undefined ? {} : { result: typeof result === 'string' ? result : JSON.stringify(result) }), ...extra }
}
function render(node: ReactNode, messages: CodingMessage[] = [], live = false) {
  act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws"><CanvasIndexContext.Provider value={buildCanvasIndex(messages)}>
    <WorkRunLiveContext.Provider value={live}>{node}</WorkRunLiveContext.Provider></CanvasIndexContext.Provider></ActivityNavigationProvider>))
}
const show = (msg: ToolMessage, earlier: CodingMessage[] = [], live = false) => render(<PanelToolCard msg={msg} />, [...earlier, msg], live)
const click = (el: Element | null | undefined, init: MouseEventInit = {}) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) })
const $ = (selector: string) => host.querySelector(selector)
const text = (selector: string) => $(selector)?.textContent

describe('canvas terminals', () => {
  it('typing names the terminal, then shows the text and the Return key', () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { t1: { id: 't1', type: 'terminal', title: 'Dev server' } } }] as never })
    show(tool('terminal_type', { text: 'npm run test -- boards\n' }, { panelId: 't1', panelName: 'Dev server', foregroundApp: 'zsh', action: 'terminal_type', ok: true }))
    expect($('.activity-row')!.textContent).toBe('Typed inDev serverzsh')
    expect(text('[data-panel-typed-text]')).toBe('npm run test -- boards')
    expect(text('[data-panel-key]')).toBe('Return')
  })
  it('a key press shows the key as a keycap', () => {
    show(tool('terminal_press', { key: 'escape' }, { panelId: 't1', panelName: 'Dev server', foregroundApp: 'vim', ok: true }))
    expect(text('.activity-verb')).toBe('Pressed a key in')
    expect(text('[data-panel-key]')).toBe('Esc')
    expect($('[data-panel-typed-text]')).toBeNull()
  })
  it('a screen read shows its last lines, with a note and Raw output', () => {
    const screen = Array.from({ length: 24 }, (_, i) => `line ${i + 1}`).join('\n')
    show(tool('terminal_read', {}, { action: 'read', panelId: 't1', panelName: 'Dev server', foregroundApp: 'node', alt: false, text: screen }))
    expect($('.activity-row')!.textContent).toBe('ReadDev servernode · 24 lines')
    click($('.activity-chevron'))
    const shown = text('[data-panel-screen]')!.split('\n')
    expect(shown).toHaveLength(SCREEN_LINES_SHOWN)
    expect(shown.at(-1)).toBe('line 24')
    expect(host.textContent).toContain(`Last ${SCREEN_LINES_SHOWN} of 24 lines`)
    expect($('[data-search-raw-toggle]')).not.toBeNull()
  })
  it('asking to use a terminal waits for you', () => {
    show(tool('terminal_acquire', { narrative: 'Run the tests' }, { action: 'ownership requested', panelId: 't1', panelName: 'Build terminal', ok: true }))
    expect(text('.activity-verb')).toBe('Asked to use')
    expect(text('[data-canvas-pill]')).toBe('Waiting for you')
  })
})

describe('browser panels', () => {
  const hits = [
    { section: 's1', sectionLabel: 'Batch processing', snippet: 'Batch requests are billed at a 50% discount.', score: 0.8 },
    { section: 's2', sectionLabel: 'Prompt caching', snippet: 'Cache reads stack with the batch discount.', score: 0.6 }]
  const search = () => tool('browser_search', { query: 'batch discount' }, { panelId: 'b1', title: 'Pricing', url: 'https://www.anthropic.com/pricing', hits })

  it('a page search works like a web search: query, ranked sections with site path, snippets one click away', () => {
    show(search())
    expect($('.activity-row')!.textContent).toBe('Searched page“batch discount”2 sections')
    click($('.activity-chevron'))
    expect(text('[data-search-query]')).toBe('batch discount')
    expect(host.textContent).toContain('in page')
    const results = [...host.querySelectorAll('[data-web-result]')]
    expect(results).toHaveLength(2)
    expect(results[0].querySelector('[data-web-result-title]')!.textContent).toBe('Batch processing')
    expect(results[0].querySelector('[data-web-result-crumb]')!.textContent).toBe('anthropic.com › pricing › Batch processing')
    expect(results[0].textContent).toContain('#1')
    expect($('[data-web-result-snippet]')).toBeNull()
    click(results[0].querySelector('[data-web-result-peek]'))
    expect(text('[data-web-result-snippet]')).toBe('Batch requests are billed at a 50% discount.')
    expect(host.textContent).toContain('Copy links')
  })

  it('opening a section opens the page at that section in your own browser panel, or your browser on ⌘-click', () => {
    const createBrowser = vi.fn(() => 'panel')
    useAppStore.setState({ createBrowser })
    const openExternalUrl = vi.fn()
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { ...(window.electronAPI ?? {}), openExternalUrl }
    show(search())
    click($('.activity-chevron'))
    click($('[data-web-result-title]'))
    const url = sectionUrl('https://www.anthropic.com/pricing', 'Batch processing')
    expect(url).toBe('https://www.anthropic.com/pricing#:~:text=Batch%20processing')
    expect(createBrowser).toHaveBeenCalledWith('ws', url, undefined, { target: 'auto' })
    click($('[data-web-result-title]'), { metaKey: true })
    expect(openExternalUrl).toHaveBeenCalledWith(url)
  })

  it('opening a page shows its title and the site it is on', () => {
    useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { b1: { id: 'b1', type: 'browser', title: 'Pricing · Anthropic' } } }] as never })
    show(tool('browser_open', { url: 'https://www.anthropic.com/pricing' }, { panelId: 'b1', url: 'https://www.anthropic.com/pricing', title: 'Pricing · Anthropic' }))
    expect(text('[data-activity-subject]')).toBe('Pricing · Anthropic')
    expect(text('[data-activity-meta]')).toBe('anthropic.com')
    expect($('button.activity-chevron')).toBeNull()
  })

  it('a section read names the section heading from the search, never its handle', () => {
    const handle = '95010031-6a32:h:results-held-out-dev-95-bootstrap-cis'
    const found = tool('browser_search', { query: 'results F1' }, { panelId: 'b1', url: 'https://github.com/x/y', hits: [{ section: handle, sectionLabel: 'Results on held-out dev', snippet: 'F1 0.82', score: 1 }] })
    show(tool('browser_read', { section: handle }, { empty: false, markdown: 'one two three four', chars: 18 }), [found])
    expect(text('[data-activity-meta]')).toBe('Results on held-out dev · 4 words')
    expect(host.textContent).not.toContain(handle)
  })
})

describe('browser pages as they were', () => {
  // The panel now shows the MLflow page; older rows must not borrow its title.
  beforeEach(() => useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { b1: { id: 'b1', type: 'browser', title: 'Can Jev replace your LLM judge? | MLflow' } } }] as never }))
  const open = (url: string) => tool('browser_open', { url }, { panelId: 'b1', url })
  const read = (title: string, words = 'one two three') => tool('browser_read', {}, { empty: false, markdown: `# ${title}\n\n${words}`, chars: 40 })
  const rowsOf = (messages: CodingMessage[]) => {
    render(<>{messages.map(message => <PanelToolCard key={message.id} msg={message as ToolMessage} />)}</>, messages)
    return [...host.querySelectorAll('.activity-row')].map(row => [row.querySelector('.activity-verb')?.textContent, row.querySelector('[data-activity-subject]')?.textContent, row.querySelector('[data-activity-meta]')?.textContent])
  }

  it('each opened page shows its own title, read from the page, with its site', () => {
    const rows = rowsOf([open('https://befailproof.ai/guide'), read('Jev groundedness guide'), open('https://www.langchain.com/blog/evals'), read('LangChain evaluators')])
    expect(rows).toStrictEqual([
      ['Browsed', 'Jev groundedness guide', 'befailproof.ai'],
      ['Read page', 'Jev groundedness guide', '6 words'],
      ['Browsed', 'LangChain evaluators', 'langchain.com'],
      ['Read page', 'LangChain evaluators', '5 words']])
    expect(host.textContent).not.toContain('MLflow')
    expect(host.textContent).not.toContain('Browser page')
  })

  it('a page never read is named by its site and path', () => {
    expect(rowsOf([open('https://openrouter.ai/docs/cascade')])).toStrictEqual([['Browsed', 'openrouter.ai › docs › cascade', undefined]])
  })

  it('section headings arrive as Markdown and show as plain words, in reads and search results', () => {
    const label = '§ 4\\. Measure initial **quality**, cost, and latency[](https://mlflow.org/blog/jev-llm-judge/#4-measure-initial-quality-cost-and-latency)'
    const found = tool('browser_search', { query: 'quality' }, { panelId: 'b1', url: 'https://mlflow.org/blog/jev-llm-judge', hits: [{ section: 'snap:h:4', sectionLabel: label, snippet: 's', score: 1 }] })
    const rows = rowsOf([open('https://mlflow.org/blog/jev-llm-judge'), found, tool('browser_read', { section: 'snap:h:4' }, { empty: false, markdown: 'one two', chars: 7 })])
    expect(rows[2]).toStrictEqual(['Read page', 'mlflow.org › blog › jev-llm-judge', '4. Measure initial quality, cost, and latency · 2 words'])
    click(host.querySelector('[data-tool-name="browser_search"] button.activity-chevron'))
    expect(text('[data-web-result-title]')).toBe('4. Measure initial quality, cost, and latency')
    expect(host.textContent).not.toMatch(/§|\\\.|\]\(/)
  })

  it('a heading cut off mid-link by the page index still reads cleanly', async () => {
    const { sectionHeading } = await import('./canvasActivity')
    // As the index stores it: "§ " + the heading, cut at 120 characters.
    const cut = Array.from('§ 4\\. Measure initial quality, cost, and latency[](https://mlflow.org/blog/jev-llm-judge/#4-measure-initial-quality-cost-and-latency)').slice(0, 120).join('')
    expect(sectionHeading(cut)).toBe('4. Measure initial quality, cost, and latency')
    expect(sectionHeading('§ See [the guide](https://x.y/very-long')).toBe('See the guide')
    expect(sectionHeading('§ Pricing [beta')).toBe('Pricing beta')
    // As MLflow's page has it: the anchor link wraps a zero-width space.
    expect(sectionHeading('§ 5\\. Decide when to defer[\u200B](https://mlflow.org/blog/x/#5')).toBe('5. Decide when to defer')
  })

  it('clicking and inspecting name the page they were on', () => {
    const rows = rowsOf([open('https://typesafe.ai/blog/jev'), read('Introducing Jev'), tool('browser_snapshot', {}, { tree: '…' }), tool('browser_click', { ref: 'e12' }, { ok: true })])
    expect(rows.slice(2)).toStrictEqual([['Inspected page', 'Introducing Jev', undefined], ['Clicked', 'Introducing Jev', undefined]])
  })
})

describe('panel failures read in plain words', () => {
  const page = [tool('browser_open', { url: 'https://typesafe.ai/blog/jev' }, { panelId: 'b1', url: 'https://typesafe.ai/blog/jev' })]
  const failed = (name: string, args: Record<string, unknown>, error: string) => tool(name, args, undefined, 'error', { error })

  it('a setting turned off says which one, with a way to turn it on, and keeps the host text under Raw output', () => {
    const openSettings = vi.fn()
    useUIStore.setState({ openSettings })
    const click = failed('browser_click', { ref: 'e12' }, '{"error":"browser-control-disabled: enable Browser → Control in Cate Global Settings → Terminal agents","method":"cate.browser.command"}')
    show(click, page)
    expect(text('.activity-verb')).toBe("Couldn't click on")
    expect(text('[data-activity-subject]')).toBe('typesafe.ai › blog › jev')
    expect(text('[data-activity-meta]')).toBe('Off in Global Settings')
    expect($('.activity-row')!.textContent).not.toContain('{')
    act(() => { $('.activity-chevron')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(text('[data-panel-failure="disabled"]')).toBe('Browser control is turned off for agents. Turn it on in Global Settings → Terminal agents.Open global settings')
    act(() => { $('[data-panel-open-settings]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(openSettings).toHaveBeenCalledWith({ screen: 'global', section: 'terminal-agents' })
    act(() => { $('[data-search-raw-toggle]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(host.textContent).toContain('browser-control-disabled')
  })

  it("Pi's own bad request says so instead of quoting the validator", () => {
    show(failed('browser_navigate', { url: 'https://en.wikipedia.org/wiki/Jev' }, 'Validation failed for tool "browser_navigate":\n  - panelId: must have required property'), page)
    expect(text('.activity-verb')).toBe("Couldn't open")
    expect(text('[data-activity-subject]')).toBe('en.wikipedia.org › wiki › Jev')
    expect(text('[data-activity-meta]')).toBe('Invalid request')
    act(() => { $('.activity-chevron')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(text('[data-panel-failure="invalid"]')).toContain("couldn't accept, so nothing happened")
  })

  it('a declined consent, and any other refusal by its first sentence', () => {
    show(failed('browser_read', {}, '{"error":"consent-denied","method":"cate.browser.readCommand"}'), page)
    expect([text('.activity-verb'), text('[data-activity-meta]')]).toStrictEqual(["Couldn't read page", 'You declined'])
    act(() => root.unmount()); root = createRoot(host)
    show(failed('browser_click', { ref: 'e9' }, '{"ok":false,"error":"stale-ref: The page changed since it was inspected. Inspect it again."}'), page)
    expect(text('[data-activity-meta]')).toBe('The page changed since it was inspected.')
  })

  it('a bare host code becomes a short phrase', () => {
    for (const [error, meta] of [['webview-not-ready', "Page wasn't ready"], ['{"ok":false,"error":"stale-section"}', 'Page changed'], ['{"error":"weird-thing"}', "Didn't work"]]) {
      show(failed('browser_read', { section: 's1' }, error), page)
      expect(text('[data-activity-meta]'), error).toBe(meta)
      expect($('.activity-row')!.textContent).not.toMatch(/stale|webview|weird/)
      act(() => root.unmount()); root = createRoot(host)
    }
  })
})

describe('locks', () => {
  it('a lock says who is waiting; a release says how long it was held', () => {
    const acquire = tool('lock_acquire', { resource: 'file:/ws/boardOps.ts' }, { ok: true, lock: { id: 'lock_1', resource: 'file:/ws/boardOps.ts', acquiredAt: '2026-11-03T10:00:00Z', waiters: ['agent:b'] } })
    show(acquire)
    expect($('.activity-row')!.textContent).toContain('Locked')
    expect(text('[data-activity-meta]')).toBe('1 agent waiting')
    act(() => root.unmount()); root = createRoot(host)
    show(tool('lock_release', { lockId: 'lock_1' }, { ok: true }, 'success', { createdAt: Date.parse('2026-11-03T10:04:30Z') }), [acquire])
    expect(text('.activity-verb')).toBe('Released')
    expect(text('[data-activity-meta]')).toBe('held 4 min')
  })
  it('a lock held by someone else says so', () => {
    show(tool('lock_acquire', { resource: 'file:/ws/theme.ts' }, undefined, 'error', { error: '{"ok":false,"code":"lock-held-by-other","message":"Held by Research worker. Try later."}' }))
    expect(text('.activity-verb')).toBe("Couldn't lock")
    expect(text('[data-activity-meta]')).toBe('Held by Research worker.')
  })
})

test('MessageRow sends terminal, every browser and lock call to this card', () => {
  for (const msg of [tool('terminal_type', { text: 'ls' }, { panelName: 'T' }), tool('browser_search', { query: 'q' }, { hits: [] }), tool('browser_click', { ref: 'e1' }, { ok: true }), tool('browser_snapshot', {}, {}), tool('browser_close', { panelId: 'b1' }, { ok: true }), tool('lock_acquire', { resource: 'x' }, { ok: true, lock: {} })]) {
    render(<MessageRow msg={msg} isLast={false} />)
    expect($('[data-panel-card]'), msg.name).not.toBeNull()
  }
})
