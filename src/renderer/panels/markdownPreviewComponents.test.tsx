// Guards the identity stability that keeps a text selection alive. ReactMarkdown
// reconciles by component identity: if this map or its renderers are rebuilt per
// render, React replaces the rendered nodes instead of updating them, and any DOM
// selection inside a replaced node is destroyed. These tests fail if that
// regresses, in milliseconds, without Electron — the E2E that caught it
// originally failed roughly one run in ten.
//
// Assert on SELECTED TEXT, never on range.startContainer.isConnected: a live
// Range relocates its boundary to the connected parent when the selected node is
// removed, so isConnected still reports true while the text is already gone.
// That is precisely why two earlier repairs looked correct and were not.

import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, test } from 'vitest'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MARKDOWN_COMPONENTS } from './markdownPreviewComponents'
import { MarkdownPreview } from './MarkdownPreview'
import { useSettingsStore } from '../stores/settingsStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounted: Array<{ root: Root; host: HTMLDivElement }> = []
afterEach(() => {
  for (const entry of mounted.splice(0)) { act(() => entry.root.unmount()); entry.host.remove() }
  window.getSelection()?.removeAllRanges()
})

function mount(node: ReactNode) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => root.render(node))
  mounted.push({ root, host })
  return { host, rerender: (next: ReactNode) => act(() => root.render(next)) }
}

/** The preview as EditorPanel renders it, plus a changing sibling so a rerender
 *  is a real rerender rather than a no-op bail-out. */
function Preview({ content, tick }: { content: string; tick: number }) {
  return (
    <div>
      <span data-testid="tick">{tick}</span>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  )
}

const DOC = '# Alpha\n\nselected paragraph text\n\n## Beta\n'

describe('markdown preview component identities', () => {
  it('keeps the same paragraph and heading DOM nodes across a rerender', () => {
    const { host, rerender } = mount(<Preview content={DOC} tick={0} />)
    const before = {
      p: host.querySelector('p')!,
      h1: host.querySelector('h1')!,
      h2: host.querySelector('h2')!,
    }
    expect(before.p.textContent).toBe('selected paragraph text')

    rerender(<Preview content={DOC} tick={1} />)
    expect(host.querySelector('[data-testid="tick"]')!.textContent).toBe('1')

    // Same node objects, not merely equal markup: a replaced node would be a
    // different object and would take any selection inside it with it.
    expect(host.querySelector('p')).toBe(before.p)
    expect(host.querySelector('h1')).toBe(before.h1)
    expect(host.querySelector('h2')).toBe(before.h2)
    expect(before.p.isConnected).toBe(true)
  })

  it('leaves a selection inside the preview intact across a rerender', () => {
    const { host, rerender } = mount(<Preview content={DOC} tick={0} />)
    const paragraph = host.querySelector('p')!
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    selection.removeAllRanges()
    selection.addRange(range)
    expect(selection.toString()).toBe('selected paragraph text')

    rerender(<Preview content={DOC} tick={1} />)

    // Selected TEXT, deliberately — see the header note on isConnected.
    expect(selection.toString()).toBe('selected paragraph text')
  })

  it('survives several consecutive rerenders', () => {
    const { host, rerender } = mount(<Preview content={DOC} tick={0} />)
    const paragraph = host.querySelector('p')!
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    selection.removeAllRanges()
    selection.addRange(range)

    for (let tick = 1; tick <= 5; tick += 1) rerender(<Preview content={DOC} tick={tick} />)

    expect(host.querySelector('p')).toBe(paragraph)
    expect(selection.toString()).toBe('selected paragraph text')
  })

  it('exposes one stable module-scope renderer per element, including h5 and h6', () => {
    // The identities themselves, so a future edit that rebuilds the map per
    // render fails here rather than only in an intermittent E2E.
    for (const tag of ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'code', 'pre'] as const) {
      expect(MARKDOWN_COMPONENTS[tag]).toBeTypeOf('function')
      expect(MARKDOWN_COMPONENTS[tag], tag).toBe(MARKDOWN_COMPONENTS[tag])
    }
  })
})


test('phase17 T-I-164 applies one reduction to fenced code and table code', () => {
  const { host } = mount(<Preview tick={0} content={'# Heading\n\n`inline`\n\n```ts\nconst a = 1\n```\n\n| Heading |\n| --- |\n| `table` |'} />)
  expect(host.querySelector('h1')!.className).toContain('text-[1.53846em]')
  expect(host.querySelector('pre')!.className).toContain('text-[0.92308em]')
  expect(host.querySelector('pre code')!.className).toContain('text-[1em]')
  expect(host.querySelector('table')!.className).toContain('[&_code]:text-[1em]')
  expect(host.querySelector('p code')!.className).toContain('text-[0.92308em]')
})

// The preview used to be fixed at 13px with pixel sizes on each element. These are those
// pixel sizes; at a 13px base each relative size must land on the same pixel value.
const PIXELS_AT_13: Array<[selector: string, px: number]> = [
  ['h1', 20], ['h2', 18], ['h3', 15], ['h4', 14], ['h5', 13], ['h6', 12],
  ['p code', 12], ['pre', 12], ['table', 12],
]
const EM_SIZE = /(?:^|\s)text-\[([\d.]+)em\](?:\s|$)/

test('phase17 T-I-164 every element sizes in em at today\'s proportions under the setting\'s base', () => {
  const previous = useSettingsStore.getState().markdownPreviewFontSize
  useSettingsStore.setState({ markdownPreviewFontSize: 13 })
  try {
    const markdown = [
      '# H1', '## H2', '### H3', '#### H4', '##### H5', '###### H6',
      'Some `inline` code.', '```ts\nconst a = 1\n```', '| Head |\n| --- |\n| `cell` |',
    ].join('\n\n')
    const { host } = mount(<MarkdownPreview content={markdown} />)
    const container = host.querySelector<HTMLElement>('[data-markdown-preview]')!
    expect(container.style.fontSize).toBe('13px')
    for (const [selector, px] of PIXELS_AT_13) {
      const className = host.querySelector(selector)!.className
      expect(className, selector).not.toMatch(/text-\[\d+px\]|text-(?:xs|sm|base|lg|xl)\b/)
      const em = Number(EM_SIZE.exec(className)?.[1])
      expect(em * 13, selector).toBeCloseTo(px, 2)
    }
    // Code inside a block or a table stays at its parent's size, so it is not reduced twice.
    expect(host.querySelector('pre code')!.className).toMatch(EM_SIZE)
    expect(Number(EM_SIZE.exec(host.querySelector('pre code')!.className)![1])).toBe(1)
    expect(host.querySelector('table')!.className).toContain('[&_code]:text-[1em]')
    // The typeface is untouched: no family is set on the container or the prose, and only
    // code keeps its monospaced face.
    expect(container.style.fontFamily).toBe('')
    const families = [...host.querySelectorAll('*')]
      .filter(el => /(?:^|\s)font-(?:mono|sans|serif)(?:\s|$)/.test(el.className))
      .map(el => el.tagName.toLowerCase())
    expect(new Set(families)).toStrictEqual(new Set(['code']))
  } finally {
    useSettingsStore.setState({ markdownPreviewFontSize: previous })
  }
})
