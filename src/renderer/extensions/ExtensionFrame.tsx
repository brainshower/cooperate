// =============================================================================
// The frame of an extension panel (Build Spec C-2 – C-7, B.4 #1; REQ-015,
// REQ-018): no header of its own — the panel's tab shows the extension's icon
// and the open item's name, and carries the ⋯ menu (panelMenu.ts). Then the requests for control of the item, the read-only band,
// the extension's own content edge to edge, and under it the pending strip
// (C-26, REQ-055) when the user changed the item since its agent last looked.
// When there is nothing of the
// extension to show (it was removed, it works only in local workspaces, the
// item is gone) the frame says so instead, and the content is never mounted.
//
// In a workspace joined to a server that serves its extensions (Always-On
// Server REQ-030, Build Spec C-19), all of this reads the server's list: an
// extension the server hasn't says so (`not-on-server`), whatever this computer
// has; one it removed shows the removed state; while the list isn't here, or the
// server can't be reached, the frame waits (`pending`: the connection card
// covers the workspace) and asks for its item again once the list is back.
// =============================================================================

import { DataSourcesDialog } from './sources/DataSourcesDialog'
import { NeedsFilesState, MissingSourceState } from './sources/SourceStates'
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ExtensionView, ItemDeleteInfo, ItemReleaseResult } from '../../shared/extensionData'
import type { AppKey } from '../../shared/i18n'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { usePanelMenu } from '../panels/panelMenu'
import { usePanelReload } from '../panels/panelReload'
import { askAgentToFixSource } from './sources/askAgentToFixSource'
import { ServerUnavailable } from './sources/ServerUnavailable'
import { PanelToolApprovals } from './sources/PanelToolApprovals'
import ParticipationRequests from '../interrupts/ParticipationRequests'
import PendingStrip from '../shared/PendingStrip'
import { PanelUpdateNotice } from '../shared/PanelUpdateNotice'
import { useExtensionsStore, useWorkspaceExtensions } from '../stores/extensionsStore'
import { useAppStore } from '../stores/appStore'
import { useT } from '../i18n'
import { useExtensionIdentity } from './extensionIdentity'
import { useExtensionItem } from './useExtensionItem'
import { ExtensionBand } from './ExtensionBand'
import { BrokenState, ItemNotFoundState, LocalOnlyState, NotInstalledState, NotOnServerState, RemovedState } from './ExtensionStates'
import { LoadingState, type LoadingDetails } from './LoadingState'
import { STATUS_AFTER_MS, useLoadStatus } from '../shared/useLoadStatus'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'
import { useWorkspaceServer } from '../lib/workspace/workspaceServer'
import { EXTENSION_MENU_ACTIONS, extensionMenuItems, type ExtensionMenuAction } from './extensionMenu'
import { archiveItem, deleteItem, deleteUnavailableNotice, itemDeleteInfo, relocateItem, renameItem, restoreItem, type ItemActionTarget } from './itemActions'
import { RenameItemDialog } from './RenameItemDialog'
import { DeleteItemDialog } from './DeleteItemDialog'
import { UndoNotice } from './sources/UndoNotice'
import { ChangeNotice } from './sources/ChangeNotice'
import { LookAlikeNotice } from './sources/LookAlikeNotice'
import { pendingSummary } from './pendingSummary'
import { keepOffered } from '../nav/WorkspaceFolderPicker'

/** Why a Send did not reach the agent, as the strip says it. */
const SEND_FAILURES: Partial<Record<Exclude<ItemReleaseResult, { ok: true }>['code'], AppKey>> = {
  'no-agent': 'extensions:strip.failed.noAgent',
  'no-chat': 'extensions:strip.failed.noChat',
  'delivery-failed': 'extensions:strip.failed.noChat',
}

export type ExtensionFrameMode = 'pending' | 'removed' | 'local-only' | 'not-on-server' | 'not-installed' | 'not-found' | 'unread' | 'content'

