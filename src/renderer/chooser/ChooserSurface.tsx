// =============================================================================
// The Workspace Chooser's surface (Build Spec C-30; REQ-021 to REQ-026): at
// launch the window's only content, the card centred on the canvas background
// (or first launch with no history); mid-session a card over the window, its
// top 40 px below the title strip. It reads what to list once, refreshes each
// server's list quietly, and opens the choice through one request to main.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import log from '../lib/logger'
import { useAppStore } from '../stores/appStore'
import { BACKDROP, CARD_SURFACE } from '../ui/Modal'
import TitlebarStrip from '../shells/TitlebarStrip'
import type { SignInNeeded } from '../../shared/serverSignIn'
import type { ChooserData, OpenEntry, OpenFailure } from '../../shared/workspaceChooser'
import { openPlan } from '../lib/workspace/openWorkspaces'
import { ChooserList, type ChooserOpenRequest } from './ChooserList'
import { ChooserFirstLaunch } from './ChooserFirstLaunch'
import { chooserGroups, type ChooserMode, type ChooserRowModel } from './chooserModel'
import { useChooserStore } from './chooserStore'
import { ownsMainWorkspace } from '../lib/workspace/mainWorkspaceOwnership'
import { ServerSignInFlow } from './ServerSignInFlow'
import { NewWorkspaceStep } from './NewWorkspaceStep'
import { CantOpenDialog, useCantOpenStore } from './CantOpenDialog'

/** A workspace that couldn't open because its server refused this computer's key or its
 *  identity changed: the chooser asks to sign in again (S2) or shows A3 (REQ-030). */
function needsSignIn(failure: OpenFailure): boolean {
  return (failure.reason === 'sign-in-refused' || failure.reason === 'identity-changed') && !!failure.recordId
}

function failedEntry(entry: OpenEntry, failure: OpenFailure): boolean {
  return entry.kind === 'history' ? entry.rootPath === failure.rootPath : entry.serverId === failure.recordId && entry.folder === failure.rootPath
}

/** Open what was chosen: main places it, this window opens its part, and what
 *  couldn't be opened is said, once each (REQ-032). A server that wants its sign-in
 *  again gets it, as a step of the chooser, and then those workspaces open (REQ-030 AC1). */
export async function openChosen(request: ChooserOpenRequest, mode: ChooserMode = 'mid-session'): Promise<void> {
  const result = await window.electronAPI.workspacesOpen(request)
  const signIn = result.failures.filter(needsSignIn)
  const others = result.failures.filter(failure => !needsSignIn(failure))
  if (others.length) useCantOpenStore.getState().add(others)
  if (result.plan) await openPlan(result.plan)
  const first = signIn[0]
  if (!first?.recordId) return
  // Each server's sign-in in turn: opening them again asks the next one.
  const entries = request.entries.filter(entry => signIn.some(failure => failedEntry(entry, failure)))
  const atLaunch = mode === 'launch' && !useAppStore.getState().selectedWorkspaceId
  useChooserStore.getState().requestSignIn({
    start: { recordId: first.recordId },
    server: first.server ?? first.name,
    need: first.reason === 'sign-in-refused' ? 'refused' : 'identity-changed',
    then: () => openFromChooser({ entries, target: atLaunch ? 'launch' : request.target }, atLaunch ? 'launch' : 'mid-session'),
    cancelled: () => { if (atLaunch) useChooserStore.getState().show('launch'); else useChooserStore.getState().hide() },
  }, atLaunch ? 'launch' : 'mid-session')
}

/** The chooser goes and the choice opens; at launch, with nothing opened (all declined
 *  or failed), the chooser shows again, unless a sign-in it asks for shows already. */
export function openFromChooser(request: ChooserOpenRequest, mode: ChooserMode): Promise<void> {
  useChooserStore.getState().hide()
  return openChosen(request, mode).catch(error => log.warn('[chooser] could not open: %O', error)).finally(() => {
    if (mode !== 'launch') return
    if (useAppStore.getState().selectedWorkspaceId) window.electronAPI.chooserLaunchShowing?.(false)
    else if (!useChooserStore.getState().mode) useChooserStore.getState().show('launch')
  })
}

/** An open row chosen (REQ-026 AC5): the chooser goes and nothing ticked opens. Open in
 *  this window, it shows here. Open in another, the open request names it alone and main
 *  has that window show it and brings it forward (a workspace belongs to one window). At
 *  launch this window still has nothing then, so its chooser shows again behind. */
export async function goToOpen(row: ChooserRowModel, mode: ChooserMode): Promise<void> {
  useChooserStore.getState().hide()
  const app = useAppStore.getState()
  const here = row.openHere ? app.workspaces.find(ws => ws.rootPath === row.rootPath) : undefined
  if (here) {
    await app.selectWorkspace(here.id).catch(error => log.warn('[chooser] could not show an open workspace: %O', error))
    return
  }
  await openChosen({ entries: [row.entry], target: mode === 'launch' ? 'launch' : 'new-window' }, mode)
    .catch(error => log.warn('[chooser] could not go to an open workspace: %O', error))
  if (mode !== 'launch') return
  if (useAppStore.getState().workspaces.some(ws => ownsMainWorkspace(ws.id))) window.electronAPI.chooserLaunchShowing?.(false)
  else if (!useChooserStore.getState().mode) useChooserStore.getState().show('launch')
}

