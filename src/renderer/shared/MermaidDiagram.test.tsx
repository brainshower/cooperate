import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ReactMarkdown from 'react-markdown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MARKDOWN_COMPONENTS } from '../panels/markdownPreviewComponents'
import { Markdown } from '../../agent/renderer/ChatMarkdown'
import { MessageRow } from '../../agent/renderer/ChatMessageRow'
import { renderMermaid } from './mermaidRenderer'
import { isWidthDriven } from './MermaidDiagram'

// jsdom has no SVG layout/measurement. Fake only Mermaid's browser renderer;
// the Markdown adapters, async lifecycle, DOM and source controls stay real.
const renderer = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  render: vi.fn(),
  theme: 'dark' as 'dark' | 'light',
  subscribers: new Set<(theme: { type: 'dark' | 'light' }) => void>(),
}))
vi.mock('mermaid', () => ({ default: {
  initialize: (config: Record<string, unknown>) => { renderer.config = config },
  render: renderer.render,
} }))
vi.mock('../lib/themeManager', () => ({
  getActiveTheme: () => ({ type: renderer.theme }),
  subscribeTheme: (callback: (theme: { type: 'dark' | 'light' }) => void) => {
    renderer.subscribers.add(callback)
    return () => renderer.subscribers.delete(callback)
  },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = 'flowchart TD\n  Alpha --> Beta'
const fence = (text = source) => '```mermaid\n' + text + '\n```'
let host: HTMLDivElement
let root: Root
let clipboard: string[]
let finishPending: (() => void) | undefined

async function preview(content = fence()) {
  await act(async () => { root.render(<ReactMarkdown components={MARKDOWN_COMPONENTS}>{content}</ReactMarkdown>) })
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((element) => element.textContent === label)
  expect(button, label).toBeDefined()
  await act(async () => { button!.click() })
}
async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  clipboard = []
  finishPending = undefined
  renderer.theme = 'dark'
  renderer.render.mockReset()
  renderer.render.mockImplementation(async (id: string, text: string) => {
    if (text.trim() === 'invalid') throw new Error('Parse error on line 1')
    const theme = renderer.config.theme
    return { svg: `<svg id="${id}" data-theme="${theme}"><text>${text.trimEnd()}</text></svg>`, diagramType: 'flowchart', bindFunctions: undefined }
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { clipboard.push(text) },
  } })
})
afterEach(async () => {
  await act(async () => { root.unmount(); finishPending?.() })
  host.remove()
})

