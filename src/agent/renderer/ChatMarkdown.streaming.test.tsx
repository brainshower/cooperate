import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { ComponentProps } from 'react'
import { Markdown } from './ChatMarkdown'

const parses = vi.hoisted(() => [] as string[])
// Count calls at the parser boundary while exercising the real Markdown parser.
vi.mock(import('react-markdown'), async importOriginal => {
  const actual = await importOriginal<typeof import('react-markdown')>()
  return { ...actual, default: (props: ComponentProps<typeof actual.default>) => {
    parses.push(String(props.children ?? ''))
    return <actual.default {...props} />
  } }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
let unmounted: boolean
function render(element: ReactElement) {
  const rerender = (next: ReactElement) => act(() => root.render(next))
  rerender(element)
  return { rerender, unmount: () => { act(() => root.unmount()); unmounted = true } }
}
let frames: Map<number, FrameRequestCallback>
let nextFrame: number
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); unmounted = false
  parses.length = 0; frames = new Map(); nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
})
afterEach(() => { if (!unmounted) act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })
function frame() {
  act(() => { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(16) })
}

test('parses only the latest streaming text once per animation frame', () => {
  const { rerender } = render(<Markdown text="First" streaming />)
  rerender(<Markdown text="First second" streaming />)
  rerender(<Markdown text="First second **latest**" streaming />)
  expect(parses).toStrictEqual(['First'])
  frame()
  expect(parses).toStrictEqual(['First', 'First second **latest**'])
  expect(host.querySelector('strong')?.textContent).toBe('latest')
  rerender(<Markdown text="Next" streaming />)
  rerender(<Markdown text="Next **latest**" streaming />)
  expect(parses).toHaveLength(2)
  frame()
  expect(parses).toStrictEqual(['First', 'First second **latest**', 'Next **latest**'])
})

test('renders the exact final text immediately and cancels the pending streaming update', () => {
  const { rerender } = render(<Markdown text="Partial" streaming />)
  frame()
  rerender(<Markdown text="Pending fragment" streaming />)
  const final = 'Final **answer**\n\n- One\n- Two\n\n```ts\nconst value = 42\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |'
  rerender(<Markdown text={final} streaming={false} />)
  expect(parses).toStrictEqual(['Partial', final])
  expect(host.querySelector('strong')?.textContent).toBe('answer')
  expect(host.querySelectorAll('li')).toHaveLength(2)
  expect(host.querySelector('table')).not.toBeNull()
  expect(host.querySelector('pre code')?.textContent).toBe('const value = 42\n')
  expect(frames.size).toBe(0)
  frame()
  expect(parses).toStrictEqual(['Partial', final])
})

test('keeps non-streaming text updates synchronous without scheduling frames', () => {
  const { rerender } = render(<Markdown text="Original" />)
  rerender(<Markdown text="Edited **message**" />)
  expect(parses).toStrictEqual(['Original', 'Edited **message**'])
  expect(host.querySelector('strong')?.textContent).toBe('message')
  expect(frames.size).toBe(0)
})

test('cancels a pending parse when the message unmounts', () => {
  const { unmount, rerender } = render(<Markdown text="Initial" streaming />)
  rerender(<Markdown text="Pending" streaming />)
  expect(frames.size).toBe(1)
  unmount()
  expect(frames.size).toBe(0)
  frame()
  expect(parses).toStrictEqual(['Initial'])
})
