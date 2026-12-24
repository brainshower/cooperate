// Canvas terminals, Pi's browser panels and locks, in plain words. Typing shows
// the text and keys; a screen read shows its last lines; a page search reuses
// the web search card's result rows; a lock says who is waiting and for how long.

import { ArrowSquareOut, Info } from '@phosphor-icons/react'
import { ActivityRow } from './ActivityRow'
import type { ToolMessage } from './codingStore'
import { activityResult, describeToolActivity } from '../../shared/agentActivity'
import { useActivityNavigation, useActivityContext } from './activityNavigation'
import { QueryBar, SearchFooter, useSearchOpen } from './SearchParts'
import { WebResults } from './ChatWebSearchCard'
import { urlCrumbs, type WebHit } from './searchActivity'
import { useCanvasIndex } from './ChatCanvasCard'
import { panelFailure, sectionHeading } from './canvasActivity'
import { useT } from '../../renderer/i18n'
import { CLI_PERMISSIONS, cliAccessLabel } from '../../shared/cliPermissions'
import { useUIStore } from '../../renderer/stores/uiStore'

export const TERMINAL_CARD_TOOLS = new Set(['terminal_type', 'terminal_press', 'terminal_read', 'terminal_acquire'])
export const BROWSER_CARD_TOOLS = new Set(['browser_search', 'browser_read', 'browser_open', 'browser_navigate', 'browser_click', 'browser_snapshot', 'browser_close'])
export const LOCK_CARD_TOOLS = new Set(['lock_acquire', 'lock_release'])
export const isPanelCardTool = (name: string) => TERMINAL_CARD_TOOLS.has(name) || BROWSER_CARD_TOOLS.has(name) || LOCK_CARD_TOOLS.has(name)

/** What each tool tried, for its "Couldn't …" line. */
const COULDNT = {
  terminal_type: 'typeIn', terminal_press: 'pressKey', terminal_read: 'readTerminal', terminal_acquire: 'useTerminal',
  browser_search: 'searchPage', browser_read: 'readPage', browser_open: 'openPage', browser_navigate: 'openPage',
  browser_click: 'click', browser_snapshot: 'inspectPage', browser_close: 'closeBrowser', lock_acquire: 'lock', lock_release: 'unlock',
} as const

/** Host codes that mean the page or panel wasn't ready yet. */
const NOT_READY = new Set(['webview-not-ready', 'panel-not-mounted', 'page-search-unavailable', 'guest-dom-unavailable', 'no-browser'])

/** The setting a "…-disabled" refusal names, as "Browser control". */
function settingName(code: string | undefined, t: ReturnType<typeof useT>): string | undefined {
  for (const surface of CLI_PERMISSIONS) for (const cell of [surface.read, surface.navigate, surface.control]) {
    if (cell && cell.code === code) return t('chat:activity.panel.failure.setting', { surface: t(surface.labelKey), access: cliAccessLabel(cell.access).toLowerCase() })
  }
  return undefined
}

/** Lines of a screen read shown before "Raw output". */
export const SCREEN_LINES_SHOWN = 12

type Rec = Record<string, unknown>
const obj = (value: unknown): Rec => value && typeof value === 'object' && !Array.isArray(value) ? value as Rec : {}
const str = (value: unknown): string => typeof value === 'string' ? value : ''

/** The key a trailing newline sends. */
const RETURN_KEY = 'enter'
/** A key name as a keycap label. */
const keyLabel = (key: string) => ({ enter: 'Return', return: 'Return', escape: 'Esc', esc: 'Esc', tab: 'Tab', space: 'Space', backspace: 'Delete', up: '↑', down: '↓', left: '←', right: '→' } as Record<string, string>)[key.toLowerCase()] ?? key

/** The page section a hit points to, as a link that lands on it. */
export function sectionUrl(url: string, label: string): string {
  if (!url || !label) return url
  return `${url.replace(/#.*$/, '')}#:~:text=${encodeURIComponent(label)}`
}

/** A host message as one readable line: the full text, without the JSON around it. */
function parsedSentence(text: string): string {
  const { message } = panelFailure(text)
  const start = text.indexOf('{')
  if (start < 0) return message
  try {
    const parsed = obj(JSON.parse(text.slice(start)))
    const full = str(parsed.message) || str(parsed.error).replace(/^[a-z][a-z0-9-]+:\s*/, '')
    return full || message
  } catch { return message }
}

