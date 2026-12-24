// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { moveRowFocus } from './rowFocus'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const row = (name: string) => host.querySelector<HTMLElement>(`[data-name="${name}"]`)!
const key = (name: string, k: string) => act(() => { row(name).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })
function list(names: string[]) {
  act(() => root.render(
    <div data-nav-rows>
      {names.map(name => <div key={name} data-name={name} data-nav-row tabIndex={0} onKeyDown={moveRowFocus}>{name}</div>)}
    </div>,
  ))
}

test('moves between rows with the arrow keys, Home and End', () => {
  list(['a', 'b', 'c'])
  row('a').focus()
  key('a', 'ArrowDown')
  expect(document.activeElement).toBe(row('b'))
  key('b', 'End')
  expect(document.activeElement).toBe(row('c'))
  key('c', 'Home')
  expect(document.activeElement).toBe(row('a'))
})

test('stops at the first and last rows', () => {
  list(['a', 'b'])
  row('a').focus()
  key('a', 'ArrowUp')
  expect(document.activeElement).toBe(row('a'))
  row('b').focus()
  key('b', 'ArrowDown')
  expect(document.activeElement).toBe(row('b'))
})

test('ignores other keys, and rows outside a list', () => {
  const results: boolean[] = []
  act(() => root.render(<div data-name="x" data-nav-row tabIndex={0} onKeyDown={(e) => results.push(moveRowFocus(e))}>x</div>))
  key('x', 'ArrowDown')
  key('x', 'a')
  expect(results).toStrictEqual([false, false])
})

import { useRef } from 'react'
import { useRovingRows } from './useRovingRows'

function Roving({ names }: { names: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useRovingRows(ref)
  return (
    <div ref={ref} data-nav-rows>
      {names.map(name => <div key={name} data-name={name} data-nav-row role="button" onKeyDown={moveRowFocus}>{name}</div>)}
    </div>
  )
}
const stops = () => [...host.querySelectorAll<HTMLElement>('[data-nav-row]')].filter(row => row.tabIndex === 0).map(row => row.dataset.name)

test('one Tab stop per list: the first row, then the row you were last on', () => {
  act(() => root.render(<Roving names={['a', 'b', 'c']} />))
  expect(stops()).toStrictEqual(['a'])
  act(() => row('c').focus())
  expect(stops()).toStrictEqual(['c'])
  key('c', 'ArrowUp')
  expect(stops()).toStrictEqual(['b'])
  // A re-render keeps the remembered row; if it goes away, the first row is the stop.
  act(() => root.render(<Roving names={['a', 'b', 'c', 'd']} />))
  expect(stops()).toStrictEqual(['b'])
  act(() => root.render(<Roving names={['a', 'c']} />))
  expect(stops()).toStrictEqual(['a'])
})

test('a list nested inside another keeps its own rows', () => {
  function Outer() {
    const ref = useRef<HTMLDivElement>(null)
    useRovingRows(ref)
    return <div ref={ref} data-nav-rows><div data-name="o1" data-nav-row role="button" /><Roving names={['i1', 'i2']} /></div>
  }
  act(() => root.render(<Outer />))
  expect(stops()).toStrictEqual(['o1', 'i1'])
})
