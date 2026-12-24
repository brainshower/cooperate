import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { PanelHeader, useNarrowHeader } from './PanelHeader'
import { HeaderIconButton } from './HeaderIconButton'
import { HeaderTextButton } from './HeaderTextButton'
import { NeedsYouPill } from '../panels/NeedsYouPill'
import { HeaderSegmented } from './HeaderSegmented'
import { PanelZoomContext } from './PanelZoomContext'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })
test('keeps the agent identity and actions in the remaining agent row', () => {
  act(() => root.render(<PanelHeader identity="Goal" settings={<HeaderIconButton label="Agent settings">S</HeaderIconButton>} />))
  expect([...host.querySelectorAll('[data-header-zone]')].map(el => el.getAttribute('data-header-zone'))).toStrictEqual(['identity', 'settings'])
})
test('T-U-002 ResizeObserver shortens View and drops pill label; real geometry is in description-inline.spec.ts', () => {
  let resized: ResizeObserverCallback
  vi.stubGlobal('ResizeObserver', class { constructor(cb: ResizeObserverCallback) { resized = cb } observe() {} disconnect() {} })
  const Attention = () => <NeedsYouPill header narrow={useNarrowHeader()} onClick={() => {}} />
  act(() => root.render(<PanelHeader identity="Long name" view={<HeaderSegmented label="Layout" value="columns" options={[{ value: 'columns', label: 'Columns', short: 'Cols' }]} onChange={() => {}} />} find={<HeaderIconButton label="Search">S</HeaderIconButton>} settings={<HeaderIconButton label="Settings">G</HeaderIconButton>} owner={<><Attention /><HeaderIconButton label="Owner">O</HeaderIconButton></>} />))
  act(() => resized!([{ contentRect: { width: 520 } } as ResizeObserverEntry], {} as ResizeObserver))
  expect(host.textContent).toContain('Cols')
  expect(host.querySelector('[aria-label="Needs You"]')?.textContent).toBe('')
  expect([...host.querySelectorAll('button')].map(el => el.getAttribute('aria-label'))).toStrictEqual(['Columns', 'Search', 'Settings', 'Needs You', 'Dismiss', 'Owner'])
  act(() => resized!([{ contentRect: { width: 800 } } as ResizeObserverEntry], {} as ResizeObserver))
  expect(host.querySelector('[aria-label="Columns"] [data-title-choice-full]')?.textContent).toBe('Columns')
  expect(host.querySelector('[aria-label="Needs You"]')?.textContent).toBe('Needs You')
  vi.unstubAllGlobals()
})
test('T-U-003 icon labels, tooltip, pressed segments and fixed sizes', async () => {
  vi.useFakeTimers()
  act(() => root.render(<HeaderIconButton label="Search" aria-pressed>icon</HeaderIconButton>))
  const button = host.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe('Search')
  expect(button.className).toContain('h-[22px]')
  expect(button.getAttribute('aria-pressed')).toBe('true')
  act(() => button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(document.querySelector('body > div.pointer-events-none')?.textContent).toBe('Search')
  act(() => root.render(<><HeaderTextButton>Archived</HeaderTextButton><HeaderSegmented label="Layout" value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={() => {}} /></>))
  expect(host.querySelector('button')!.className).toContain('h-[20px]')
  expect(host.querySelector('[aria-label="Layout"]')!.className).toContain('h-[22px]')
  expect(host.querySelector('[aria-label="A"]')!.getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelector('[aria-label="B"]')!.getAttribute('aria-pressed')).toBe('false')
  vi.useRealTimers()
})
test('T-U-004 shared header uses theme tokens and icon-only settings controls', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const folder = 'src/renderer/panelHeader/'
  const paths = [...readdirSync(folder).filter(name => name.endsWith('.tsx') && !name.includes('.test.')).map(file => folder + file), 'src/renderer/panels/KanbanPanel.tsx', 'src/renderer/map/MapView.tsx', 'src/renderer/shared/SearchField.tsx', 'src/renderer/panels/NeedsYouPill.tsx', 'src/renderer/map/LevelsControl.tsx']
  for (const file of paths) {
    const source = readFileSync(file, 'utf8')
    expect(source).not.toMatch(/#[\da-fA-F]{3,8}\b|(?:rgba?|hsla?)\(\s*[\d.]/)
    expect(source).not.toMatch(/>\s*(Preview|Outline|Reload from disk|Settings)\s*<\/button>/)
  }
})

function ZoomedHeader({ start }: { start: number }) {
  const [zoom, setZoom] = React.useState(start)
  return (
    <PanelZoomContext.Provider value={{ zoom, reset: () => setZoom(1) }}>
      <PanelHeader identity="Notes" />
    </PanelZoomContext.Provider>
  )
}
test('phase17 T-I-162 a zoomed panel shows only its percentage, explains the reset and resets on click', async () => {
  vi.useFakeTimers()
  act(() => root.render(<ZoomedHeader start={1.2} />))
  const header = host.querySelector('[data-panel-header]')!
  const indicator = [...header.querySelectorAll('button')].find(button => button.textContent === '120%')
  expect(indicator).toBeDefined()
  expect(indicator!.textContent).toBe('120%')
  expect(indicator!.getAttribute('aria-label')).toBe('Zoom 120%, click to reset to 100%')
  expect(indicator!.hasAttribute('title')).toBe(false)
  // The indicator is the header's last item, after the title.
  expect(header.lastElementChild!.contains(indicator!)).toBe(true)
  expect(header.textContent).toBe('Notes120%')
  act(() => indicator!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Click to reset to 100%')
  vi.useRealTimers()
  act(() => indicator!.click())
  expect(header.textContent).toBe('Notes')
  expect(header.querySelector('[data-panel-zoom]')).toBeNull()
})
test('phase17 T-I-162 a panel at 100% shows no zoom indicator', () => {
  act(() => root.render(<ZoomedHeader start={1} />))
  const header = host.querySelector('[data-panel-header]')!
  expect(header.textContent).toBe('Notes')
  expect(header.querySelector('button')).toBeNull()
  expect(header.textContent).not.toContain('%')
})
