// Pieces shared by the web and workspace search rows: the query bar, the
// footer, word highlighting, and the two contexts the rows read.

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { activityPath } from '../../shared/activityPath'
import type { AgentReads } from './searchActivity'
import { comparableUrl } from './searchActivity'
import { useActivityContext } from './activityNavigation'
import { useT } from '../../renderer/i18n'

/** True while the Work run around a row is still live. */
export const WorkRunLiveContext = createContext(false)

/** The pages and files this chat's agent opened or read. */
export const AgentReadsContext = createContext<AgentReads | null>(null)

/** Search rows start open while the agent works, and fold when it is done.
 *  A click pins the user's choice. */
export function useSearchOpen(running: boolean, enabled = true): [boolean, () => void] {
  const runLive = useContext(WorkRunLiveContext)
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? (enabled && (running || runLive))
  return [open, () => setUserOpen(!open)]
}

/** Whether the agent opened this page later in the chat. */
export function useReadUrl(url: string): boolean {
  const reads = useContext(AgentReadsContext)
  const key = comparableUrl(url)
  return !!reads && !!key && reads.urls.has(key)
}

/** Whether the agent read this file later in the chat. */
export function useReadPath(): (path: string) => boolean {
  const reads = useContext(AgentReadsContext)
  const context = useActivityContext()
  const full = useMemo(() => new Set((reads?.paths ?? []).map(path => activityPath(path, context?.rootPath, context?.home).fullPath)),
    [reads, context?.rootPath, context?.home])
  return path => full.has(activityPath(path, context?.rootPath, context?.home).fullPath)
}

export function ReadByAgentTag() {
  const t = useT()
  return <span className="search-tag" title={t('chat:activity.search.readByAgentHint')} data-read-by-agent>{t('chat:activity.search.readByAgent')}</span>
}

/** Query words worth highlighting: no quotes, no operators, three letters or more. */
export function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().replace(/["“”()]/g, ' ').split(/\s+/)
    .filter(word => word.length >= 3 && !/^(and|or|not|the|for|with)$/.test(word) && !/^[-+]?\w+:/.test(word)))]
}

export function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>
  const pattern = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return <>{text.split(pattern).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</>
}

export function QueryBar({ query, chips = [], command, action }: { query: string; chips?: string[]; command?: string; action?: ReactNode }) {
  const t = useT()
  return <>
    <div className="search-qbar" data-search-query-bar>
      <span className="search-label">{t('chat:activity.search.query')}</span>
      <span className="search-query" data-search-query>{query}</span>
      {chips.map(chip => <span key={chip} className="search-chip">{chip}</span>)}
      {action && <span className="search-qbar-end">{action}</span>}
    </div>
    {command && <div className="search-qbar" data-search-command>
      <span className="search-label">{t('chat:activity.search.ran')}</span>
      <span className="search-query">{command}</span>
    </div>}
  </>
}

/** "Show N more", an optional note, then Copy links and Raw output. */
export function SearchFooter({ hidden, showingAll, onToggleAll, note, links, raw, extra }: {
  hidden: number; showingAll: boolean; onToggleAll: () => void; note?: ReactNode; links: string[]; raw?: string; extra?: ReactNode
}) {
  const t = useT()
  const [rawOpen, setRawOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(links.join('\n')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }).catch(() => {})
  }
  return <>
    <div className="search-foot" data-search-footer>
      {hidden > 0 && <button type="button" className="search-act" data-search-show-more onClick={onToggleAll}>
        {showingAll ? t('chat:activity.search.showFewer') : t('chat:activity.search.showMore', { count: hidden })}
      </button>}
      {note && <span className="search-note">{note}</span>}
      <span className="search-foot-end">
        {extra}
        {links.length > 0 && <button type="button" className="search-act" onClick={copy}>{copied ? t('chat:activity.search.copied') : t('chat:activity.search.copyLinks')}</button>}
        {raw && <button type="button" className="search-act" aria-expanded={rawOpen} data-search-raw-toggle onClick={() => setRawOpen(open => !open)}>
          {rawOpen ? t('chat:activity.search.hideRawOutput') : t('chat:activity.search.rawOutput')}
        </button>}
      </span>
    </div>
    {raw && rawOpen && <pre className="search-raw" data-search-raw>{raw}</pre>}
  </>
}