describe('Mermaid in Markdown surfaces', () => {
  it('renders a Mermaid fence outside pre and preserves ordinary and inline code', async () => {
    await preview(fence() + '\n\n```js\nconst x = 1\n```\n\n`mermaid`')
    await settle()
    expect(host.querySelector('svg text')?.textContent).toBe(source)
    expect(host.querySelector('pre svg')).toBeNull()
    expect(host.querySelector('pre code.language-js')?.textContent).toBe('const x = 1\n')
    expect([...host.querySelectorAll('code')].some((code) => code.textContent === 'mermaid')).toBe(true)
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Copy code"]')!.click() })
    expect(clipboard).toEqual(['const x = 1\n'])
  })

  it('shows and hides original source and copies source rather than SVG labels', async () => {
    await preview()
    await settle()
    expect(host.querySelector('pre')).toBeNull()
    await click('Show source')
    expect(host.querySelector('pre')?.textContent).toBe(source + '\n')
    await click('Copy source')
    expect(clipboard).toEqual([source + '\n'])
    await click('Hide source')
    expect(host.querySelector('pre')).toBeNull()
  })

  it('keeps failed diagram source visible and the rest of the document usable', async () => {
    await preview('# Heading\n\n' + fence('invalid') + '\n\nStill readable.')
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Unable to render')
    expect(host.querySelector('pre')?.textContent).toBe('invalid\n')
    expect(host.querySelector('p')?.textContent).toBe('Still readable.')
    expect([...host.querySelectorAll('button')].some((button) => button.textContent?.includes('source') && button.textContent !== 'Copy source')).toBe(false)
  })

  it('renders multiple diagrams with distinct SVG ids and cleans temporary containers', async () => {
    await preview(fence() + '\n\n' + fence('sequenceDiagram\nAlice->>Bob: Hello'))
    await settle()
    const ids = [...host.querySelectorAll('[data-mermaid-diagram] svg')].map((svg) => svg.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    expect(document.querySelector('[data-mermaid-render-container]')).toBeNull()
  })

  it('retains diagrams and preview selection across unrelated rerenders', async () => {
    const documentText = 'Selected paragraph\n\n' + fence()
    await preview(documentText)
    await settle()
    const svg = host.querySelector('svg')
    const paragraph = host.querySelector('p')!
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    window.getSelection()!.addRange(range)
    await preview(documentText)
    expect(host.querySelector('svg')).toBe(svg)
    expect(host.querySelector('p')).toBe(paragraph)
    expect(window.getSelection()?.toString()).toBe('Selected paragraph')
    window.getSelection()?.removeAllRanges()
  })

  it('renders completed and restored Pi messages, but keeps streaming fences as code', async () => {
    await act(async () => { root.render(<MessageRow msg={{ type: 'assistant', id: 'a', text: fence(), streaming: true }} />) })
    await settle()
    expect(host.querySelector('svg')).toBeNull()
    expect(host.querySelector('pre')?.textContent).toBe(source + '\n')
    await act(async () => { root.render(<MessageRow msg={{ type: 'assistant', id: 'a', text: fence(), streaming: false }} />) })
    await settle()
    expect(host.querySelector('svg text')?.textContent).toBe(source)
    await act(async () => { root.render(<Markdown text={fence()} />) })
    await settle()
    expect(host.querySelector('svg text')?.textContent).toBe(source)
  })

  it('rethemes a diagram and releases its theme subscription on unmount', async () => {
    const baselineSubscriptions = renderer.subscribers.size
    await preview()
    await settle()
    expect(host.querySelector('svg')?.getAttribute('data-theme')).toBe('dark')
    await act(async () => {
      renderer.theme = 'light'
      for (const callback of renderer.subscribers) callback({ type: 'light' })
    })
    await settle()
    expect(host.querySelector('svg')?.getAttribute('data-theme')).toBe('default')
    await act(async () => { root.render(null) })
    expect(renderer.subscribers.size).toBe(baselineSubscriptions)
  })

  it('ignores obsolete render results after the source changes', async () => {
    renderer.render.mockImplementationOnce((id: string) => new Promise((resolve) => {
      finishPending = () => resolve({ svg: `<svg id="${id}"><text>old source</text></svg>` })
    }))
    await preview()
    await settle()
    expect(host.textContent).toContain('Rendering diagram')
    await preview(fence('flowchart TD\nNew --> Source'))
    await act(async () => { finishPending!() })
    await settle()
    expect(host.querySelector('svg text')?.textContent).toBe('flowchart TD\nNew --> Source')
  })

  it('cleans up a pending render after unmount without inserting SVG', async () => {
    renderer.render.mockImplementationOnce((id: string) => new Promise((resolve) => {
      finishPending = () => resolve({ svg: `<svg id="${id}"><text>late</text></svg>` })
    }))
    await preview()
    await settle()
    await act(async () => { root.render(null); finishPending!() })
    await settle()
    expect(host.childElementCount).toBe(0)
    expect(document.querySelector('[data-mermaid-render-container]')).toBeNull()
  })

  it('rejects oversized source with a readable fallback', async () => {
    await preview(fence('a'.repeat(50_001)))
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Unable to render')
    expect(host.querySelector('svg')).toBeNull()
    expect(host.querySelector('pre')?.textContent?.length).toBe(50_002)
  })

  it('keeps configuration isolated across concurrent dark and light renders', async () => {
    renderer.render.mockImplementationOnce((id: string) => new Promise((resolve) => {
      finishPending = () => resolve({ svg: `<svg id="${id}" data-theme="${renderer.config.theme}"></svg>` })
    }))
    const dark = renderMermaid(source, 'dark', () => true)
    const light = renderMermaid(source, 'light', () => true)
    await settle()
    finishPending!()
    await expect(dark).resolves.toContain('data-theme="dark"')
    await expect(light).resolves.toContain('data-theme="default"')
  })

  it('gives the off-screen render container a width so gantt charts are not squeezed', async () => {
    let seenWidth = ''
    renderer.render.mockImplementationOnce(async (_id: string, _text: string, container: HTMLElement) => {
      seenWidth = container.style.width
      return { svg: '<svg></svg>' }
    })
    await renderMermaid('gantt\n  dateFormat YYYY-MM-DD\n  A :a, 2026-01-01, 2d', 'dark', () => true, 640)
    expect(seenWidth).toBe('640px')
  })

  it('detects width-driven gantt sources past front matter and directives', () => {
    expect(isWidthDriven('gantt\n  A :a, 2026-01-01, 2d')).toBe(true)
    expect(isWidthDriven('---\ntitle: Plan\n---\n%%{init: {}}%%\n\n  gantt\n  A :a, 2026-01-01, 2d')).toBe(true)
    expect(isWidthDriven('flowchart TD\n  gantt --> B')).toBe(false)
    expect(isWidthDriven('ganttish')).toBe(false)
  })

  it('re-renders gantt, but not flowcharts, when the panel width changes', async () => {
    const observers: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { observers.push(callback) } observe() {} disconnect() {} })
    let width = 500
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const gantt = 'gantt\n  dateFormat YYYY-MM-DD\n  A :a, 2026-01-01, 2d'
      const widths: string[] = []
      renderer.render.mockImplementation(async (id: string, _text: string, container: HTMLElement) => {
        widths.push(container.style.width)
        return { svg: `<svg id="${id}"></svg>` }
      })
      await preview(fence(gantt) + '\n\n' + fence())
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(widths).toEqual(['476px', '476px'])
      expect(observers).toHaveLength(1)
      // Small jitter is ignored; a real resize re-renders after the debounce.
      width = 510
      observers[0]()
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(widths).toHaveLength(2)
      width = 900
      observers[0](); observers[0]()
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(widths).toEqual(['476px', '476px', '876px'])
      expect(host.querySelectorAll('[data-mermaid-diagram] svg')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
      clientWidth.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('continues rendering queued diagrams after a syntax error', async () => {
    await preview(fence('invalid') + '\n\n' + fence())
    await settle()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-mermaid-diagram] svg text')?.textContent).toBe(source)
    expect(document.querySelector('[data-mermaid-render-container]')).toBeNull()
  })

  it('displays labels without making Mermaid links actionable', async () => {
    renderer.render.mockResolvedValueOnce({ svg: '<svg><a href="https://example.test"><text>Linked label</text></a></svg>' })
    await preview()
    await settle()
    expect(host.querySelector('[data-mermaid-diagram] svg text')?.textContent).toBe('Linked label')
    expect(host.querySelector('[data-mermaid-diagram] svg a')).toBeNull()
  })
})
