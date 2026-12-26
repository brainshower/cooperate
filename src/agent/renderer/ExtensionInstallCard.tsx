import { MadeCard } from './MadeCard'
// =============================================================================
// The install card (Extensions REQ-011, Build Spec C-11): what `extension_add`
// leaves in the agent's message. It asks the user to install or replace, then
// says how that ended: ready, not installed, or removed.
//
// The card keeps no state of its own. It is rebuilt from the persisted tool
// result plus the live installed list and approvals, so it reads the same after
// a restart, and an older card for the same extension stays where it is.
// =============================================================================

import { useEffect, useState, type ReactNode } from 'react'
import { accessSentence } from '../../shared/extensionDeclaration'
import { isRefusal } from '../../shared/extensionData'
import { shownText } from '../../shared/i18n/messageError'
import { ExtensionIcon } from '../../renderer/extensions/extensionIcon'
import { showExtension } from '../../renderer/extensions/openExtensionItem'
import { ensureExtensionsStarted, useExtensionsStore, useWorkspaceExtensions } from '../../renderer/stores/extensionsStore'
import { useAppStore } from '../../renderer/stores/appStore'
import { isJoinedRecord } from '../../renderer/lib/workspace/joinedRecord'
import { useUIStore } from '../../renderer/stores/uiStore'
import { requestExtensionEntry } from '../../renderer/settings/extensionEntryFocus'
import { useT } from '../../renderer/i18n'
import type { ToolMessage } from './codingStore'
import { ToolCard } from './ChatToolCard'
import { useActivityContext } from './activityNavigation'
import { installCardLists, installCardResult, installCardView, type CardAccess } from './extensionInstallCardState'

export { installCardLists, installCardResult, installCardView, type InstallCardView } from './extensionInstallCardState'

const PRIMARY = 'inline-flex h-[35px] items-center rounded-[7px] bg-primary-fill px-[14px] py-[8px] text-[12.5px] font-semibold text-inverse hover:bg-primary-fill-hover hover:opacity-90 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:cursor-default disabled:opacity-40'
const GHOST = 'inline-flex h-[35px] items-center rounded-[7px] border border-strong bg-transparent px-[13px] py-[7px] text-[12.5px] text-primary hover:bg-surface-2 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] disabled:cursor-default disabled:opacity-40'

export function InstallCardButton({ primary, children, ...props }: { primary?: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={primary ? PRIMARY : GHOST}>{children}</button>
}

/** Icon tile, title and the version line under it. `muted` greys the icon (nothing of the extension
 *  runs: not installed, or removed); `titleMuted` greys the title too, for an extension that is gone. */
export function InstallCardHead({ icon, title, versionLine, muted = false, titleMuted = false }: { icon: string | null; title: string; versionLine?: string; muted?: boolean; titleMuted?: boolean }) {
  return <div data-install-card-head className="flex items-center gap-[10px]">
    <span data-install-card-tile className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] bg-surface-3">
      <ExtensionIcon name={icon} size={16} muted={muted} />
    </span>
    <span className="min-w-0">
      <span data-install-card-title className={`block text-[13px] font-semibold leading-[20.15px] ${titleMuted ? 'text-[var(--text-muted)]' : 'text-primary'}`}>{title}</span>
      {versionLine && <span data-install-card-version className="block text-[11px] leading-[17.05px] text-[var(--text-muted)]">{versionLine}</span>}
    </span>
  </div>
}

/** One row per thing the extension can reach; what a replace adds is marked New. */
export function InstallCardSkillSample({sample}:{sample?:import('../../shared/extensionData').SkillTrialSample}) {
  if (!sample) return null
  return <section data-extension-skill-trial className="px-[14px] py-[10px] text-[12px]">
    <strong>{sample.skill}</strong>
    <p>{sample.request}</p>
    <p className="whitespace-pre-wrap">{sample.sample}</p>
  </section>
}

