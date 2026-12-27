// =============================================================================
// Whether this window shows the Workspace Chooser, and how (Build Spec C-30):
// at launch, the window's only content; mid-session, a card over the window.
// One chooser at a time per window: ⌘O or ⌘N with it up moves it to the asked
// step.
// =============================================================================

import { create } from 'zustand'
import type { SignInNeeded, SignInStart } from '../../shared/serverSignIn'
import type { ChooserMode } from './chooserModel'

/** The list; the New workspace step (which holds its own folder browser); Add a
 *  server (A1 to A10); signing in again to a saved server (S2, A3, then A5 to A8). */
export type ChooserStep = 'list' | 'new-workspace' | 'add-server' | 'sign-in'


/** Where Add a server… was chosen: Back on its first step returns there, and connected
 *  goes on there (REQ-029 AC4 to AC6). */
export type AddServerFrom = 'list' | 'where'

/** Signing in again to a saved server, wherever it was found (REQ-030): its key refused
 *  (S2) or its identity changed (A3). `then` runs once it is signed in; `cancelled`
 *  when the person goes back (default: the list). */
export interface SignInRequest {
  start: SignInStart
  /** The server, named as typed (B.4 rule 2). */
  server: string
  need: SignInNeeded
  /** Already chosen where the failure was shown (the runtime card's Clear the saved
   *  identity): the attempt's own A3 isn't shown again. */
  asked?: boolean
  then: (recordId: string) => void | Promise<void>
  cancelled?: () => void
}

interface ChooserStore {
  afterClose: boolean
  mode: ChooserMode | null
  step: ChooserStep
  openingExisting: boolean
  openExisting: () => void
  addFrom: AddServerFrom
  /** A server just added from the Where menu: the New workspace step starts with it (A10). */
  newServer?: string
  signIn?: SignInRequest
  show: (mode: ChooserMode, step?: ChooserStep) => void
  setStep: (step: ChooserStep) => void
  /** Add a server…, from the list or the Where menu. */
  addServer: (from: AddServerFrom) => void
  /** The New workspace step again, with this server chosen (A10, S2's return). */
  backToNewWorkspace: (serverId?: string) => void
  /** Sign in again, as a step of the chooser; when it is closed, shown over this window
   *  (or, at launch with nothing open yet, as the launch window's content). */
  requestSignIn: (request: SignInRequest, whenClosed?: ChooserMode) => void
  hide: () => void
}

export const useChooserStore = create<ChooserStore>((set, get) => ({
  afterClose: false,
  mode: null,
  step: 'list',
  openingExisting: false,
  openExisting: () => set({ step: 'new-workspace', openingExisting: true, newServer: undefined }),
  addFrom: 'list',
  show: (mode, step = 'list') => {
    set({ mode, step, afterClose: false, openingExisting: false, newServer: undefined, signIn: undefined })
    if (mode === 'launch') window.electronAPI.chooserLaunchShowing?.(true)
  },
  setStep: step => set({ step, openingExisting: false, newServer: undefined }),
  addServer: from => set({ step: 'add-server', addFrom: from }),
  backToNewWorkspace: serverId => set({ step: 'new-workspace', newServer: serverId }),
  requestSignIn: (request, whenClosed = 'mid-session') => {
    if (get().mode) set({ step: 'sign-in', signIn: request })
    else {
      set({ mode: whenClosed, step: 'sign-in', openingExisting: false, newServer: undefined, signIn: request })
      if (whenClosed === 'launch') window.electronAPI.chooserLaunchShowing?.(true)
    }
  },
  hide: () => set({ mode: null, step: 'list', newServer: undefined, signIn: undefined }),
}))

function showStep(step: ChooserStep): void {
  const { mode, show, setStep } = useChooserStore.getState()
  if (mode) setStep(step)
  else show('mid-session', step)
}

/** The chooser's list over this window (File › Open Workspace…, ⌘O, the sidebar plus button;
 *  REQ-033). */
export function openWorkspaceChooser(): void {
  showStep('list')
}

/** The New workspace step over this window (File › New Workspace…, ⌘N, the chooser's
 *  "New workspace…"; REQ-027, REQ-033). */
export function openNewWorkspaceStep(): void {
  showStep('new-workspace')
}

/** The chooser as the window's only content (REQ-021). */
export function showLaunchChooser(afterClose = false): void {
  useChooserStore.getState().show('launch')
  if (afterClose) useChooserStore.setState({ afterClose })
}

/** From any window: a detached window hands it to its main window, which holds the chooser. */
export function openChooserStep(step: ChooserStep): void {
  const windowType = new URLSearchParams(window.location.search).get('type')
  if (windowType && windowType !== 'main') {
    void window.electronAPI.runActionInMain(step === 'list' ? 'openWorkspace' : 'newWorkspace')
    return
  }
  showStep(step)
}
