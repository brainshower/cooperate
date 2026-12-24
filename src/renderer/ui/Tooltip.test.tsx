// @vitest-environment jsdom
// Tooltip — key labels and hover and focus timing
// Test Plan: hotkey-review §4.2.4
// NO-TRACE: Existing detached sidebar tooltip behaviour.
import { screen, within, fireEvent } from "@testing-library/react"
import { useSettingsStore } from "../stores/settingsStore"
import { storedShortcut } from "../../shared/types"
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createPortal } from 'react-dom'
import { HostWindowContext } from '../lib/hostWindow'
import { SidebarHeaderButton } from '../sidebar/SidebarSectionHeader'
import { Tooltip } from './Tooltip'

let root: Root
let container: HTMLDivElement
let frame: HTMLIFrameElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  frame = document.createElement('iframe')
  document.body.appendChild(frame)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  frame.remove()
  vi.useRealTimers()
})

for (const detached of [false, true]) {
  test(`shows header action tooltips in the ${detached ? 'Navigator' : 'main'} window`, () => {
    const doc = detached ? frame.contentDocument! : document
    const actions = ['New File', 'New Folder', 'Filter Files', 'Show dot files and folders', 'Hide dot files and folders', 'Reload']
    const buttons = actions.map(label => <SidebarHeaderButton key={label} title={label}>icon</SidebarHeaderButton>)
    act(() => root.render(detached
      ? createPortal(<HostWindowContext.Provider value={{ doc, win: frame.contentWindow! }}>{buttons}</HostWindowContext.Provider>, doc.body)
      : <>{buttons}</>))
    for (const label of actions) {
      const button = doc.querySelector(`button[aria-label="${label}"]`)!
      act(() => {
        button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        vi.advanceTimersByTime(250)
      })
      expect(doc.querySelector('[data-tooltip]')?.textContent).toBe(label)
      if (detached) expect(document.querySelector('[data-tooltip]')).toBeNull()
      act(() => { button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
      expect(doc.querySelector('[data-tooltip]')).toBeNull()
    }
  })
}

test('a bottom tooltip aligned to the end ends at its trigger\'s right edge, so one at the window edge stays inside (Toolbar and Sidebar DGAP-008)', () => {
  act(() => root.render(<Tooltip label="Show sidebar" placement="bottom" align="end"><button type="button">x</button></Tooltip>))
  const button = container.querySelector('button')!
  button.getBoundingClientRect = () => ({ left: 1166, right: 1194, top: 4, bottom: 32, width: 28, height: 28, x: 1166, y: 4 }) as DOMRect
  act(() => {
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    vi.advanceTimersByTime(250)
  })
  const tip = document.querySelector<HTMLElement>('[data-tooltip]')!
  expect(tip.style.left).toBe('1194px')
  expect(tip.style.transform).toBe('translateX(-100%)')
})

test('marks visible rail tooltips as browser occluders', () => {
  act(() => root.render(<>
    <div data-toolbar-layout="rail"><Tooltip label="Show Agent Activity" placement="left"><button type="button">Activity</button></Tooltip></div>
    <Tooltip label="Other tooltip" placement="left"><button type="button">Other</button></Tooltip>
  </>))

  const [railButton, otherButton] = container.querySelectorAll('button')
  for (const button of [railButton, otherButton]) {
    act(() => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(document.querySelector('[data-tooltip]')).toBeNull()
    act(() => vi.advanceTimersByTime(250))
    expect(document.querySelector('[data-tooltip]')?.hasAttribute('data-browser-occluder')).toBe(button === railButton)
    act(() => button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
    expect(document.querySelector('[data-tooltip]')).toBeNull()
  }
})

function tip() {
  return <Tooltip label="New Terminal" action="newTerminal"><button>Start</button></Tooltip>
}

function showTip() {
  act(() => root.render(tip()))
  fireEvent.mouseOver(screen.getByRole('button'))
  act(() => vi.advanceTimersByTime(250))
  return screen.getByRole('tooltip')
}

// Requirement: REQ-014 AC1. The tooltip shall render the current shortcut separately in secondary text.
test.each([['darwin', '⌘T'], ['linux', 'Ctrl+T']])('T-U-27B.4.01 displays the %s name and shortcut', (platform, key) => {
  const url = location.href
  try {
    history.replaceState(null, '', '?platform=' + platform)
    const chip = showTip()
    expect(chip).toHaveTextContent('New Terminal' + key)
    expect(within(chip).getByText(key)).toHaveClass('ml-[10px]', 'text-secondary')
  } finally { history.replaceState(null, '', url) }
})

// Requirement: REQ-014 AC5. The tooltip shall update and then omit the cleared shortcut.
test('T-U-27B.4.02 reflects rebinding and clearing', () => {
  const previous = useSettingsStore.getState().customShortcuts
  try {
    const chip = showTip()
    act(() => useSettingsStore.setState({ customShortcuts: { newTerminal: storedShortcut('j', { control: true }) } }))
    expect(chip).toHaveTextContent(/New Terminal(⌃|Ctrl\+)J/)
    act(() => useSettingsStore.setState({ customShortcuts: { newTerminal: storedShortcut('') } }))
    expect(chip).toHaveTextContent(/^New Terminal$/)
  } finally { act(() => useSettingsStore.setState({ customShortcuts: previous })) }
})

// Requirement: REQ-014 AC6. Only hover and keyboard focus shall reveal a tooltip.
test('T-U-27B.4.03 waits for hover or keyboard focus', () => {
  act(() => root.render(tip()))
  act(() => vi.advanceTimersByTime(300))
  expect(screen.queryByRole('tooltip')).toBeNull()
  const control = screen.getByRole('button')
  fireEvent.mouseOver(control)
  act(() => vi.advanceTimersByTime(249))
  expect(screen.queryByRole('tooltip')).toBeNull()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByRole('tooltip')).toBeVisible()
  fireEvent.mouseOut(control)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(control)
  act(() => vi.advanceTimersByTime(250))
  expect(screen.getByRole('tooltip')).toBeVisible()
  fireEvent.blur(control)
  expect(screen.queryByRole('tooltip')).toBeNull()
})
