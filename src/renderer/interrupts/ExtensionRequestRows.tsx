// =============================================================================
// The two extension requests under Needs input (Build Spec C-14):
//   - an agent asking to change an item it doesn't control (REQ-041.2), answered
//     through the interrupt, as board and map join requests are;
//   - an agent with no chat asking to install or replace an extension
//     (REQ-007.8, REQ-011.7), answered as the install card is.
// =============================================================================

import { useEffect, useState } from 'react'
import { Trans } from 'react-i18next'
import type { Interrupt } from '../../shared/types'
import type { ExtensionApproval } from '../../shared/extensionData'
import { shownText } from '../../shared/i18n/messageError'
import { answerExtensionApproval, installCardLists, InstallCardAccess, InstallCardSkillSample, InstallCardHead, useInstallRequestText } from '../../agent/renderer/ExtensionInstallCard'
import { ExtensionIcon } from '../extensions/extensionIcon'
import { openExtensionItemAsUser } from '../extensions/openExtensionItem'
import { ensureExtensionsStarted, useExtensionsStore, useExtensionView, useWorkspaceExtensions } from '../stores/extensionsStore'
import { useAppStore } from '../stores/appStore'
import { isJoinedRecord } from '../lib/workspace/joinedRecord'
import { useChatsStore } from '../stores/chatsStore'
import { useT } from '../i18n'
import { chatFor } from './interruptSurface'

export interface ItemControlPayload { itemId: string; itemName: string; extensionId: string; recordPlural: string }

/** An agent's request to change an extension's item. */
export function itemControlRequest(record: Interrupt): ItemControlPayload | null {
  const payload = record.payload as Partial<ItemControlPayload> | undefined
  return record.reason === 'join-request' && !!payload && typeof payload.itemId === 'string' && typeof payload.extensionId === 'string'
    ? { itemId: payload.itemId, itemName: payload.itemName ?? '', extensionId: payload.extensionId, recordPlural: payload.recordPlural ?? '' } : null
}

/** A terminal agent's request to install or replace an extension. */
export function installApprovalRequest(record: Interrupt): ExtensionApproval | null {
  const approval = (record.payload as { extensionApproval?: ExtensionApproval } | undefined)?.extensionApproval
  return approval && typeof approval.requestId === 'string' ? approval : null
}

const ROW = 'mb-1 flex flex-col gap-1.5 rounded-md bg-surface-2 px-2 py-2 text-[11px] text-primary'
const PRIMARY = 'rounded bg-primary-fill px-2 py-0.5 font-medium text-inverse hover:bg-primary-fill-hover hover:opacity-90 disabled:cursor-default disabled:opacity-40'
const PLAIN = 'rounded px-1.5 py-0.5 text-secondary hover:bg-hover disabled:cursor-default disabled:opacity-40'