export function InstallCardAccess({ entries, marksNew }: { entries: CardAccess[]; marksNew: boolean }) {
  const t = useT()
  if (entries.length === 0) return null
  return <ul data-install-card-access className="m-0 flex list-none flex-col gap-[6px] p-0">
    {entries.map(entry => {
      const added = marksNew && entry.added === true
      return <li key={entry.id} data-access-entry={entry.id} className={`flex items-center gap-[8px] text-[12px] leading-[18.6px] ${added ? 'font-medium text-primary' : 'text-secondary'}`}>
        <span aria-hidden className="h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--text-muted)]" />
        <span className="min-w-0">{accessSentence(entry)}
          {added && <span data-access-new className="ml-[6px] rounded-[5px] border border-strong px-[6px] py-[1px] text-[10px] font-semibold text-primary">{t('extensions:card.new')}</span>}
        </span>
      </li>
    })}
  </ul>
}

/** The title and version line of an Install or Replace request. */
export function useInstallRequestText(): (request: { kind: 'install' | 'replace'; name: string; installedVersion: number | null; version: number }) => { title: string; versionLine: string } {
  const t = useT()
  return ({ kind, name, installedVersion, version }) => kind === 'replace' && installedVersion !== null
    ? { title: t('extensions:card.replaceTitle', { name }), versionLine: t('extensions:card.replaceVersion', { installed: installedVersion, next: version }) }
    : { title: t('extensions:card.installTitle', { name }), versionLine: t('extensions:card.version', { version }) }
}

/** Answers a request and reloads the lists the cards read. A refusal comes back as its message.
 *  `servedIn`: the joined workspace whose server holds the request; it answers there, and a screen
 *  not in control is told by its strip, the card unchanged (Always-On Server Fixes REQ-003 AC3). */
export async function answerExtensionApproval(requestId: string, answer: 'install' | 'not-now', servedIn?: string): Promise<string | null> {
  try {
    const reply = await (servedIn ? window.electronAPI.extensionApprovalAnswer(requestId, answer, servedIn) : window.electronAPI.extensionApprovalAnswer(requestId, answer))
    if (servedIn) await useExtensionsStore.getState().refreshServed(servedIn)
    else await useExtensionsStore.getState().refresh()
    if (isRefusal(reply) && reply.code === 'not-in-control') return null
    return isRefusal(reply) ? shownText(reply.message) : null
  } catch (reason) {
    return shownText(reason instanceof Error ? reason.message : String(reason))
  }
}

/** The reading view and the card must agree about whose requests are waiting. */
export function useInstallCardLists(workspaceId: string | null) {
  const joined = useAppStore(state => !!workspaceId && isJoinedRecord(state.workspaces.find(candidate => candidate.id === workspaceId)))
  const servedAnswer = useExtensionsStore(state => (workspaceId ? state.served[workspaceId] : undefined))
  const servedViews = useWorkspaceExtensions(workspaceId)
  const ownApprovals = useExtensionsStore(state => state.approvals)
  const ownInstalled = useExtensionsStore(state => state.installed)
  const ownLoaded = useExtensionsStore(state => state.installedLoaded)
  useEffect(() => { ensureExtensionsStarted() }, [])
  return installCardLists({ approvals: ownApprovals, installed: ownInstalled, loaded: ownLoaded }, joined, servedAnswer, servedViews.list)
}

