// Narrow Panels REQ-006: a title-bar pop-up stays inside its panel.
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { TitleControlPopup } from './TitleControlPopup'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root, bar: DOMRect, anchorRight: number
const rect = (left: number, width: number) => new DOMRect(left, 10, width, 30)
const original = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  HTMLElement.prototype.getBoundingClientRect = function () { return this.classList.contains('dock-tab-bar') ? bar : this.matches('button') ? rect(anchorRight - 20, 20) : new DOMRect() }
})
afterEach(() => { act(() => root.unmount()); host.remove(); HTMLElement.prototype.getBoundingClientRect = original })

function Bar({ fitPanel }: { fitPanel: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className="dock-tab-bar"><button ref={trigger} /><Open trigger={trigger} fitPanel={fitPanel} /></div>
}
function Open({ trigger, fitPanel }: { trigger: React.RefObject<HTMLButtonElement>; fitPanel: boolean }) {
  const ready = useRef(false)
  if (!trigger.current && !ready.current) { ready.current = true; return null }
  return <TitleControlPopup trigger={trigger} width={280} fitPanel={fitPanel}><p /></TitleControlPopup>
}
function place(left: number, width: number, right: number, fitPanel = true) {
  act(() => root.unmount()); root = createRoot(host)
  bar = rect(left, width); anchorRight = right
  act(() => root.render(<Bar fitPanel={fitPanel} />)); act(() => root.render(<Bar fitPanel={fitPanel} />))
  const popup = document.querySelector<HTMLElement>('[data-browser-occluder]')!
  const fitted = popup.style.getPropertyValue('--title-popup-width')
  const size = fitted ? parseFloat(fitted) : 280
  const end = window.innerWidth - parseFloat(popup.style.right)
  return { fitted, left: end - size, right: end }
}

test('T-U-110 at 360 it starts 12 inside the panel and ends 12 inside it', () => {
  expect(place(301, 358, 543)).toStrictEqual({ fitted: '334px', left: 313, right: 647 })
})
test('T-U-110 where 280 fits, its place and width are unchanged', () => {
  expect(place(301, 518, 655)).toStrictEqual({ fitted: '', left: 375, right: 655 })
})
test('T-U-110 on a zoomed-out canvas it is 220 wide and stays inside the window', () => {
  const atLeft = place(-30, 179, 100)
  expect(atLeft.fitted).toBe('220px'); expect(atLeft.left).toBeGreaterThanOrEqual(8)
  const atRight = place(window.innerWidth - 181, 179, window.innerWidth - 60)
  expect(atRight.fitted).toBe('220px'); expect(atRight.right).toBe(window.innerWidth - 8)
})
test('T-U-110 a pop-up that does not ask for it is unchanged at 360', () => {
  expect(place(301, 358, 543, false)).toStrictEqual({ fitted: '', left: 263, right: 543 })
})
