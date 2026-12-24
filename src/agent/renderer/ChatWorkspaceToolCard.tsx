// Phase 12.1 W5/W6: one-line chat cards for workspace_search, workspace_read
// and workspace_outline. The search card never renders the whole result list.
// A `cate workspace search` run through the terminal gets the same search card.
import { useT } from '../../renderer/i18n'
import { t as translate } from '../../shared/i18n'
import { describeToolActivity } from '../../shared/agentActivity'
import { useState } from 'react'
import type { ToolMessage } from './codingStore'
import { ActivityRow } from './ActivityRow'
import { ToolActivityRow, OpenActivityFileLink } from './ToolActivityRow'
import { ActivityFileHit } from './ActivitySearchResults'
import { CodePreview } from './ChatToolCard'
import { parseWorkspaceSearchOutput, workspaceSearchCall } from './searchActivity'
import { Highlight, QueryBar, ReadByAgentTag, SearchFooter, queryWords, useReadPath, useSearchOpen } from './SearchParts'
import { open as openWorkspaceSearch } from '../../renderer/workspaceSearch/entryPoint'

export const WORKSPACE_TOOL_CARD_NAMES = new Set(['workspace_search', 'workspace_read', 'workspace_outline'])
/** The expanded search card lists at most this many files (W6). */
export const SEARCH_CARD_FILE_CAP = 10
/** Files shown before "Show N more". */
export const SEARCH_CARD_FILES_SHOWN = 5

interface Hit { path: string; snippet?: string }
interface Section { section: string; label: string }

