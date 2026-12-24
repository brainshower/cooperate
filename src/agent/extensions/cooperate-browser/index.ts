import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { PANEL_DEFINITIONS } from '../../../shared/panels'
import { completeToolFailure, isToolFailure, throwToolFailure, toolFailure, toolFailureFromError, type ToolFailure } from '../../../shared/toolFailure'

const minimumBrowserSize = PANEL_DEFINITIONS.browser.minimumSize

/** Phase 12 D2–D4/D6: the browser part of the system prompt. Appended only
 *  when a browser tool is active. */
export const BROWSER_TOOL_NAMES = ['browser_open', 'browser_search', 'browser_read', 'browser_snapshot', 'browser_navigate', 'browser_click', 'browser_close']
export const BROWSER_SECTION = [
  '## Browser',
  '',
  '- `browser_open` opens your browser at a URL. If you already have a browser, it navigates that one instead of opening another, so the user keeps watching one place. `browser_navigate` moves a browser you name by `panelId`.',
  '- Set `newPanel: true` only to run parallel work in a second browser. Each worker brings its own browser.',
  '- Pass `size: { width, height }` to choose the initial canvas window size when creating a browser. Reusing an existing browser keeps its size.',
  '- When `panelId` is omitted, browser tools use your own browser, falling back to the current panel target only when you have no browser. Pass `panelId` to select a different browser.',
  '- For one fact, use `browser_search` with keywords likely to appear on the page; try variants such as pricing, cost or seat. Read a hit with `browser_read({ section: hit.section, panelId: result.panelId })`. Searches reuse a cached snapshot; use `refresh: true` after content changes. Handles expire after 15 minutes idle or navigation; `browser_read` finds an expired one again once by itself, so search again only if it still answers stale-section. Search and read wait up to 10 seconds for a page that is still loading.',
  '- Read a page with `browser_read`. Before clicking, take a fresh `browser_snapshot` and click a current ref with `browser_click`.',
  "- If the human has taken over your browser, `browser_open` says so and gives its `panelId`. Do not open a replacement: move on to other work, and when you need the browser, ask for it back with `ask_user` (`reason: claim-return-request`).",
  '- Every agent-opened panel shares one Agent jar. A human login there serves every present and future agent until signed out in Browser settings. There is no verb to borrow, copy or merge cookies.',
  "- If `browser_read` or `browser_search` returns `reason: bot-challenge`, do not retry or open another browser. Ask once with `ask_user` (`reason: acquire`) and the same `panelId`. The human clears it on the page directly, so credentials never pass through you. On Done, take a fresh `browser_snapshot` and retry the read once; if it is still blocked, defer the site and report it. On Decline, use another source and report the blocked page.",
  '- `browser_close` closes an unnamed browser you opened, and only when no other actor uses it.',
].join('\n')

