// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const openTarget = vi.hoisted(() => vi.fn())
vi.mock(import('../lib/editor/openMarkdownLink'), () => ({ openMarkdownLinkTarget: openTarget }))

import { MarkdownPreview } from './MarkdownPreview'
import { useMarkdownPreviewLinks, type JumpEditor } from './useMarkdownPreviewLinks'
import { requestPanelJump } from '../lib/editor/panelJump'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const SOURCE = [
  '# Guide',
  '',
  'Intro text.',
  '',
  '## Setup',
  '',
  'Steps.',
  '',
  '## Setup',
  '',
  'More steps.',
].join('\n')

function fakeEditor(text = SOURCE) {
  const lines = text.split('\n')
  return {
    getModel: vi.fn(() => ({
      getLineCount: () => lines.length,
      getLineContent: (n: number) => lines[n - 1],
      isDisposed: () => false,
    })),
    revealLineInCenter: vi.fn(),
    setPosition: vi.fn(),
  }
}

let host: HTMLDivElement
let root: Root
let openExternalUrl: ReturnType<typeof vi.fn>

interface HarnessProps {
  editor: JumpEditor | null
  preview?: boolean
  filePath?: string
  scrollPreviewToHeading?: (text: string, occurrence: number) => void
}

let links: ReturnType<typeof useMarkdownPreviewLinks>
const editorRef: { current: JumpEditor | null } = { current: null }
const containerRef: { current: HTMLDivElement | null } = { current: null }

function Harness({ editor, preview = false, filePath = '/r/docs/guide.md', scrollPreviewToHeading = vi.fn() }: HarnessProps) {
  editorRef.current = editor
  links = useMarkdownPreviewLinks({
    panelId: 'panel-1',
    workspaceId: 'ws-1',
    filePath,
    rootPath: '/r',
    editorRef,
    previewContainerRef: containerRef,
    isPreviewShowing: () => preview,
    scrollPreviewToHeading,
  })
  return (
    <div ref={containerRef}>
      {preview && <><h1>Guide</h1><h2>Setup</h2><h2>Setup</h2></>}
      {links.notice && <p role="status">{links.notice}</p>}
    </div>
  )
}

function render(props: HarnessProps): void {
  act(() => root.render(<Harness {...props} />))
}

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  openExternalUrl = vi.fn()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { openExternalUrl }
  openTarget.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe(useMarkdownPreviewLinks, () => {
  it('opens a web link in the system browser', () => {
    render({ editor: fakeEditor() })
    act(() => links.onLinkClick('https://example.com/a'))
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/a')
    expect(openTarget).not.toHaveBeenCalled()
  })

  it('jumps the source to a heading in the same file', () => {
    const editor = fakeEditor()
    render({ editor })
    act(() => links.onLinkClick('#setup-1'))
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 9, column: 1 })
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(9)
  })

  it('scrolls the preview to the right heading when the preview is showing', () => {
    const scroll = vi.fn()
    render({ editor: fakeEditor(), preview: true, scrollPreviewToHeading: scroll })
    act(() => links.onLinkClick('#setup-1'))
    expect(scroll).toHaveBeenCalledWith('Setup', 1)
  })

  it('waits for the file to load before jumping', () => {
    const editor = fakeEditor()
    render({ editor: null })
    act(() => requestPanelJump('panel-1', { heading: 'setup' }))
    expect(editor.setPosition).not.toHaveBeenCalled()
    editorRef.current = editor
    act(() => { vi.advanceTimersByTime(100) })
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 5, column: 1 })
  })

  it('gives up quietly when the heading never appears', () => {
    const editor = fakeEditor()
    render({ editor })
    act(() => links.onLinkClick('#no-such-heading'))
    act(() => { vi.advanceTimersByTime(5000) })
    expect(editor.setPosition).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('jumps to a line, clamped to the file', () => {
    const editor = fakeEditor()
    render({ editor })
    act(() => requestPanelJump('panel-1', { line: 500 }))
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(11)
  })

  it('a newer jump replaces one still waiting', () => {
    const editor = fakeEditor()
    render({ editor: null })
    act(() => links.onLinkClick('#guide'))
    act(() => links.onLinkClick('#setup'))
    editorRef.current = editor
    act(() => { vi.advanceTimersByTime(100) })
    expect(editor.setPosition).toHaveBeenCalledExactlyOnceWith({ lineNumber: 5, column: 1 })
  })

  it('opens a linked file with its candidates and jump', async () => {
    openTarget.mockResolvedValue('opened')
    render({ editor: fakeEditor() })
    await act(async () => links.onLinkClick('../api/spec.md#scope'))
    // The preview passes its own panel, so a new panel opens beside it (Panel Links REQ-004.4).
    expect(openTarget).toHaveBeenCalledWith('ws-1', ['/r/api/spec.md'], { heading: 'scope' }, undefined, 'panel-1')
    expect(host.querySelector('[role="status"]')).toBeNull()
  })

  it('shows which link was missing, then clears the note', async () => {
    openTarget.mockResolvedValue('missing')
    render({ editor: fakeEditor() })
    await act(async () => links.onLinkClick('gone.md#part'))
    expect(host.querySelector('[role="status"]')?.textContent).toBe('gone.md')
    act(() => { vi.advanceTimersByTime(4000) })
    expect(host.querySelector('[role="status"]')).toBeNull()
  })

  it('ignores links it should not follow', () => {
    render({ editor: fakeEditor() })
    for (const href of ['mailto:a@b.c', 'javascript:alert(1)', null]) act(() => links.onLinkClick(href))
    expect(openExternalUrl).not.toHaveBeenCalled()
    expect(openTarget).not.toHaveBeenCalled()
  })

  it('does nothing for an untitled editor with no file path', () => {
    render({ editor: fakeEditor(), filePath: '' })
    act(() => links.onLinkClick('https://example.com'))
    expect(openExternalUrl).not.toHaveBeenCalled()
  })
})

describe('MarkdownPreview link clicks', () => {
  it('handles every link click itself and passes the href along', () => {
    const onLinkClick = vi.fn()
    act(() => root.render(<MarkdownPreview content={'See [the **spec**](docs/spec.md#scope) and [site](https://example.com).'} onLinkClick={onLinkClick} />))
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => { host.querySelector('strong')!.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    expect(onLinkClick).toHaveBeenCalledWith('docs/spec.md#scope')
    act(() => { host.querySelectorAll('a')[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    expect(onLinkClick).toHaveBeenLastCalledWith('https://example.com')
  })

  it('leaves clicks outside links alone', () => {
    const onLinkClick = vi.fn()
    act(() => root.render(<MarkdownPreview content={'Plain text'} onLinkClick={onLinkClick} />))
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => { host.querySelector('p')!.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
    expect(onLinkClick).not.toHaveBeenCalled()
  })

  it('shows a note naming a link that could not be found', () => {
    act(() => root.render(<MarkdownPreview content={'Text'} missingLink="docs/gone.md" />))
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Couldn't find docs/gone.md")
  })
})
