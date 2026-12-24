import { Tooltip } from '../../renderer/ui/Tooltip'
// A web search in the Pi chat: the query, then the pages it found, each a link
// the user can open. Titles and site paths only, so the list scans quickly;
// each result's snippet is one click away.

import { useEffect, useState, type MouseEvent } from 'react'
import { CaretDown, Globe, ArrowSquareOut } from '@phosphor-icons/react'
import { ActivityRow } from './ActivityRow'
import type { ToolMessage } from './codingStore'
import { parseWebResults, providerLabel, urlCrumbs, webSearchCall, type WebHit, type WebSearchCall } from './searchActivity'
import { Highlight, QueryBar, ReadByAgentTag, SearchFooter, queryWords, useReadUrl, useSearchOpen } from './SearchParts'
import { useActivityContext } from './activityNavigation'
import { useAppStore } from '../../renderer/stores/appStore'
import { useUIStore } from '../../renderer/stores/uiStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { SEARCH_ENGINE_URLS } from '../../shared/types'
import { SEARCH_PROVIDERS } from '../../shared/search/providers'
import { useT } from '../../renderer/i18n'
import { SecondaryButton } from '../../renderer/settings/SettingsComponents'

/** Results shown before "Show N more". */
export const WEB_RESULTS_SHOWN = 5

/** Opens a page for the user: a browser panel of their own (on the canvas, or
 *  as a tab when there is no canvas), or the system browser on ⌘/Ctrl-click. */
export function openWebPage(url: string, event: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>, workspaceId: string | undefined): void {
  if (event.metaKey || event.ctrlKey || !workspaceId) {
    window.electronAPI?.openExternalUrl?.(url)
    return
  }
  useAppStore.getState().createBrowser(workspaceId, url, undefined, { target: 'auto' })
}

/** The query in the search engine the user picked for browser panels. */
const searchYourselfUrl = (query: string) => {
  const engine = useSettingsStore.getState().browserSearchEngine
  return (SEARCH_ENGINE_URLS[engine] ?? SEARCH_ENGINE_URLS.google) + encodeURIComponent(query)
}

function Favicon({ hit }: { hit: WebHit }) {
  const [failed, setFailed] = useState(false)
  const host = urlCrumbs(hit.url).host
  const src = hit.favicon ?? `https://${host}/favicon.ico`
  if (failed || !host) return <Globe className="search-favicon" size={16} aria-hidden="true" />
  return <img className="search-favicon" src={src} alt="" width={16} height={16} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}

function WebResult({ hit, rank, words, open, onPeek, workspaceId }: { hit: WebHit; rank: number; words: string[]; open: boolean; onPeek: () => void; workspaceId?: string }) {
  const t = useT()
  const read = useReadUrl(hit.url)
  const [textOpen, setTextOpen] = useState(false)
  const { host, crumbs } = urlCrumbs(hit.url)
  const peekable = !!hit.snippet || !!hit.content
  return (
    <div className="search-hit" data-web-result>
      <Favicon hit={hit} />
      <div className="search-hit-top">
        <Tooltip label={`${hit.url}\n${t('chat:activity.search.web.openHint')}`}>
          <button type="button" className="search-hit-title" data-web-result-title
            onClick={event => openWebPage(hit.url, event, workspaceId)}>
            {hit.title}
            <ArrowSquareOut size={10} weight="bold" aria-hidden="true" style={{ display: 'inline', marginLeft: 3, verticalAlign: -1, opacity: 0.7 }} />
          </button>
        </Tooltip>
        <span className="search-hit-end">
          {read && <ReadByAgentTag />}
          <span>{t('chat:activity.search.rank', { rank })}</span>
          {peekable && <button type="button" className="search-peek" aria-expanded={open} data-web-result-peek
            aria-label={open ? t('chat:activity.search.web.hidePeek') : t('chat:activity.search.web.peek')} onClick={onPeek}>
            <CaretDown size={11} aria-hidden="true" />
          </button>}
        </span>
      </div>
      <button type="button" className="search-crumb" data-web-result-crumb tabIndex={-1} onClick={peekable ? onPeek : undefined} style={peekable ? undefined : { cursor: 'default' }}>
        {hit.crumb ?? [host, ...crumbs].join(' › ')}
      </button>
      {open && peekable && <div className="search-peekbody" data-web-result-snippet>
        {hit.snippet && <div className="search-snippet"><Highlight text={hit.snippet} words={words} /></div>}
        {hit.content && <div>
          <button type="button" className="search-act" style={{ paddingLeft: 0 }} onClick={() => setTextOpen(value => !value)}>
            {textOpen ? t('chat:activity.search.web.hidePageText') : t('chat:activity.search.web.pageText', { amount: hit.content.length.toLocaleString() })}
          </button>
          {textOpen && <div className="search-content">{hit.content}</div>}
        </div>}
      </div>}
    </div>
  )
}