/** `inFrame`: shown inside the item's own panel, where there is nothing to open. */
export function ItemControlRequestRow({ record, request, inFrame }: { record: Interrupt; request: ItemControlPayload; inFrame?: boolean }) {
  const t = useT()
  const extension = useExtensionView(request.extensionId)
  // Read through the store so the row follows the chat being renamed.
  const chat = useChatsStore(() => chatFor(record)?.chat.title) ?? record.actor.displayName
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { ensureExtensionsStarted() }, [])
  const respond = async (resolution: 'accept' | 'decline') => {
    setBusy(true)
    setError('')
    try { await window.electronAPI.interruptRespond({ id: record.id, resolution }) }
    catch (reason) { setError(shownText(reason instanceof Error ? reason.message : String(reason))) }
    finally { setBusy(false) }
  }
  return <div data-interrupt-id={record.id} data-item-control-request={request.itemId} className={ROW}>
    <div className="text-[11px] font-semibold text-secondary">{t('extensions:needsInput.controlTitle')}</div>
    <div data-request-item className="flex min-w-0 items-center gap-1.5 font-semibold">
      <ExtensionIcon name={extension?.icon} size={14} muted={extension?.removed === true} className="shrink-0" />
      <span className="truncate">{request.itemName}</span>
    </div>
    <div data-request-line><Trans ns="extensions" i18nKey="needsInput.controlLine" values={{ chat, records: request.recordPlural }} components={{ chat: <strong className="font-semibold" /> }} /></div>
    {record.narrative && <div data-interrupt-narrative className="whitespace-pre-wrap text-secondary">{t('extensions:needsInput.narrative', { text: record.narrative })}</div>}
    {error && <div role="alert" className="text-[var(--status-failed)]">{error}</div>}
    <div className="flex gap-1">
      <button type="button" className={PRIMARY} disabled={busy || !record.affordances.accept} onClick={() => { void respond('accept') }}>{t('extensions:needsInput.allow')}</button>
      <button type="button" className={PLAIN} disabled={busy || !record.affordances.decline || record.joinApproval?.applied === true} onClick={() => { void respond('decline') }}>{t('extensions:needsInput.decline')}</button>
      {!inFrame && <button type="button" className={PLAIN} onClick={() => { void openExtensionItemAsUser(record.workspaceId, request.itemId) }}>{t('extensions:needsInput.openIt')}</button>}
    </div>
  </div>
}

export function InstallApprovalRow({ record, approval: asked }: { record: Interrupt; approval: ExtensionApproval }) {
  const t = useT()
  const requestText = useInstallRequestText()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A joined workspace's request is its server's, as on the chat's card (Always-On Server Fixes
  // REQ-003, REQ-018 AC1, AC5): read from the server's list and answered there, by the screen in
  // control. While that list isn't here there is nothing to press, never this computer's (INV-01).
  const joined = useAppStore(state => isJoinedRecord(state.workspaces.find(candidate => candidate.id === record.workspaceId)))
  const servedAnswer = useExtensionsStore(state => state.served[record.workspaceId])
  const servedViews = useWorkspaceExtensions(record.workspaceId)
  const ownApprovals = useExtensionsStore(state => state.approvals)
  const ownInstalled = useExtensionsStore(state => state.installed)
  const ownLoaded = useExtensionsStore(state => state.installedLoaded)
  const lists = installCardLists({ approvals: ownApprovals, installed: ownInstalled, loaded: ownLoaded }, joined, servedAnswer, servedViews.list)
  const served = lists.served ? lists.approvals.find(candidate => candidate.requestId === asked.requestId) : undefined
  const approval = served ?? asked
  const answerable = !lists.served || served?.state === 'pending'
  const head = requestText({ kind: approval.kind, name: approval.name, installedVersion: approval.installedVersion, version: approval.newVersion })
  const answer = async (choice: 'install' | 'not-now') => {
    setBusy(true)
    setError('')
    const refused = await answerExtensionApproval(approval.requestId, choice, lists.served ? record.workspaceId : undefined)
    setBusy(false)
    if (refused) setError(refused)
  }
  return <div data-interrupt-id={record.id} data-install-approval-request={approval.requestId} className={ROW}>
    <InstallCardHead icon={approval.icon} title={head.title} versionLine={head.versionLine} />
    <InstallCardSkillSample sample={approval.skillSample} />
    <InstallCardAccess entries={approval.accessEntries} marksNew={approval.kind === 'replace'} />
    {error && <div role="alert" className="text-[var(--status-failed)]">{error}</div>}
    <div className="flex gap-1">
      <button type="button" className={PRIMARY} disabled={busy || !answerable} onClick={() => { void answer('install') }}>{approval.kind === 'replace' ? t('extensions:card.replace') : t('extensions:card.install')}</button>
      <button type="button" className={PLAIN} disabled={busy || !answerable} onClick={() => { void answer('not-now') }}>{t('extensions:card.notNow')}</button>
    </div>
  </div>
}