function parse(msg: ToolMessage): Record<string, unknown> | undefined {
  if (workspaceSearchCall(msg.name, msg.args)) return parseWorkspaceSearchOutput(msg.result)
  try {
    const value = JSON.parse(msg.result ?? '')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch { return undefined }
}

/** Distinct files in the hits returned to the agent, in result order, each
 *  with its first snippet. An artifact result is not a file (it has no path:
 *  Artifacts REQ-027.6), so it is not listed as one. */
export function searchFiles(hits: unknown): Hit[] {
  const files = new Map<string, Hit>()
  if (Array.isArray(hits)) for (const hit of hits as Array<Record<string, unknown>>) {
    if (!hit || hit.artifact || typeof hit.path !== 'string' || !hit.path) continue
    if (!files.has(hit.path)) files.set(hit.path, { path: hit.path, ...(typeof hit.snippet === 'string' ? { snippet: hit.snippet } : {}) })
  }
  return [...files.values()]
}

const sectionsOf = (result: Record<string, unknown> | undefined): Section[] =>
  Array.isArray(result?.sections) ? (result!.sections as Section[]).filter(section => typeof section?.section === 'string') : []

/** The search query, from the tool's arguments or the terminal command. */
function searchQuery(msg: ToolMessage): string {
  return workspaceSearchCall(msg.name, msg.args)?.query ?? String(((msg.args ?? {}) as Record<string, unknown>).query ?? '')
}

/** The verb and one-line summary for a workspace tool card (W5). */
export function workspaceCardLine(msg: ToolMessage): { verb: string; summary: string } {
  const terminal = workspaceSearchCall(msg.name, msg.args)
  const args = terminal ? { query: terminal.query } : (msg.args ?? {}) as Record<string, unknown>
  const row = describeToolActivity(terminal ? 'workspace_search' : msg.name, args, terminal ? parse(msg) : msg.result)
  const search = msg.name === 'workspace_search' || !!terminal
  const subject = search ? translate('chat:tool.workspace.searchSubject', { query: String(args.query ?? '') }) : row.subject
  // The search subject names the workspace, so its meta comes without it.
  const meta = search ? row.metaDetail ?? row.meta : row.meta
  return { verb: row.doneVerb, summary: meta ? translate('chat:tool.workspace.summary', { subject, meta }) : subject }
}

function FileResult({ file, words, hidden, read }: { file: Hit; words: string[]; hidden: boolean; read: boolean }) {
  return (
    <div className="min-w-0" data-testid="workspace-search-file" hidden={hidden}>
      <div className="flex min-w-0 items-baseline gap-2">
        <div className="min-w-0 flex-1"><ActivityFileHit path={file.path} /></div>
        {read && <ReadByAgentTag />}
      </div>
      {file.snippet && <div className="search-file-snippet"><Highlight text={file.snippet} words={words} /></div>}
    </div>
  )
}

function SearchDetails({ msg, result }: { msg: ToolMessage; result: Record<string, unknown> }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const wasRead = useReadPath()
  const files = searchFiles(result.hits)
  const capped = files.slice(0, SEARCH_CARD_FILE_CAP)
  const hidden = files.length - capped.length
  const more = typeof result.cursor === 'string' && !!result.cursor
  const query = searchQuery(msg)
  const words = queryWords(query)
  if (!files.length) return <div className="search-empty">{t('chat:activity.search.noMatches')}</div>
  return <>
    <div className="search-hits" data-testid="workspace-search-files">
      {capped.map((file, i) => <FileResult key={file.path} file={file} words={words} hidden={!all && i >= SEARCH_CARD_FILES_SHOWN} read={wasRead(file.path)} />)}
    </div>
    <SearchFooter hidden={capped.length - SEARCH_CARD_FILES_SHOWN} showingAll={all} onToggleAll={() => setAll(value => !value)}
      links={capped.map(file => file.path)} raw={msg.result}
      note={(hidden > 0 || more) && <span data-testid="workspace-search-more">
        {hidden > 0
          ? t('agent:chat.search.moreFilesCounted', { count: hidden, amount: `${hidden}${more ? '+' : ''}`, query })
          : t('agent:chat.search.moreFiles', { query })}
      </span>} />
  </>
}

function WorkspaceSearchCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const terminal = workspaceSearchCall(msg.name, msg.args)
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const [open, toggle] = useSearchOpen(running)
  const result = running ? undefined : parse(msg)
  const query = searchQuery(msg)
  const args = (msg.args ?? {}) as Record<string, unknown>
  const mode = terminal?.mode ?? (typeof args.mode === 'string' ? args.mode : undefined)
  const chips = [...(mode ? [mode[0].toUpperCase() + mode.slice(1)] : []), ...(terminal ? [t('chat:activity.search.terminal')] : [])]
  const action = <button type="button" className="search-act" data-open-workspace-search onClick={() => openWorkspaceSearch(query)}>{t('chat:activity.search.openInWorkspaceSearch')}</button>
  const row = terminal
    ? <ActivityRow family="search" verb={running ? t('chat:activity.verb.search.running') : t('chat:activity.verb.search.done')}
        subject={t('chat:activity.subject.quoted', { query })} expanded={open} onToggle={toggle}
        meta={failed ? (msg.error ?? msg.result ?? '').split('\n').find(Boolean) : describeToolActivity('workspace_search', { query }, result).meta}
        running={running} failed={failed} sweep={running || shimmer} />
    : <ToolActivityRow msg={msg} shimmer={shimmer} expanded={open} onToggle={toggle} />
  return (
    <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status} data-workspace-search>
      {row}
      {open && <div className="search-detail select-text cursor-text" data-search-detail>
        <QueryBar query={query} chips={chips} command={terminal?.command} action={action} />
        {result ? <SearchDetails msg={msg} result={result} />
          : running ? null
          : !failed && <SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={msg.result} />}
        {msg.error && <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-danger">{msg.error}</pre>}
      </div>}
    </div>
  )
}

export function WorkspaceToolCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  if (msg.name === 'workspace_search' || workspaceSearchCall(msg.name, msg.args)) return <WorkspaceSearchCard msg={msg} shimmer={shimmer} />
  return <WorkspaceFileCard msg={msg} shimmer={shimmer} />
}

function WorkspaceFileCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const result = parse(msg)
  const hasDetails = !!result || !!msg.error
  return (
    <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status}>
      <ToolActivityRow msg={msg} shimmer={shimmer} expanded={expanded} onToggle={hasDetails ? () => setExpanded(value => !value) : undefined} />
      {expanded && hasDetails && (
        <div className="mt-1 space-y-1.5 activity-detail select-text cursor-text">
          {result && msg.name === 'workspace_read' && typeof result.text === 'string' && <CodePreview text={result.text} />}
          {result && msg.name === 'workspace_outline' && (
            <div className="max-h-[280px] overflow-auto text-[11px]" data-testid="workspace-outline-sections">
              {sectionsOf(result).map(section => (
                <div key={section.section} className="flex gap-2">
                  <span className="flex-1 truncate text-primary/85">{section.label}</span>
                  <span className="shrink-0 font-mono text-muted">{section.section}</span>
                </div>
              ))}
            </div>
          )}
          {msg.name === 'workspace_read' && <OpenActivityFileLink msg={msg} />}
          {msg.error && <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-snug text-danger">{msg.error}</pre>}
        </div>
      )}
    </div>
  )
}