export function WebResults({ call, hits, raw, workspaceId }: { call: Pick<WebSearchCall, 'query'>; hits: WebHit[]; raw?: string; workspaceId?: string }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const [peeks, setPeeks] = useState<Set<number>>(new Set())
  const words = queryWords(call.query)
  const shown = all ? hits : hits.slice(0, WEB_RESULTS_SHOWN)
  const everyOpen = shown.length > 0 && shown.every((_, i) => peeks.has(i))
  const toggle = (i: number) => setPeeks(current => { const next = new Set(current); if (next.has(i)) next.delete(i); else next.add(i); return next })
  return <>
    <div className="search-hits" data-web-results>
      {shown.map((hit, i) => <WebResult key={`${hit.url}#${i}`} hit={hit} rank={i + 1} words={words} open={peeks.has(i)} onPeek={() => toggle(i)} workspaceId={workspaceId} />)}
    </div>
    <SearchFooter hidden={hits.length - WEB_RESULTS_SHOWN} showingAll={all} onToggleAll={() => setAll(value => !value)}
      links={hits.map(hit => hit.url)} raw={raw}
      extra={hits.some(hit => hit.snippet || hit.content) ? <button type="button" className="search-act" data-web-show-snippets
        onClick={() => setPeeks(everyOpen ? new Set() : new Set(shown.map((_, i) => i)))}>
        {everyOpen ? t('chat:activity.search.hideSnippets') : t('chat:activity.search.showSnippets')}
      </button> : undefined} />
  </>
}

/** Whether any search provider has a key stored. Asked only for a missing-key
 *  failure: the Connections notice is for having no search key at all, so a
 *  search that named a provider without one, while another has a key, gets
 *  none. Unknown (still asking, or the check failed) keeps the notice. */
function useSomeSearchKeyStored(ask: boolean, workspaceId: string | undefined): boolean {
  const [stored, setStored] = useState(false)
  useEffect(() => {
    if (!ask || !window.electronAPI?.searchKeyStatus) return
    let live = true
    // A chat in a joined workspace searches with its server's keys (Always-On Server Q-3).
    Promise.all(SEARCH_PROVIDERS.map(provider => window.electronAPI.searchKeyStatus(provider.id, workspaceId)))
      .then(statuses => { if (live) setStored(statuses.some(status => status.stored)) })
      .catch(() => { /* Unknown: keep the notice main's failure asked for. */ })
    return () => { live = false }
  }, [ask, workspaceId])
  return stored
}

export function WebSearchCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const call = webSearchCall(msg.name, msg.args)!
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const [open, toggle] = useSearchOpen(running)
  const raw = msg.result ?? msg.partialText
  const results = running ? undefined : parseWebResults(msg.result)
  const provider = providerLabel(results?.provider ?? call.provider)
  const providerText = provider ? call.via === 'mcp' ? `${provider} · MCP` : provider : undefined
  const failure = failed ? (msg.error || msg.result || '').split('\n').map(line => line.trim()).find(Boolean) : undefined

  const count = results?.hits.length ?? 0
  const meta = running ? undefined
    : failed ? failure
    : results ? [count ? t('chat:activity.search.web.results', { count }) : t('chat:activity.search.web.noResults'), providerText].filter(Boolean).join(' · ')
    : providerText
  const chips = [...call.settings, ...(call.limit ? [t('chat:activity.search.web.limit', { count: call.limit })] : [])]
  const missingKey = !!failure
    && /missing-key|no .+ API key is stored/i.test(msg.error || msg.result || failure)
  const someKeyStored = useSomeSearchKeyStored(missingKey, context?.workspaceId)
  const fixable = missingKey && !someKeyStored

  return (
    <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status} data-web-search>
      <ActivityRow family="browser" verb={running ? t('chat:activity.search.web.running') : failed ? t('chat:activity.search.web.failed') : t('chat:activity.search.web.done')}
        subject={t('chat:activity.search.web.subject', { query: call.query })} meta={meta}
        running={running} failed={failed} sweep={running || shimmer} expanded={open} onToggle={toggle} />
      {open && <div className="search-detail select-text cursor-text" data-search-detail>
        <QueryBar query={call.query} chips={chips} command={call.via === 'cli' ? call.command : undefined}
          action={<a className="search-act" href={searchYourselfUrl(call.query)} data-web-search-yourself
            onClick={event => { event.preventDefault(); openWebPage(searchYourselfUrl(call.query), event, context?.workspaceId) }}>
            {t('chat:activity.search.web.searchYourself')}<ArrowSquareOut size={11} aria-hidden="true" />
          </a>} />
        {running ? <div className="search-empty">{t('chat:activity.search.web.waiting')}</div>
          : failed ? <div className="search-error" role="alert">
            <span>{fixable ? t('chat:activity.search.web.missingKey') : msg.error || msg.result || failure}</span>
            {fixable && (
              <SecondaryButton
                className="ml-auto shrink-0"
                onClick={() => useUIStore.getState().openSettings({
                  screen: 'global', section: 'external-tools', anchor: 'built-in-tools',
                })}
              >
                {t('chat:activity.search.web.openSettings')}
              </SecondaryButton>
            )}
          </div>
          : !results ? <><div className="search-empty">{t('chat:activity.search.web.unreadable')}</div>
            <SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw} /></>
          : !count ? <div className="search-empty">{t('chat:activity.search.web.noResultsDetail')}</div>
          : <WebResults call={call} hits={results.hits} raw={raw} workspaceId={context?.workspaceId} />}
      </div>}
    </div>
  )
}
