// @vitest-environment jsdom
// ⌘B (toggleSidebar): docked, it shows the sidebar with Search focused or hides
// it; with the sidebar popped out it focuses the Navigator's Search instead and
// never hides the docked sidebar that isn't on screen.
import { beforeEach, describe, expect, it } from 'vitest'
import { useUIStore } from './uiStore'
import { useNavStore } from '../nav/navStore'
import { useNavigatorStore } from '../nav/navigatorStore'

beforeEach(() => {
  useUIStore.setState({ leftSidebarHidden: false })
  useNavStore.setState({ searchFocusRequest: 0 })
  useNavigatorStore.setState({ status: { poppedOut: false, follow: true, mainWindows: 1 } })
})

describe('toggleSidebar (⌘B)', () => {
  it('docked: hides a shown sidebar, and shows a hidden one with Search focused', () => {
    useUIStore.getState().toggleSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(true)
    useUIStore.getState().toggleSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
    expect(useNavStore.getState().searchFocusRequest).toBe(1)
  })

  it('popped out: asks the Navigator to focus Search and leaves the docked state alone', () => {
    useNavigatorStore.setState({ status: { poppedOut: true, follow: true, mainWindows: 1 } })
    useUIStore.getState().toggleSidebar()
    useUIStore.getState().toggleSidebar()
    expect(useUIStore.getState().leftSidebarHidden).toBe(false)
    expect(useNavStore.getState().searchFocusRequest).toBe(2)
  })
})
