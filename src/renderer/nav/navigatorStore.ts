// This main window's view of the Navigator: whether the sidebar is popped out
// (main decides, for every main window), and whether this window draws it.
import { create } from 'zustand'
import type { NavigatorHostMessage, NavigatorStatus } from '../../shared/navigator'
import { sidebarFocusSelector } from './navigatorFocus'

interface NavigatorStore {
  status: NavigatorStatus
  /** Non-null while this window draws the Navigator. */
  host: NavigatorHostMessage
  /** Load and follow main's state. Returns the unsubscribe. */
  /** The sidebar item to focus once the sidebar shows in its new place, and
   *  which copy that is (the Navigator after pop-out, docked after dock-back). */
  focusAfterMove: { selector: string; in: 'docked' | 'navigator' } | null
  init: () => () => void
  /** `focused`: the element that had focus, to focus again in the Navigator. */
  popOut: (focused?: Element | null) => void
  /** `focused`: the element that had focus, to focus again once docked. */
  dockBack: (focused?: Element | null) => void
  clearFocusAfterMove: () => void
  setFollow: (follow: boolean) => void
}

function focusRequest(focused: Element | null | undefined, into: 'docked' | 'navigator') {
  const selector = sidebarFocusSelector(focused)
  return selector ? { selector, in: into } : null
}

export const useNavigatorStore = create<NavigatorStore>((set) => ({
  status: { poppedOut: false, follow: true, mainWindows: 1 },
  host: null,
  focusAfterMove: null,
  init: () => {
    const api = window.electronAPI
    if (!api?.navigatorStatusGet) return () => {}
    let live = true
    let receivedStatus = false
    let receivedHost = false
    const offStatus = api.onNavigatorStatus(status => { receivedStatus = true; set({ status }) })
    const offHost = api.onNavigatorHost(host => { receivedHost = true; set({ host }) })
    void api.navigatorStatusGet().then(status => { if (live && !receivedStatus) set({ status }) }).catch(() => {})
    void api.navigatorHostGet().then(host => { if (live && !receivedHost) set({ host }) }).catch(() => {})
    return () => { live = false; offStatus(); offHost() }
  },
  popOut: (focused) => {
    set(state => ({ status: { ...state.status, poppedOut: true }, focusAfterMove: focusRequest(focused, 'navigator') }))
    void window.electronAPI.navigatorSetPoppedOut(true)
  },
  dockBack: (focused) => {
    set(state => ({ status: { ...state.status, poppedOut: false }, focusAfterMove: focusRequest(focused, 'docked') }))
    void window.electronAPI.navigatorSetPoppedOut(false)
  },
  clearFocusAfterMove: () => set({ focusAfterMove: null }),
  setFollow: (follow) => {
    set(state => ({ status: { ...state.status, follow } }))
    void window.electronAPI.navigatorSetFollow(follow)
  },
}))