export function PanelToolCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const row = useActivityNavigation(msg)
  const context = useActivityContext()
  const index = useCanvasIndex()
  const args = obj(msg.args), result = activityResult(msg.result)
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const raw = failed ? msg.error ?? msg.result : msg.result
  const failure = failed ? panelFailure(msg.error ?? (typeof msg.result === 'string' ? msg.result : undefined)) : undefined
  const desc = describeToolActivity(msg.name, args, msg.result)
  const panelName = str(result.panelName) || row.subject
  const action = COULDNT[msg.name as keyof typeof COULDNT]
  let verb = running ? row.runningVerb : failed ? (action ? t(`chat:activity.panel.couldnt.${action}`) : t('chat:activity.failed.other', { verb: row.doneVerb })) : row.doneVerb
  let subject: React.ReactNode = row.subject
  // The page as it was then: the title Pi read from it, else its site. Never the
  // panel's current title, which belongs to whatever page it shows now.
  const page = BROWSER_CARD_TOOLS.has(msg.name) ? index.pageOf.get(msg.id) : undefined
  const pageUrl = urlCrumbs(page?.url || str(result.url ?? args.url))
  const pageHost = pageUrl.host
  if (BROWSER_CARD_TOOLS.has(msg.name) && msg.name !== 'browser_search') {
    // With no title, the site and its path say more than the site alone.
    const pageTitle = str(result.title ?? result.pageTitle ?? obj(result.page).title) || page?.title
    subject = pageTitle || [pageHost, ...pageUrl.crumbs].filter(Boolean).join(' › ') || t('chat:activity.subject.browserPage')
  }
  // A bare code with no words of its own gets a short phrase instead.
  const bare = failure?.kind === 'other' && (!failure.message || failure.message === failure.code)
  const bareKind = bare ? (/^stale-/.test(failure!.code ?? '') ? 'changed' : NOT_READY.has(failure!.code ?? '') ? 'notReady' : 'unknown') : undefined
  const reason = failure && (bareKind ? t(`chat:activity.panel.failure.${bareKind}Reason`)
    : ({ disabled: t('chat:activity.panel.failure.offReason'), declined: t('chat:activity.panel.failure.declinedReason'), invalid: t('chat:activity.panel.failure.invalidReason'), other: failure.message || undefined })[failure.kind])
  let meta: React.ReactNode = failed ? reason : row.meta
  let inline: React.ReactNode = null
  let body: React.ReactNode = null
  let startOpen = false

  if (msg.name === 'terminal_type' || msg.name === 'terminal_press') {
    if (!failed && !running) verb = msg.name === 'terminal_type' ? t('chat:activity.panel.typedIn') : t('chat:activity.panel.pressedIn')
    subject = panelName
    const typed = str(args.text), key = str(args.key)
    inline = <div className="panel-typed" data-panel-typed>
      {typed && <span className="search-query" data-panel-typed-text>{typed.replace(/[\r\n]+$/, '')}</span>}
      {(key || /[\r\n]$/.test(typed)) && <kbd className="panel-key" data-panel-key>{keyLabel(key || RETURN_KEY)}</kbd>}
    </div>
  } else if (msg.name === 'terminal_acquire') {
    const action = str(result.action)
    if (action === 'ownership requested') { verb = t('chat:activity.panel.askedToUse'); meta = <span className="canvas-pill" data-tone="warn" data-canvas-pill>{t('chat:activity.panel.waitingForYou')}</span> }
    else if (!failed && !running && (action === 'claimed' || action === 'owned')) verb = t('chat:activity.panel.tookOver')
    subject = panelName
  } else if (msg.name === 'terminal_read' && !failed && !running) {
    subject = panelName
    const screen = str(result.text ?? obj(result.result).text).replace(/\s+$/, '')
    const lines = screen ? screen.split('\n') : []
    meta = [str(result.foregroundApp), lines.length ? t('chat:activity.panel.lines', { count: lines.length }) : ''].filter(Boolean).join(' · ')
    const shown = lines.slice(-SCREEN_LINES_SHOWN)
    body = <>
      {lines.length ? <pre className="panel-screen" data-panel-screen>{shown.join('\n')}</pre> : <div className="search-empty">{t('chat:activity.panel.emptyScreen')}</div>}
      <SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw}
        note={lines.length > shown.length ? t('chat:activity.panel.lastLines', { shown: shown.length, total: lines.length }) : undefined}
        extra={row.onNavigate ? <button type="button" className="search-act" onClick={row.onNavigate}>{t('chat:activity.panel.showTerminal')}</button> : undefined} />
    </>
  } else if (msg.name === 'browser_search' && failed) {
    subject = t('chat:activity.subject.quoted', { query: str(args.query) })
  } else if (msg.name === 'browser_search') {
    const query = str(args.query)
    subject = t('chat:activity.subject.quoted', { query })
    const url = str(result.url)
    const hits = Array.isArray(result.hits) ? result.hits.map(obj) : []
    const { host, crumbs } = urlCrumbs(url)
    const webHits: WebHit[] = hits.map(hit => {
      const label = sectionHeading(str(hit.sectionLabel)) || str(hit.section)
      return { title: label, url: sectionUrl(url, label), snippet: str(hit.snippet) || undefined, crumb: [host, ...crumbs, label].filter(Boolean).join(' › ') }
    })
    meta = running ? undefined : t('chat:activity.panel.sections', { count: webHits.length })
    startOpen = true
    body = running ? null : <>
      <QueryBar query={query} chips={[t('chat:activity.panel.inPage')]}
        action={row.onNavigate ? <button type="button" className="search-act" data-panel-show onClick={row.onNavigate}>{t('chat:activity.panel.showPanel')}<ArrowSquareOut size={11} aria-hidden="true" /></button> : undefined} />
      {webHits.length ? <WebResults call={{ query }} hits={webHits} raw={raw} workspaceId={context?.workspaceId} />
        : <><div className="search-empty">{t('chat:activity.panel.noSections')}</div><SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw} /></>}
    </>
  } else if ((msg.name === 'browser_open' || msg.name === 'browser_navigate') && !failed && !running) {
    // The page title, with the site it is on.
    meta = pageHost && typeof subject === 'string' && !subject.startsWith(pageHost) ? pageHost : undefined
  } else if (msg.name === 'browser_read' && !failed && !running) {
    const text = typeof msg.result === 'string' && !msg.result.trim().startsWith('{') ? msg.result : str(result.markdown ?? result.text ?? result.content)
    const words = text.split(/\s+/).filter(word => word && !/^[#>*|-]+$/.test(word)).length
    // A section read names the section's heading, not its handle.
    const section = str(args.section) ? index.sections.get(str(args.section)) : undefined
    meta = [section, words ? t('chat:activity.panel.words', { count: words }) : ''].filter(Boolean).join(' · ') || undefined
  } else if (msg.name === 'lock_acquire') {
    if (!failed && !running) {
      const waiters = Array.isArray(obj(result.lock).waiters) ? (obj(result.lock).waiters as unknown[]).length : 0
      meta = waiters ? t('chat:activity.panel.waiting', { count: waiters }) : undefined
    }
  } else if (msg.name === 'lock_release' && !failed && !running) {
    const taken = index.locks.get(str(args.lockId))
    if (taken && msg.createdAt) {
      const minutes = Math.floor((msg.createdAt - taken) / 60_000)
      meta = minutes >= 1 ? t('chat:activity.panel.heldFor', { count: minutes }) : t('chat:activity.panel.heldUnderMinute')
    }
  }

  if (failure) {
    const setting = settingName(failure.code, t)
    const sentence = failure.kind === 'disabled' ? (setting ? t('chat:activity.panel.failure.off', { setting }) : t('chat:activity.panel.failure.offAny'))
      : failure.kind === 'declined' ? t('chat:activity.panel.failure.declined')
      : failure.kind === 'invalid' ? t('chat:activity.panel.failure.invalid')
      : bareKind ? t(`chat:activity.panel.failure.${bareKind}`)
      : parsedSentence(msg.error ?? '') || t('chat:activity.panel.failure.unknown')
    inline = null
    body = <>
      <div className="search-error canvas-banner" role="alert" data-panel-failure={failure.kind}>
        <Info size={14} aria-hidden="true" /><span>{sentence}</span>
        {failure.kind === 'disabled' && (
          <button
            type="button"
            className="search-act"
            data-panel-open-settings
            onClick={() => useUIStore.getState().openSettings({
              screen: 'global', section: 'terminal-agents',
            })}
          >
            {t('chat:activity.panel.failure.openSettings')}
          </button>
        )}
      </div>
      <SearchFooter hidden={0} showingAll onToggleAll={() => {}} links={[]} raw={raw} />
    </>
    startOpen = false
  }

  const [open, toggle] = useSearchOpen(running, startOpen && !!body)
  return <div className="text-[12px] cate-fade-in" data-tool-name={msg.name} data-tool-status={msg.status} data-panel-card>
    <ActivityRow {...row} family={desc.family} verb={verb} subject={subject} meta={meta} subjectInteractive={!!row.onNavigate}
      running={running} failed={failed} sweep={running || shimmer} expanded={body ? open : undefined} onToggle={body ? toggle : undefined} raw={body ? undefined : raw} />
    {inline}
    {body && open && <div className="search-detail select-text cursor-text" data-panel-detail>{body}</div>}
  </div>
}