/** Browser access for shell-free research workers; all authority stays in host. */
export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event) => {
    const active = new Set(pi.getActiveTools())
    if (!BROWSER_TOOL_NAMES.some(name => active.has(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${BROWSER_SECTION}` }
  })
  const tools = [
    { name: 'browser_open', method: 'cate.browser.open', description: 'Open your browser at a URL. If you already have a browser, this navigates it instead of opening another. If the human has taken it over, the result gives its panelId and how to ask for it back; it never opens a replacement. Set newPanel: true only to run parallel work in a second browser.', parameters: Type.Object({
      url: Type.String(),
      name: Type.Optional(Type.String({ description: 'Name for a newly opened browser panel.' })),
      newPanel: Type.Optional(Type.Boolean({ description: 'Open a second browser for parallel work instead of reusing yours.' })),
      size: Type.Optional(Type.Object({
        width: Type.Integer({ minimum: minimumBrowserSize.width }),
        height: Type.Integer({ minimum: minimumBrowserSize.height }),
      }, { description: 'Initial window size in canvas units. Applies only when creating a browser. Default 1100 × 750.' })),
    }) },
    { name: 'browser_search', method: 'cate.browser.search', description: 'Search the current loaded page for keywords and return ranked snippets with section handles, or reason: bot-challenge when access is blocked. Use terms likely to appear on the page and try variants (pricing, cost, seat); this is keyword matching. Read a hit with browser_read section. Waits up to 10 s for a page still loading. Reuses a snapshot for up to 15 minutes idle; refresh replaces it and invalidates old handles.', parameters: Type.Object({ query: Type.String({ minLength: 1 }), panelId: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, default: 5 })), refresh: Type.Optional(Type.Boolean()) }) },
    { name: 'browser_read', method: 'cate.browser.readCommand', description: 'Read the current loaded page as Markdown, return reason: bot-challenge when access is blocked, or read a cached section returned by browser_search. section and selector are mutually exclusive. Waits up to 10 s for a loading page, then reads what is there and marks it stillLoading; a stale section is searched for again once.', parameters: Type.Object({ panelId: Type.Optional(Type.String()), selector: Type.Optional(Type.String()), section: Type.Optional(Type.String()) }) },
    { name: 'browser_snapshot', method: 'cate.browser.readCommand', description: 'Inspect a fresh accessibility snapshot before acting.', parameters: Type.Object({ panelId: Type.Optional(Type.String()) }) },
    { name: 'browser_navigate', method: 'cate.browser.open', description: 'Navigate an existing claimed panel.', parameters: Type.Object({ panelId: Type.String(), url: Type.String() }) },
    { name: 'browser_click', method: 'cate.browser.command', description: 'Click a current observation ref in a claimed browser panel.', parameters: Type.Object({ panelId: Type.Optional(Type.String()), ref: Type.String() }) },
    { name: 'browser_close', method: 'cate.panel.close', description: 'Close an unnamed browser you opened only when no other actor uses it.', parameters: Type.Object({ panelId: Type.String() }) },
  ]
  // A section handle → the search that found it, so a stale handle can be found again once.
  const sections = new Map<string, { query: string; panelId?: string; label: string; url?: string; limit?: unknown }>()
  const remember = (query: string, limit: unknown, result: unknown) => {
    const found = result as { panelId?: unknown; url?: unknown; hits?: Array<{ section?: unknown; sectionLabel?: unknown }> } | null
    for (const hit of Array.isArray(found?.hits) ? found!.hits : []) {
      if (typeof hit.section === 'string' && typeof hit.sectionLabel === 'string') sections.set(hit.section, {
        query, label: hit.sectionLabel, limit,
        ...(typeof found!.panelId === 'string' ? { panelId: found!.panelId } : {}),
        ...(typeof found!.url === 'string' ? { url: found!.url } : {}),
      })
    }
  }
  /** One host call: its result, or the failure in the one shape (24c REQ-071). */
  async function host(action: string, method: string, args: Record<string, unknown>, signal: AbortSignal | undefined): Promise<{ result: unknown } | { failure: ToolFailure }> {
    const context = { action, ...(typeof args.panelId === 'string' ? { panelId: args.panelId } : {}) }
    const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
    if (!api || !token) return { failure: toolFailure('host-unavailable', cliText('agentExtensions.hostUnavailable'), context) }
    try {
      const response = await fetch(api, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }), signal })
      const envelope = await response.json() as { result?: unknown }
      const result = envelope.result ?? envelope
      // A host refusal is thrown, so Pi records the call as failed: the thread draws it failed and a
      // voice repeat guard forgets it (Voice REQ-029 c3, INV-11; GAP-036, as cate-map).
      if (isToolFailure(result)) return { failure: completeToolFailure(result, { ...context, fallbackMessage: cliText('toolFailure.failed', { action }) }) }
      return { result }
    } catch (error) {
      if (signal?.aborted) throw error
      return { failure: toolFailureFromError(error, { ...context, fallbackCode: 'host-unavailable', fallbackMessage: cliText('toolFailure.hostUnreachable') }) }
    }
  }
  const reply = (result: unknown) => ({ content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }], details: result })
  for (const tool of tools) pi.registerTool({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
    async execute(_id, params, signal) {
      const raw = params as Record<string, unknown>
      const args: Record<string, unknown> = { ...raw }
      // D4: Cate reuses the caller's own browser unless it asks for a parallel one.
      if (tool.name === 'browser_open') { args.newPanel = true; if (raw.newPanel !== true) args.reuseOwn = true }
      if (tool.name === 'browser_read') {
        if (raw.section !== undefined && raw.selector !== undefined) {
          throwToolFailure(toolFailure('section-selector-conflict', cliText('toolFailure.sectionSelectorConflict'), { action: tool.name, accepted: ['section', 'selector'] }))
        }
        args.command = ['read', ...(raw.selector !== undefined ? ['--selector', raw.selector] : []), ...(raw.section !== undefined ? ['--section', raw.section] : [])]
      }
      if (tool.name === 'browser_snapshot') args.command = ['snapshot', '-i']
      if (tool.name === 'browser_click') args.command = ['click', raw.ref]
      if (tool.name === 'browser_close') { args.ifUnshared = true; args.panelType = 'browser' }
      let answer = await host(tool.name, tool.method, args, signal)
      // A stale handle is found again once, by the same search on the same page and a section
      // with the same label; a page that moved on, or a second stale answer, still fails.
      if ('failure' in answer && answer.failure.code === 'stale-section') {
        if (tool.name === 'browser_search') {
          const again = await host(tool.name, tool.method, { ...args, refresh: true }, signal)
          answer = 'failure' in again ? { failure: { ...again.failure, retried: true } } : again
        } else if (tool.name === 'browser_read' && typeof raw.section === 'string') {
          const found = sections.get(raw.section)
          const stale = answer.failure
          let refound: string | undefined
          if (found) {
            const search = await host(tool.name, 'cate.browser.search', { query: found.query, refresh: true, ...(found.limit !== undefined ? { limit: found.limit } : {}), ...(found.panelId ? { panelId: found.panelId } : {}) }, signal)
            const page = 'result' in search ? search.result as { url?: unknown; hits?: Array<{ section?: unknown; sectionLabel?: unknown }> } : undefined
            if (page && 'result' in search) remember(found.query, found.limit, search.result)
            const samePage = page && (found.url === undefined || page.url === found.url)
            refound = samePage ? page!.hits?.find(hit => hit.sectionLabel === found.label && typeof hit.section === 'string')?.section as string | undefined : undefined
          }
          answer = refound
            ? await host(tool.name, tool.method, { ...args, ...(found?.panelId && !args.panelId ? { panelId: found.panelId } : {}), command: ['read', '--section', refound] }, signal)
            : { failure: stale }
          if ('failure' in answer) answer = { failure: { ...answer.failure, retried: true } }
        }
      }
      if ('failure' in answer) throwToolFailure(answer.failure)
      if (tool.name === 'browser_search' && typeof raw.query === 'string') remember(raw.query, raw.limit, answer.result)
      return reply(answer.result)
    },
  })
}
