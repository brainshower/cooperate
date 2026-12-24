import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import ContextMenu from './ContextMenu'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const mounted: Array<() => void> = []
afterEach(() => { mounted.splice(0).forEach(cleanup => cleanup()) })
function fixture() {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  function Panel() {
    const [menu, setMenu] = useState(true)
    const [pane, setPane] = useState(true)
    return <section onMouseDown={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setPane(false) } }}>
      <button data-outside>Panel control</button>{pane && <aside>Details</aside>}
      {menu && <ContextMenu x={10} y={10} label="Actions" onClose={() => setMenu(false)}><button role="menuitem">Open</button></ContextMenu>}
    </section>
  }
  act(() => root.render(<Panel />))
  mounted.push(() => { act(() => root.unmount()); host.remove() })
  return host
}
test('outside pointer within a propagation-stopping panel dismisses the menu', () => {
  const host = fixture()
  act(() => host.querySelector('[data-outside]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(host.querySelector('aside')).not.toBeNull()
})
test('Escape dismisses the menu before the containing panel can close its pane', () => {
  const host = fixture()
  act(() => host.querySelector('[data-outside]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(host.querySelector('aside')).not.toBeNull()
  act(() => host.querySelector('[data-outside]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(host.querySelector('aside')).toBeNull()
})
