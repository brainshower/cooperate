// @vitest-environment jsdom
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { MarkdownPreview, type PreviewFill } from './MarkdownPreview'
import { PLAIN_MIN } from '../lib/editor/markdownPieces'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
const fill = createRef<PreviewFill>()
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
const render = (content: string) => act(() => root.render(<MarkdownPreview content={content} fillRef={fill} />))
const steps = (count: number) => { for (let i = 0; i < count; i++) act(() => { vi.advanceTimersToNextTimer() }) }
const all = () => { for (let i = 0; i < 500 && fill.current!.filling(); i++) steps(1) }
const headings = () => [...host.querySelectorAll('h2')].map(heading => heading.textContent)
const section = (i: number, word = 'words') => `## Section ${i}\n\n${`${word} of section ${i}, made up\n`.repeat(60)}\n`
const sections = (count: number) => Array.from({ length: count }, (_, i) => section(i)).join('')

test('a short document appears whole', () => {
  render(sections(5))
  expect(headings()).toHaveLength(5)
  expect(fill.current!.filling()).toBe(false)
})

test('a long one appears from the top, the rest in steps, all of it in the end and in order', () => {
  render(sections(200))
  const first = headings().length
  expect(first).toBeGreaterThan(0); expect(first).toBeLessThan(40)
  expect(host.querySelector('[data-markdown-filling]')).not.toBeNull()
  steps(1); expect(headings().length).toBeGreaterThan(first); expect(headings().length).toBeLessThan(80)
  all()
  expect(headings()).toStrictEqual(Array.from({ length: 200 }, (_, i) => `Section ${i}`))
  expect(host.querySelector('[data-markdown-filling]')).toBeNull()
})

test('a heading not there yet is acted on as soon as it is, once, and one that never comes is let go', () => {
  render(sections(200))
  const then = vi.fn(), never = vi.fn(), replaced = vi.fn()
  const has = (name: string) => () => headings().includes(name)
  act(() => fill.current!.until(has('Section 199'), replaced))
  act(() => fill.current!.until(has('Section 120'), then))
  expect(then).not.toHaveBeenCalled()
  while (!then.mock.calls.length) steps(1)
  expect(headings()).not.toContain('Section 199')
  act(() => fill.current!.until(has('Section 0'), then)); expect(then).toHaveBeenCalledTimes(2)
  act(() => fill.current!.until(has('No such'), never))
  all()
  expect(then).toHaveBeenCalledTimes(2); expect(never).not.toHaveBeenCalled(); expect(replaced).not.toHaveBeenCalled()
})

test('an edit renders at once, keeps every other element, and changes the one it is in without replacing it', () => {
  render(sections(200)); all()
  const before = [...host.querySelectorAll('h2')]
  render(sections(200).replace('## Section 100\n', '## Section 100 edited\n'))
  expect(fill.current!.filling()).toBe(false)
  const after = [...host.querySelectorAll('h2')]
  expect(after[100].textContent).toBe('Section 100 edited')
  expect(after.every((heading, i) => heading === before[i])).toBe(true)
})

test('a document replaced throughout fills again, and one that becomes short is whole', () => {
  render(sections(200)); all()
  render(Array.from({ length: 200 }, (_, i) => section(i, 'other')).join(''))
  expect(fill.current!.filling()).toBe(true)
  all(); expect(headings()).toHaveLength(200); expect(host.textContent).not.toContain('words of section')
  render(sections(2)); expect(headings()).toStrictEqual(['Section 0', 'Section 1']); expect(fill.current!.filling()).toBe(false)
})

test('closed while filling, it stops', () => {
  render(sections(200))
  act(() => root.unmount()); expect(vi.getTimerCount()).toBe(0)
  root = createRoot(host)
})

test('a stretch too long to read as Markdown is shown as plain text', () => {
  render(`# Title\n\n${'words that are *not* read\n'.repeat(PLAIN_MIN / 20)}\n## After\n`); all()
  expect(host.querySelector('[data-markdown-plain]')!.textContent).toContain('words that are *not* read')
  expect(host.querySelector('[data-markdown-plain]')!.className).toContain('whitespace-pre-wrap')
  expect(headings()).toStrictEqual(['After'])
})

test('a front matter block and the footnotes of a long document show once, with one numbering', () => {
  const text = `---\ntitle: made up\n---\n${sections(60)}First[^b].\n\n${sections(60)}Second[^a], first again[^b].\n\n[^a]: Note A\n[^b]: Note B\n`
  render(text); all()
  expect([...host.querySelectorAll('sup')].map(mark => mark.textContent)).toStrictEqual(['1', '2', '1'])
  expect(host.querySelectorAll('section')).toHaveLength(1)
  expect([...host.querySelectorAll('section li')].map(item => item.textContent!.replace(/\s*↩.*/s, '').trim())).toStrictEqual(['Note B', 'Note A'])
  expect(host.textContent!.match(/made up/)).not.toBeNull()
})