/** Remove from list (the list's own, and the can't-open message's). */
function removeEntry(remove: ChooserRowModel['remove']): Promise<boolean> {
  return window.electronAPI.chooserRemoveEntry(remove).then(result => result.ok, () => false)
}

export function ChooserSurface({ mode }: { mode: ChooserMode }) {
  const [data, setData] = useState<ChooserData | null>(null)
  const hide = useChooserStore(state => state.hide)
  const step = useChooserStore(state => state.step)
  const setStep = useChooserStore(state => state.setStep)

  const signIn = useChooserStore(state => state.signIn)
  const addFrom = useChooserStore(state => state.addFrom)
  const openingExisting = useChooserStore(state => state.openingExisting)
  const newServer = useChooserStore(state => state.newServer)
  const live = useRef(true)
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** Each server's list refreshed (or only those that didn't load); while the chooser is open, a
   *  server whose list didn't load is asked again after a while, so one that starts later shows. */
  const refreshServers = useCallback(async (onlyUnloaded: boolean) => {
    if (!onlyUnloaded && retry.current) { clearTimeout(retry.current); retry.current = null }
    const result = await window.electronAPI.chooserRefreshServers?.(onlyUnloaded ? { onlyUnloaded } : undefined).catch(() => null)
    if (!live.current || !result || result.unloaded === 0 || retry.current) return
    retry.current = setTimeout(() => { retry.current = null; void refreshServers(true) }, result.retryMs)
  }, [])

  /** What to list, read again (a server added or forgotten), and each server's list refreshed. */
  const reload = useCallback(async () => {
    const next = await window.electronAPI.chooserData().catch(() => null)
    if (next && live.current) setData(next)
    void refreshServers(false)
  }, [refreshServers])

  useEffect(() => {
    live.current = true
    void window.electronAPI.chooserData().then(next => { if (live.current) setData(next) }).catch(error => {
      log.warn('[chooser] nothing to list: %O', error)
      if (live.current) setData({ history: [], sessions: [], servers: [], open: [] })
    })
    // Each server's list, refreshed quietly: its rows are replaced in place (REQ-024 AC6).
    const off = window.electronAPI.onChooserServerList?.(update => {
      // A server record that became another (it learned the server's identity, and may now be
      // one with a record that knew it): what to list is read again, so the server shows once.
      if (update.replaces) {
        void window.electronAPI.chooserData().then(next => { if (live.current) setData(next) }).catch(() => {})
        return
      }
      setData(current => current && {
        ...current,
        servers: current.servers.map(server => server.id === update.serverId ? { ...server, workspaces: update.workspaces.map(item => ({ ...item, known: server.workspaces.find(old => old.folder === item.folder)?.known })) } : server),
      })
    })
    void refreshServers(false)
    return () => {
      live.current = false
      off?.()
      if (retry.current) { clearTimeout(retry.current); retry.current = null }
    }
  }, [refreshServers])

  const close = useCallback(() => hide(), [hide])

  // Mid-session, Esc closes it wherever focus is (a dialog over it answers its own Esc first).
  useEffect(() => {
    if (mode !== 'mid-session') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[data-chooser-menu]')) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, close])

  const onOpen = useCallback((request: ChooserOpenRequest) => {
    void openFromChooser(request, mode)
  }, [mode])
  const onGoTo = useCallback((row: ChooserRowModel) => {
    void goToOpen(row, mode)
  }, [mode])

  const onRemoveEntry = useCallback(async (remove: ChooserRowModel['remove']) => {
    const result = { ok: await removeEntry(remove) }
    if (result.ok) {
      setData(current => current && (remove.kind === 'history'
        ? { ...current, history: current.history.filter(entry => entry.rootPath !== remove.rootPath) }
        : { ...current, servers: current.servers.map(server => server.id === remove.serverId ? { ...server, workspaces: server.workspaces.filter(item => item.folder !== remove.folder) } : server) }))
    }
    return result.ok
  }, [])

  const onNewWorkspace = useCallback(() => setStep('new-workspace'), [setStep])
  const addServer = useChooserStore(state => state.addServer)
  const backToNewWorkspace = useChooserStore(state => state.backToNewWorkspace)
  const requestSignIn = useChooserStore(state => state.requestSignIn)
  const onAddServer = useCallback(() => addServer('list'), [addServer])
  const onAddServerFromWhere = useCallback(() => addServer('where'), [addServer])
  // Added: from the list, its workspaces under its name (A9); from Where, the step with it chosen (A10).
  const onAdded = useCallback((recordId: string) => {
    void reload().finally(() => {
      if (useChooserStore.getState().addFrom === 'where') backToNewWorkspace(recordId)
      else setStep('list')
    })
  }, [reload, backToNewWorkspace, setStep])
  const onAddCancelled = useCallback(() => {
    if (useChooserStore.getState().addFrom === 'where') backToNewWorkspace()
    else setStep('list')
  }, [backToNewWorkspace, setStep])
  // A server chosen in Where wants its sign-in again: then the step, with it chosen (REQ-028 AC2).
  const onWhereSignIn = useCallback((server: { id: string; label: string }, need: SignInNeeded) => {
    requestSignIn({ start: { recordId: server.id }, server: server.label, need, then: () => backToNewWorkspace(server.id), cancelled: () => backToNewWorkspace(server.id) })
  }, [requestSignIn, backToNewWorkspace])
  const onSignedIn = useCallback((recordId: string) => {
    const request = useChooserStore.getState().signIn
    void reload()
    void request?.then(recordId)
  }, [reload])
  const onSignInCancelled = useCallback(() => {
    const request = useChooserStore.getState().signIn
    if (request?.cancelled) request.cancelled()
    else if (mode === 'launch') setStep('list')
    else hide()
  }, [mode, setStep, hide])
  // The step's workspace opens where the list's would: at launch into this window, otherwise in a new window.
  const onOpenNew = useCallback((entry: OpenEntry) => {
    onOpen({ entries: [entry], target: mode === 'launch' ? 'launch' : 'new-window' })
  }, [mode, onOpen])
  // Back from the step: to the list, or mid-session, opened straight at the step (⌘N), the chooser closes.
  const [openedAtStep] = useState(() => useChooserStore.getState().step === 'new-workspace')
  const onStepBack = useCallback(() => {
    if (mode === 'mid-session' && openedAtStep && !openingExisting) hide()
    else setStep('list')
  }, [mode, openedAtStep, openingExisting, hide, setStep])
  const colorOf = useCallback((rootPath: string) => useAppStore.getState().workspaces.find(ws => ws.rootPath === rootPath)?.color, [])

  if (!data) return mode === 'launch' ? <div className="fixed inset-0 z-[100000] bg-canvas-bg" /> : null

  const firstLaunch = mode === 'launch' && step === 'list' && chooserGroups(data, mode).length === 0
  const panel = step === 'new-workspace' ? (
    <NewWorkspaceStep
      key={String(openingExisting) + (newServer ?? '')}
      existing={openingExisting}
      mode={mode}
      servers={data.servers}
      initialServer={newServer}
      onOpen={onOpenNew}
      onBack={onStepBack}
      onAddServer={onAddServerFromWhere}
      onSignInNeeded={onWhereSignIn}
    />
  ) : step === 'add-server' ? (
    <ServerSignInFlow key={`add-${addFrom}`} purpose="add" onConnected={onAdded} onCancel={onAddCancelled} />
  ) : step === 'sign-in' && signIn ? (
    <ServerSignInFlow
      key={`again-${signIn.server}-${signIn.need}`}
      purpose="sign-in-again"
      again={{ start: signIn.start, server: signIn.server, asked: signIn.asked }}
      onConnected={onSignedIn}
      onCancel={onSignInCancelled}
    />
  ) : null
  const list = <>
    {panel}
    <ChooserList
      suspended={step !== 'list'}
      data={data}
      mode={mode}
      colorOf={colorOf}
      onOpen={onOpen}
      onGoTo={onGoTo}
      onRemoveEntry={onRemoveEntry}
      onNewWorkspace={onNewWorkspace}
      onAddServer={onAddServer}
      onClose={close}
      onForgotten={() => { void reload() }}
    />
  </>

  if (mode === 'launch') {
    return (
      <div className="fixed inset-0 z-[100000] flex flex-col bg-canvas-bg">
        <TitlebarStrip />
        <div className="flex min-h-0 flex-1 overflow-auto">
          {firstLaunch ? (
            <ChooserFirstLaunch onNewWorkspace={onNewWorkspace} onAddServer={onAddServer} />
          ) : (
            <div data-chooser-frame className="m-auto py-5">
              <div data-chooser data-chooser-mode="launch" className={`chooser-card flex max-h-[calc(100vh-40px)] w-[562px] max-w-[calc(100vw-16px)] flex-col overflow-y-auto overflow-x-hidden ${CARD_SURFACE}`}>
                {list}
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const top = (document.querySelector('.titlebar-drag')?.getBoundingClientRect().bottom ?? 0) + 40
  return createPortal(
    <div data-browser-occluder className={`fixed inset-0 z-[100000] flex justify-center ${BACKDROP}`} onClick={close}>
      <div
        data-chooser
        data-testid="workspace-chooser"
        data-chooser-mode="mid-session"
        className={`chooser-card absolute flex max-h-[calc(100vh-80px)] w-[562px] max-w-[calc(100vw-16px)] flex-col overflow-y-auto overflow-x-hidden ${CARD_SURFACE}`}
        style={{ top }}
        onClick={event => event.stopPropagation()}
      >
        {list}
      </div>
    </div>,
    document.body,
  )
}

/** Shown when this window's chooser is up. */
export function ChooserHost() {
  const mode = useChooserStore(state => state.mode)
  return (
    <>
      {mode && <ChooserSurface key={mode} mode={mode} />}
      <CantOpenDialog onRemove={removeEntry} />
    </>
  )
}