/** What the frame hands the extension's content. */
export interface ExtensionFrameContent {
  /** Goes up by one each time the user picks Reload. */
  reloads: number
  /** The extension's name, as the user reads it. */
  name: string
  view: ExtensionView | undefined
  /** What the panel is called: its item's name. */
  label: string
  /** The joined server the extension comes from. */
  server?: string
  /** When the panel began to wait for it, if it did. */
  since: number | null
  /** The loading status's details, as the user left them. */
  details: LoadingDetails
}

export interface ExtensionFrameProps {
  workspaceId: string
  panelId: string
  extensionId?: string
  /** The item this panel shows; none for an extension from before items. */
  itemId?: string
  /** The extension's content (its webview). Rendered only when there is something to show. */
  children: (content: ExtensionFrameContent) => ReactNode
}

/** "notes", "notes and groups", "notes, groups and tags". */
export function joinWords(words: string[], and: (list: string, last: string) => string): string {
  return words.length < 2 ? words[0] ?? '' : and(words.slice(0, -1).join(', '), words[words.length - 1])
}

export function ExtensionFrame({ workspaceId, panelId, extensionId, itemId, children }: ExtensionFrameProps) {
  const t = useT()
  const identity = useExtensionIdentity(extensionId, workspaceId)
  const { view } = identity
  const itemState = useExtensionItem(workspaceId, itemId)
  const item = itemState.status === 'ok' ? itemState.item : null
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? '')
  const server = useWorkspaceServer(workspaceId)
  const panelTitle = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[panelId]?.title)
  const [reloads, setReloads] = useState(0)
  const [showSources, setShowSources] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState<ItemDeleteInfo | null>(null)

  const mode: ExtensionFrameMode = !extensionId ? 'removed'
    : !identity.loaded ? 'pending'
      : identity.notOnServer ? 'not-on-server'
      // Removed is for a tombstone only: an id this computer never had isn't installed here (DGAP-030).
      : identity.notInstalled ? 'not-installed'
      : identity.removed ? 'removed'
        // The server runs its own extension's program (REQ-030): local-only is for today's path only.
        : !identity.served && view?.serverBacked && !!rootPath && !isLocalLocator(rootPath) ? 'local-only'
          : itemState.status === 'loading' ? 'pending'
            : itemState.status === 'failed' ? 'unread'
              : itemState.status === 'gone' || item?.missing ? 'not-found'
                : 'content'

  // Waiting shows a status, except where the connection card covers the workspace.
  const usable = useAppStore(state => workspaceRuntime(state.workspaces.find(workspace => workspace.id === workspaceId)).editable)
  const waiting = mode === 'pending' && usable
  const waitingSince = useRef<number | null>(null)
  if (waiting) waitingSince.current ??= Date.now()
  const { elapsed } = useLoadStatus(waiting, waitingSince.current ?? 0)
  const [asking, setAsking] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const details: LoadingDetails = { open: detailsOpen, onToggle: () => setDetailsOpen(open => !open) }

  // The server's list is back (first read, or a rejoin): the item is asked for again, as one that
  // couldn't be read while it was away is refused until something asks.
  const servedNow = identity.served && identity.loaded
  // A join dropped or made again: the page opens again (its old route is gone), with the server's new one.
  const joinEpoch = useExtensionsStore(state => state.servedEpochs[workspaceId] ?? 0)
  // The content took over the wait (children's effects ran first); the next one starts anew.
  useEffect(() => { if (!waiting) waitingSince.current = null }, [waiting, joinEpoch])
  const servedBefore = useRef(servedNow)
  const { reread: readItemAgain } = itemState
  useEffect(() => {
    const was = servedBefore.current
    servedBefore.current = servedNow
    if (servedNow && !was) readItemAgain()
  }, [servedNow, readItemAgain])

  const extensionName = identity.name ?? extensionId ?? ''
  // A panel with no item keeps the label it always had; an item that is gone
  // keeps the name its panel last showed.
  const label = item?.name ?? (panelTitle?.trim() || extensionName)
  const kind = item ? view?.itemKinds.find(candidate => candidate.kind === item.kind) ?? null : null
  const kindLabel = kind?.label ?? item?.kind ?? ''

  // The tab reads the item's name, live after a rename by anyone.
  useEffect(() => {
    if (item?.name && item.name !== panelTitle) useAppStore.getState().updatePanelTitle(workspaceId, panelId, item.name)
  }, [item?.name, panelTitle, workspaceId, panelId])

  // Deleted while open: its panels close (REQ-017.5).
  const deleted = itemState.status === 'gone' && itemState.deleted
  useEffect(() => { if (deleted) useAppStore.getState().closePanel(workspaceId, panelId) }, [deleted, workspaceId, panelId])

  // The menu acts on the item id, whatever the item is called by the time an entry is picked.
  const target: ItemActionTarget | null = item ? { workspaceId, itemId: item.id, name: item.name, kindLabel } : null
  const latestTarget = useRef(target)
  latestTarget.current = target

  // With no content, what Reload does is look for the item again: one that couldn't be read, or whose folder may be back.
  const { reread } = itemState
  const looksAgain = (waiting && elapsed >= STATUS_AFTER_MS) || mode === 'unread' || (mode === 'not-found' && !!item?.missing)
  // The ⋯ menu sits on the panel's tab (panelMenu.ts), while there is something to act on.
  usePanelMenu(panelId, mode === 'content' || looksAgain ? {
    items: () => looksAgain ? extensionMenuItems({ item: null, kind: null }) : extensionMenuItems({ item: item ? { archived: item.archived, savedIn: item.savedIn } : null, kind, remote: !keepOffered(workspaceId) }),
    run: async id => {
      if ((EXTENSION_MENU_ACTIONS as readonly string[]).includes(id)) await runMenuAction(id as ExtensionMenuAction)
    },
  } : null)
  // Not decided yet is not a no: the record answers until it is.
  usePanelReload(mode === 'pending' && !looksAgain ? undefined : panelId, mode === 'content' || looksAgain ? () => runMenuAction('reload') : null)
  async function runMenuAction(action: ExtensionMenuAction) {
    const acting = latestTarget.current
    if (action === 'reload' && looksAgain) {
      if (waiting && identity.served) {
        setAsking(true)
        void useExtensionsStore.getState().refreshServed(workspaceId).finally(() => setAsking(false))
      }
      reread()
      return
    }
    if (action === 'reload') { setReloads(count => count + 1); return }
    if (!action || !acting) return
    if (action === 'data-sources') setShowSources(true)
    else if (action === 'rename') setRenaming(true)
    else if (action === 'relocate') await relocateItem(acting)
    else if (action === 'archive') await archiveItem(acting)
    else if (action === 'restore') await restoreItem(acting)
    else if (action === 'delete') {
      const info = await itemDeleteInfo(acting)
      if (info) setDeleting(info)
      else deleteUnavailableNotice(acting)
    }
  }

  // The pending strip (REQ-055): the frame's own, never the extension's content.
  const pending = mode === 'content' && item?.pending ? item.pending : null
  // The workspace's extensions: a joined one's are its server's (REQ-030).
  const installed = useWorkspaceExtensions(workspaceId).list
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<AppKey | null>(null)
  const [dismissError, setDismissError] = useState(false)
  // A strip that was sent starts over for the next changes: no note, Release again.
  const [sends, setSends] = useState(0)
  const pendingItem = item?.id
  const release = useCallback(async (note?: string) => {
    if (!pendingItem) return
    setSending(true); setSendError(null); setDismissError(false)
    let failure: AppKey | null = null
    try {
      const result = await window.electronAPI.extensionItemAction({ action: 'release', workspaceId, itemId: pendingItem, ...(note ? { note } : {}) }) as ItemReleaseResult | null
      if (result?.ok) setSends(count => count + 1)
      // Nothing left to send: the agent has looked meanwhile, and the strip goes with the next read.
      else if (result?.code !== 'no-changes') failure = (result && SEND_FAILURES[result.code]) ?? 'extensions:strip.failed.noChat'
    } catch { failure = 'extensions:strip.failed.noChat' }
    setSendError(failure); setSending(false)
  }, [workspaceId, pendingItem])
  useEffect(() => { if (!pending) { setSendError(null); setDismissError(false) } }, [pending])

  const records = joinWords(
    (view?.recordKinds ?? []).filter(record => !kind || kind.records.includes(record.kind)).map(record => record.plural),
    (list, last) => t('extensions:frame.and', { list, last }),
  )

  const files = (item?.sourceRows ?? []).filter(row => row.kind !== 'own')
  const needed = files.filter(row => row.state === 'unconnected')
  const missing = files.filter(row => row.state === 'missing')
  const soleMissing = item?.sourceRows?.length === 1 ? missing[0] : undefined
  const brokenServers = files.filter(row => row.serverProblem)
  const onlyServer = item?.sourceRows?.length === 1 ? brokenServers[0] : undefined
  const connectedServers = files.filter(row => row.server && row.state === 'connected').map(row => [row.id, row.server?.serverId, row.server?.dataset, row.access].join(' ')).join('\n')
  useEffect(() => {
    if (mode === 'content' && itemId && connectedServers) void window.electronAPI.extensionItemAction({ action: 'refreshSources', workspaceId, itemId, panelId })
  }, [workspaceId, panelId, itemId, mode, connectedServers])
  useEffect(() => window.electronAPI.onSourceFix?.(message => {
    if (message.workspaceId !== workspaceId || message.panelId !== panelId || message.itemId !== item?.id) return
    const row = item.sourceRows?.find(row => row.id === message.sourceId)
    if (row) void askAgentToFixSource({workspaceId, name: extensionName, buildChat: view?.buildChat ?? null, originPanelId:panelId},
      {...row,contract:message.contract},message.row)
  }), [workspaceId,panelId,item,extensionName,view?.buildChat])
  const sourceTarget = item && { workspaceId, itemId: item.id, panelId }
  // One notice at a time at the bottom of the panel: the change notice, then Undo, then a look-alike sheet.
  const outsideChange = !!item?.sourceRows?.some(row => row.outsideChange)
  const [undoShown, setUndoShown] = useState(false)

  return <section data-extension-frame={panelId} data-extension-id={extensionId} data-extension-item={itemId} data-extension-mode={mode} aria-label={label} className="flex h-full min-h-0 flex-col bg-surface-0">
    {mode === 'content' && item && <PanelToolApprovals workspaceId={workspaceId} panelId={panelId} />}
    {mode === 'content' && item && <ParticipationRequests workspaceId={workspaceId} itemId={item.id} />}
    {mode === 'content' && item && <ExtensionBand sources={item.sourceRows} missing={soleMissing ? [] : missing} sourceTarget={sourceTarget ?? undefined} reasons={[item.readOnly, item.archived ? 'archived' : null]} kindLabel={kindLabel} extensionName={extensionName}
      onFix={row => askAgentToFixSource({ workspaceId, name: extensionName, buildChat: view?.buildChat ?? null, originPanelId: panelId }, row)}
      onRestore={target ? () => { void restoreItem(target) } : undefined}
      unreachable={onlyServer ? [] : brokenServers} onChooseServer={() => setShowSources(true)}
      interrupted={item.interruptedChanges} onDismissInterrupted={async () => {
        const reply = await window.electronAPI.extensionItemAction({ action: 'dismissInterruptedChanges', workspaceId, itemId: item.id }) as { ok?: boolean } | null
        return reply?.ok === true
      }} />}
    <div data-extension-content className="relative min-h-0 flex-1 bg-surface-0">
      {mode === 'removed' ? <RemovedState records={records} name={identity.name} />
        : mode === 'local-only' ? <LocalOnlyState name={extensionName} />
        // Named as the panel last showed it: this computer's list says nothing for a joined workspace.
        : mode === 'not-on-server' ? <NotOnServerState name={panelTitle?.trim() || extensionId || ''} server={server} />
        : mode === 'not-installed' ? <NotInstalledState name={panelTitle?.trim() || extensionId || ''} />
          : mode === 'unread' && itemState.status === 'failed' ? <BrokenState error={itemState.error} reloading={false} onReload={reread} />
          : mode === 'not-found' ? <ItemNotFoundState missing={!!item?.missing} />
            : mode === 'content' && item && sourceTarget && needed.length ? <NeedsFilesState rows={needed} itemName={item.name} extensionName={extensionName} target={sourceTarget} />
              : mode === 'content' && onlyServer && sourceTarget ? <ServerUnavailable row={onlyServer} target={sourceTarget} choose={() => setShowSources(true)}/>
              : mode === 'content' && soleMissing && sourceTarget ? <MissingSourceState row={soleMissing} target={sourceTarget} onLookAgain={itemState.reread} />
              : mode === 'content' ? <Fragment key={joinEpoch}>{children({ reloads, name: extensionName, view, label, since: waitingSince.current, details, ...(identity.served ? { server } : {}) })}</Fragment>
              : waiting ? <LoadingState name={label} server={identity.served ? server : undefined} step="reach" elapsed={elapsed} details={details} reloading={asking} onReload={() => { void runMenuAction('reload') }} />
              : null}
      {mode === 'content' && item && <UndoNotice workspaceId={workspaceId} panelId={panelId} itemId={item.id} outsideChange={outsideChange} onShown={setUndoShown} />}
      {mode === 'content' && item && <ChangeNotice rows={item.sourceRows ?? []} workspaceId={workspaceId} itemId={item.id} />}
      {mode === 'content' && item && <LookAlikeNotice rows={item.sourceRows ?? []} workspaceId={workspaceId} item={item} hidden={outsideChange || undoShown}
        chat={{ workspaceId, name: extensionName, buildChat: view?.buildChat ?? null, originPanelId: panelId }} />}
    </div>
    <PanelUpdateNotice panelId={panelId} accent="var(--panel-extension)" />
    {pending && item && <PendingStrip key={sends} accent="var(--panel-extension)" sending={sending}
      summary={pendingSummary(pending, { view, itemKind: item.kind, extensionName: id => installed.find(extension => extension.id === id)?.name })}
      error={dismissError ? t('extensions:strip.dismissFailed') : sendError ? `${t('extensions:strip.failed.lead')}. ${t(sendError)}` : undefined}
      onDismiss={item.pendingCursor ? async () => {
        setSendError(null); setDismissError(false)
        try {
          const result = await window.electronAPI.extensionItemAction({
            action: 'dismissPendingChanges', workspaceId, itemId: item.id, cursor: item.pendingCursor!,
          }) as { ok?: boolean } | null
          if (result?.ok) { itemState.reread(); return true }
        } catch { /* Keep the reminder and let the user try again. */ }
        setDismissError(true)
        return false
      } : undefined}
      onRelease={note => { void release(note) }} />}
    {showSources && item && <DataSourcesDialog workspaceId={workspaceId} item={item} extensionName={extensionName} icon={view?.icon} onClose={() => setShowSources(false)} />}
    {renaming && target && <RenameItemDialog name={target.name} onCancel={() => setRenaming(false)}
      onRename={next => { setRenaming(false); void renameItem(target, next) }} />}
    {deleting && target && <DeleteItemDialog info={deleting} onCancel={() => setDeleting(null)}
      onConfirm={() => {
        setDeleting(null)
        void deleteItem(target).then(done => { if (done) useAppStore.getState().closePanel(workspaceId, panelId) })
      }} />}
  </section>
}