export function ExtensionInstallCard({ msg, shimmer, made, hideResult }: { msg: ToolMessage; shimmer?: boolean; made?: boolean; hideResult?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const requestText = useInstallRequestText()
  const result = installCardResult(msg)
  const requestId = result?.requestId
  const extensionId = result?.extension.id
  // A joined workspace's card is its server's: its requests and list (REQ-003).
  const workspaceId = context?.workspaceId ?? null
  const lists = useInstallCardLists(workspaceId)
  const approval = requestId ? lists.approvals.find(candidate => candidate.requestId === requestId) : undefined
  const view = lists.installed.find(candidate => candidate.id === extensionId)
  const loaded = lists.loaded
  // A newer request for the same extension is waiting: this card's was withdrawn by it, not by a Remove.
  const newerWaiting = lists.approvals.some(candidate => candidate.extensionId === extensionId && candidate.requestId !== requestId && candidate.state === 'pending')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Unchanged code, a refused call or a result that isn't one: the tool row says what happened.
  if (!result) return <ToolCard msg={msg} shimmer={shimmer} />

  const card = installCardView(result, approval, view, loaded, newerWaiting)
  const name = view?.name ?? approval?.name ?? result.extension.name
  const icon = view?.icon ?? approval?.icon ?? result.extension.icon
  const answer = async (choice: 'install' | 'not-now') => {
    if (!card.requestId || busy) return
    setBusy(true)
    setError('')
    const refused = await answerExtensionApproval(card.requestId, choice, lists.served && workspaceId ? workspaceId : undefined)
    setBusy(false)
    if (refused) setError(refused)
  }
  const manage = () => {
    requestExtensionEntry(result.extension.id)
    useUIStore.getState().openSettings({ screen: 'global', section: 'extensions' })
  }
  const show = () => { if (context?.workspaceId) void showExtension(context.workspaceId, result.extension.id, context.sourcePanelId) }

  // Quick Chat keeps the decision inline and the finished result in AnswerLinks.
  if (hideResult && (card.state === 'ready' || card.state === 'removed')) return null
  if (made) {
    if (card.state !== 'ready' && card.state !== 'removed') return null
    return <MadeCard kind="extension" name={name} open={show} missing={card.state === 'removed'}
      sub={t('extensions:card.version', { version: card.version })} icon={<ExtensionIcon name={icon} size={18} />} />
  }
  const asking = card.state === 'install' || card.state === 'replace' || card.state === 'checking'
  const off = card.state === 'not-installed' || card.state === 'removed'
  const updating = card.state === 'checking' && view?.updatePendingVersion === card.version
  const head = updating ? { title: t('extensions:card.checkingUpdate', { name }), versionLine: t('extensions:card.version', { version: card.version }) }
    : asking ? requestText({ kind: card.kind, name, installedVersion: card.installedVersion, version: card.version })
    : card.state === 'ready' ? { title: t('extensions:card.readyTitle', { name }), versionLine: t('extensions:card.version', { version: card.version }) }
      : card.state === 'not-replaced' ? { title: t('extensions:card.notReplacedTitle', { name }), versionLine: t('extensions:card.stillInstalled', { version: card.version }) }
        : { title: card.state === 'removed' ? t('extensions:card.removedTitle', { name }) : t('extensions:card.notInstalledTitle', { name }), versionLine: undefined }
  const pressable = card.state === 'install' || card.state === 'replace'
  return <div data-install-card={result.extension.id} data-install-card-state={card.state}
    className="flex w-full flex-col gap-[12px] rounded-[10px] border border-strong bg-surface-1 p-[14px]">
    <InstallCardHead icon={icon} title={head.title} versionLine={head.versionLine} muted={off} titleMuted={card.state === 'removed'} />
    {asking && !updating && <InstallCardSkillSample sample={result.skillSample} />}
    {asking && !updating && <InstallCardAccess entries={card.accessEntries} marksNew={card.kind === 'replace'} />}
    {card.state === 'ready' && view?.howTo && <p data-install-card-howto className="m-0 text-[12px] leading-[18.6px] text-secondary">{view.howTo}</p>}
    {updating && view?.updateError && <p role="alert" className="m-0 text-[12px] leading-[18.6px] text-[var(--status-failed)]">{view.updateError}</p>}
    {error && <p role="alert" data-install-card-error className="m-0 truncate text-[12px] leading-[18.6px] text-[var(--status-failed)]">{error}</p>}
    {pressable && <div className="flex gap-[8px]">
      <InstallCardButton data-testid="extension-approve" primary disabled={busy} onClick={() => { void answer('install') }}>{card.state === 'replace' ? t('extensions:card.replace') : t('extensions:card.install')}</InstallCardButton>
      <InstallCardButton data-testid="extension-decline" disabled={busy} onClick={() => { void answer('not-now') }}>{t('extensions:card.notNow')}</InstallCardButton>
    </div>}
    {card.state === 'ready' && <div className="flex gap-[8px]">
      <InstallCardButton primary onClick={show}>{t('extensions:card.showMe')}</InstallCardButton>
      <InstallCardButton onClick={manage}>{t('extensions:card.manage')}</InstallCardButton>
    </div>}
    {(card.state === 'not-installed' || card.state === 'not-replaced') && card.requestId && <div>
      <InstallCardButton data-testid="extension-approve" disabled={busy} onClick={() => { void answer('install') }}>{card.state === 'not-replaced' ? t('extensions:card.replace') : t('extensions:card.install')}</InstallCardButton>
    </div>}
  </div>
}
