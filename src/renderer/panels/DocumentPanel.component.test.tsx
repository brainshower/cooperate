import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import React from 'react'
import { requestDocumentPage } from '../lib/workspace/resourceOpen'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  })
})

const pdfMocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
}))

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: pdfMocks.getDocument,
}))

vi.mock('mammoth', () => {
  const transforms = { paragraph: (transform: unknown) => transform }
  const convertToHtml = vi.fn(async () => ({ value: '<p>memo body</p>' }))
  return { default: { convertToHtml, transforms }, convertToHtml, transforms }
})

import DocumentPanel from './DocumentPanel'
import { openFileAsPanel } from '../lib/fs/fileRouting'
import { __resetReadAheadForTest, readFileAhead } from '../lib/loading/readAheadStore'
import { PanelErrorBoundary } from '../ui/PanelErrorBoundary'
import { useSettingsStore } from '../stores/settingsStore'
import { useAppStore } from '../stores/appStore'
import type { PanelState, WorkspaceState } from '../../shared/types'
import { documentPageReaders } from '../context/readers'
import { documentContributor } from '../context/contributors/document'
import { documentReloaderFor } from '../document/documentHostMethods'
import { usePanelReloads } from './panelReload'
import { useUIStateStore } from '../stores/uiStateStore'
import { DEFAULT_UI_STATE } from '../../shared/types'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { createCanvasStore } from '../stores/canvasStore'

const initialAppState = useAppStore.getState()

let host: HTMLDivElement
let root: Root
let fsReadBinary: ReturnType<typeof vi.fn>
let shellShowInFolder: ReturnType<typeof vi.fn>
let resize: () => void

function workspace(filePath?: string, documentType?: PanelState['documentType']): WorkspaceState {
  return {
    id: 'ws-1',
    name: 'Workspace',
    color: '#000',
    rootPath: '/workspace',
    panels: {
      'document-1': {
        id: 'document-1',
        type: 'document',
        title: 'Document',
        filePath,
        documentType,
      } as PanelState,
    },
  }
}

function mount(): void {
  act(() => {
    root.render(<DocumentPanel panelId="document-1" workspaceId="ws-1" />)
  })
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

beforeEach(() => {
  vi.clearAllMocks()
  // Every observer the panel makes (the page area, and the body the thumbnails strip lives in) re-measures on resize().
  type Callback = (entries: { target: Element; contentRect: { width: number; height: number } }[]) => void
  const observers = new Map<Callback, Element[]>()
  resize = () => observers.forEach((targets, callback) => callback(targets.map(target => ({ target, contentRect: { width: (target as HTMLElement).clientWidth, height: (target as HTMLElement).clientHeight } }))))
  vi.stubGlobal('ResizeObserver', class {
    callback: Callback
    constructor(callback: Callback) { this.callback = callback; observers.set(callback, []) }
    observe(target: Element) { observers.get(this.callback)?.push(target) }
    disconnect() { observers.delete(this.callback) }
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  fsReadBinary = vi.fn()
  shellShowInFolder = vi.fn()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    fsReadBinary,
    shellShowInFolder,
  }
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  useAppStore.setState(initialAppState, true)
})

describe('DocumentPanel component', () => {
  it('T-I-067 / T-I-068: image title controls keep Reload without PDF controls or settings', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/photo.png', 'image')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer)
    mount()
    await flush()
    const header = host.querySelector('[data-title-controls]')!
    expect(host.querySelector('[data-panel-path], [data-panel-header]')).toBeNull()
    // PPTX Presentations REQ-015: the view zone holds only the Reload button.
    expect([...header.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toStrictEqual(['Reload'])
    expect(header.querySelector('[data-header-zone="find"]')).toBeNull()
    expect(header.querySelector('[data-header-zone="settings"]')).toBeNull()
  })
  it('T-I-066 / T-I-068 / T-I-071: PDF controls overlay the viewer without a path header', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    pdfMocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy: vi.fn(async () => {}) })
    mount()
    await flush()
    expect(host.querySelector('[data-panel-header]')).toBeNull()
    expect(host.querySelector('[data-panel-path]')).toBeNull()
    const overlay = host.querySelector('[data-pdf-controls-overlay]')!
    expect(overlay.textContent).toContain('– / –')
    expect(overlay.className).toContain('group-focus-within:opacity-100')
    for (const element of [overlay, ...overlay.querySelectorAll('[class]')]) {
      expect(element.getAttribute('class') ?? '').not.toMatch(/\bneutral-/)
    }
    const groups = overlay.querySelectorAll('[aria-label="PDF pages"], [aria-label="PDF zoom"]')
    expect(groups).toHaveLength(2)
    for (const group of groups) {
      expect(group.className).toContain('h-[22px]')
      expect(group.className).not.toContain('neutral-')
      for (const button of group.querySelectorAll('button')) {
        expect(button.className).toContain('h-[16px]')
        // Video Support DGAP-004: the same keyboard focus ring as the media header.
        expect(button.className).toContain('focus-visible:outline-agent')
      }
    }
    expect(host.querySelectorAll('[aria-label="PDF pages"]')).toHaveLength(1)
  })

  it('increases PDF raster density after workspace zoom settles without resizing the page layout', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
    const getViewport = ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 100 * scale })
    pdfMocks.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getViewport, render }) }),
      destroy: vi.fn(async () => {}),
    })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    const store = createCanvasStore()
    vi.useFakeTimers()
    try {
      await act(async () => {
        root.render(<CanvasStoreProvider store={store}>
          <DocumentPanel panelId="document-1" workspaceId="ws-1" nodeId="node-1" />
        </CanvasStoreProvider>)
      })
      const canvas = () => host.querySelector<HTMLCanvasElement>('[data-pdf-viewer] canvas')!
      const { width, height } = canvas()
      const cssWidth = canvas().style.width
      render.mockClear()

      await act(async () => {
        store.getState().setZoom(1.5)
        await vi.advanceTimersByTimeAsync(100)
        store.getState().setZoom(2)
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(canvas().width).toBe(width)
      expect(render).not.toHaveBeenCalled()
      await act(async () => { await vi.advanceTimersByTimeAsync(50) })
      expect(canvas().width).toBe(width * 2)
      expect(canvas().height).toBe(height * 2)
      expect(canvas().style.width).toBe(cssWidth)
      expect(render).toHaveBeenCalledTimes(1)

      await act(async () => {
        store.getState().setZoom(1)
        await vi.advanceTimersByTimeAsync(150)
      })
      expect(canvas().width).toBe(width)
    } finally {
      vi.useRealTimers()
    }
  })

  it('T-I-066: PDF page boundaries and quarter-step zoom stay within 50–400 percent', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage: vi.fn(async () => ({ getViewport: () => ({ width: 200, height: 200 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    mount()
    await flush()
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    const zoom = () => host.querySelector('[aria-label="PDF zoom"]')!.textContent
    expect(button('Previous page').disabled).toBe(true)
    await act(async () => button('Next page').click())
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('2 / 2')
    expect(button('Next page').disabled).toBe(true)
    await act(async () => button('Previous page').click())
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('1 / 2')
    expect(zoom()).toContain('150%')
    await act(async () => button('Zoom out').click())
    expect(zoom()).toContain('125%')
    for (let i = 0; i < 8; i++) await act(async () => button('Zoom out').click())
    expect(zoom()).toContain('50%')
    expect(button('Zoom out').disabled).toBe(true)
    for (let i = 0; i < 18; i++) await act(async () => button('Zoom in').click())
    expect(zoom()).toContain('400%')
    expect(button('Zoom in').disabled).toBe(true)
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'pdf' })
  })

  it('T-I-040 while Fit is on the page area shows no scrollbars; zooming in brings scrolling back, and Fit hides it again (PDF Thumbnails REQ-005 AC7)', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 1, getPage: vi.fn(async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 100 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    mount()
    await flush()
    const viewer = host.querySelector<HTMLElement>('[aria-label="PDF viewer"]')!
    expect(viewer.className).toContain('overflow-hidden')
    expect(viewer.className).not.toContain('overflow-auto')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); await Promise.resolve() })
    expect(viewer.className).toContain('overflow-auto')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Fit page"]')!.click(); await Promise.resolve() })
    expect(viewer.className).toContain('overflow-hidden')
  })

  it('T-I-041 the PDF page area uses the theme surface and centres the page both ways', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 1, getPage: vi.fn(async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 100 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    mount()
    await flush()
    const viewer = host.querySelector<HTMLElement>('[aria-label="PDF viewer"]')!
    expect(viewer.classList.contains('bg-surface-0')).toBe(true)
    expect(viewer.querySelector('canvas')!.className).toContain('m-auto')
  })

  it('fits pages on resize, restores fit after zoom, and navigates with arrow keys', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage: vi.fn(async (page: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: (page === 1 ? 200 : 100) * scale, height: 200 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    mount()
    await flush()
    const viewer = host.querySelector<HTMLElement>('[aria-label="PDF viewer"]')!
    Object.defineProperties(viewer, { clientWidth: { configurable: true, value: 432 }, clientHeight: { configurable: true, value: 232 } })
    await act(async () => { resize(); await Promise.resolve() })
    expect(host.querySelector('canvas')!.style.width).toBe('200px')
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await Promise.resolve() })
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('2 / 2')
    expect(host.querySelector('canvas')!.style.width).toBe('100px')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click(); await Promise.resolve() })
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Fit page"]')!.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Fit page"]')!.click(); await Promise.resolve() })
    expect(host.querySelector('canvas')!.style.width).toBe('100px')
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); await Promise.resolve() })
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('1 / 2')
    const fitButton = host.querySelector<HTMLButtonElement>('[aria-label="Fit page"]')!
    await act(async () => { fitButton.focus(); fitButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await Promise.resolve() })
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('2 / 2')
    await act(async () => { fitButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', ctrlKey: true, bubbles: true })); await Promise.resolve() })
    expect(host.querySelector('[aria-label="PDF pages"]')!.textContent).toContain('2 / 2')
  })

  it('T-I-067: switching a mounted PDF to Word removes controls and disposes the PDF viewer', async () => {
    const destroy = vi.fn(async () => {})
    pdfMocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy })
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    mount()
    await flush()
    expect(host.querySelector('[aria-label="PDF pages"]')).toBeTruthy()
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('....word/document.xml')]).buffer)
    act(() => useAppStore.setState({ workspaces: [workspace('/workspace/notes/memo.docx', 'docx')] }))
    await flush()
    await flush()
    expect(destroy).toHaveBeenCalledOnce()
    expect(host.textContent).toContain('memo body')
    const header = host.querySelector('[data-title-controls]')!
    expect(host.querySelector('[data-panel-path], [data-panel-header]')).toBeNull()
    // PPTX Presentations REQ-015: the view zone holds only the Reload button.
    expect([...header.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toStrictEqual(['Reload'])
    expect(host.querySelector('[data-pdf-controls]')).toBeNull()
    expect(host.querySelector('[aria-label="PDF pages"]')).toBeNull()
    expect(host.querySelector('[aria-label="PDF zoom"]')).toBeNull()
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'docx' })
  })

  it('loads binary data for the owning workspace and trusts magic bytes over stale persisted type', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/photo.png', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer)

    mount()
    expect(host.textContent).toContain('Loading photo.png…')
    await flush()

    expect(fsReadBinary).toHaveBeenCalledWith('/workspace/photo.png', 'ws-1')
    const image = host.querySelector('img')
    expect(image?.alt).toBe('photo.png')
    expect(image?.getAttribute('src')).toBe('data:image/png;base64,iVBORw==')
    expect(pdfMocks.getDocument).not.toHaveBeenCalled()
    // REQ-016 AC3: the reader reports the RENDERED type, so the
    // capture is a bare file leaf although the record still says `pdf`.
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'image' })
    const ctx = { workspaceId: 'ws-1', windowId: 1, selection: null, panelElement: null }
    const panel = useAppStore.getState().workspaces[0].panels['document-1']
    expect(documentContributor(panel, ctx).levels).toStrictEqual([{ kind: 'file', id: '/workspace/photo.png', label: 'photo.png', detail: { truncated: false } }])
  })

  it('T-U-030: a stale `pdf` record over DOCX bytes registers a docx reader → file leaf; an untyped record over PDF bytes → file › page; unmount unregisters', async () => {
    const ctx = { workspaceId: 'ws-1', windowId: 1, selection: null, panelElement: null }
    // DOCX: a ZIP header with a `word/` entry name in the first 2000 bytes.
    const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('....word/document.xml')])
    useAppStore.setState({ workspaces: [workspace('/workspace/memo.docx', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(docx.buffer)
    mount()
    // While the bytes load, the record's type stands in (a typed PDF reports page 1).
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'pdf' })
    await flush()
    await flush()
    expect(host.textContent).toContain('memo body')
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'docx' })
    const memo = useAppStore.getState().workspaces[0].panels['document-1']
    expect(documentContributor(memo, ctx).levels.map((level) => level.kind)).toStrictEqual(['file'])
    expect(pdfMocks.getDocument).not.toHaveBeenCalled()

    // PDF bytes with no recorded type: the reader says pdf, the capture has a page.
    act(() => root.unmount())
    expect(documentPageReaders.read('document-1')).toBeUndefined()
    root = createRoot(host)
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage: vi.fn(async () => ({ getViewport: () => ({ width: 200, height: 200 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
    useAppStore.setState({ workspaces: [workspace('/workspace/contract.pdf', undefined)], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF-1.4').buffer)
    mount()
    expect(documentPageReaders.read('document-1')).toBeUndefined()
    await flush()
    await flush()
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 1, documentType: 'pdf' })
    const contract = useAppStore.getState().workspaces[0].panels['document-1']
    expect(documentContributor(contract, ctx).levels).toStrictEqual([
      { kind: 'file', id: '/workspace/contract.pdf', label: 'contract.pdf' },
      { kind: 'page', id: null, label: 'p. 1', detail: { truncated: false, page: 1 } },
    ])
    // Turning the page with the toolbar's "next" button updates the reader.
    expect(host.textContent).toContain('1 / 2')
    const next = host.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!
    await act(async () => { next.click(); await Promise.resolve() })
    expect(host.textContent).toContain('2 / 2')
    expect(documentPageReaders.read('document-1')).toStrictEqual({ page: 2, documentType: 'pdf' })
  })

  it('T-I-008 offers file-manager recovery for a failed local file and forwards the workspace id', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/missing.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockRejectedValue(new Error('Permission denied'))

    mount()
    await flush()

    expect(host.textContent).toContain('Permission denied')
    const button = Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent === fileManagerLabel(t))
    expect(button).toBeTruthy()
    act(() => button!.click())
    expect(shellShowInFolder).toHaveBeenCalledWith('/workspace/missing.pdf', 'ws-1')
  })

  it('T-I-008 omits file-manager reveal for a remote document', async () => {
    useAppStore.setState({
      workspaces: [workspace('cooperate-runtime://srv_1/home/me/missing.pdf', 'pdf')],
      selectedWorkspaceId: 'ws-1',
    })
    fsReadBinary.mockRejectedValue(new Error('Remote unavailable'))

    mount()
    await flush()

    expect(host.textContent).toContain('Remote unavailable')
    expect(host.textContent).not.toContain(fileManagerLabel(t))
  })

  // Always-On Server Fixes REQ-009 AC1, AC3, AC4 (Test Plan §4.4.1). Task A0.3: the
  // agent's activity links and Needs input targets name the file by its bare path on
  // the server; the panel made from one reads it from the server.
  it('T-I-23.3.10 a joined workspace\'s PDF opened from a bare server path reads with the locator, on first open and on reload; a refusal shows the load error with no path check', async () => {
    const serverRoot = 'cooperate-runtime://srv_1/Users/someone/project'
    useAppStore.setState({
      workspaces: [{ id: 'ws-1', name: 'Joined', color: '#000', rootPath: serverRoot, panels: {}, connection: { kind: 'server', serverId: 'srv_1' } } as unknown as WorkspaceState],
      selectedWorkspaceId: 'ws-1',
    })
    const panelId = openFileAsPanel('ws-1', '/Users/someone/project/sample.pdf', { x: 0, y: 0 })
    fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF').buffer)
    pdfMocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy: vi.fn(async () => {}) })
    act(() => { root.render(<DocumentPanel panelId={panelId} workspaceId="ws-1" />) })
    await flush()
    expect(fsReadBinary).toHaveBeenLastCalledWith(`${serverRoot}/sample.pdf`, 'ws-1')

    fsReadBinary.mockClear()
    await act(async () => { await documentReloaderFor(panelId)?.() })
    expect(fsReadBinary).toHaveBeenLastCalledWith(`${serverRoot}/sample.pdf`, 'ws-1')

    fsReadBinary.mockRejectedValue(new Error('The file is no longer there.'))
    await act(async () => { await documentReloaderFor(panelId)?.() })
    expect(host.textContent).toContain('The file is no longer there.')
    expect(host.textContent).not.toMatch(/outside allowed directories/)
    expect(fsReadBinary.mock.calls.every(([path]) => path === `${serverRoot}/sample.pdf`)).toBe(true)
  })

  it('ignores an obsolete read when the panel file changes before it resolves', async () => {
    let resolveFirst!: (value: ArrayBuffer) => void
    const first = new Promise<ArrayBuffer>((resolve) => { resolveFirst = resolve })
    fsReadBinary
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(Uint8Array.from([0xff, 0xd8, 0xff, 0x00]).buffer)
    useAppStore.setState({ workspaces: [workspace('/workspace/first.png', 'image')], selectedWorkspaceId: 'ws-1' })
    mount()

    act(() => {
      useAppStore.setState({ workspaces: [workspace('/workspace/second.jpg', 'image')] })
    })
    await flush()
    expect(host.querySelector('img')?.alt).toBe('second.jpg')

    await act(async () => {
      resolveFirst(Uint8Array.from([0x25, 0x50, 0x44, 0x46]).buffer)
      await first
    })
    expect(host.querySelector('img')?.alt).toBe('second.jpg')
    expect(pdfMocks.getDocument).not.toHaveBeenCalled()
  })

  it('T-I-042 images use the media backdrop and Word uses the theme surface and colors', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/photo.png', 'image')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer)
    mount()
    await flush()
    const image = host.querySelector<HTMLElement>('[data-image-viewer]')!
    expect(image.classList.contains('media-preview-backdrop')).toBe(true)
    act(() => root.unmount())
    root = createRoot(host)

    const mammoth = await import('mammoth')
    vi.mocked(mammoth.convertToHtml).mockResolvedValueOnce({ value: '<p>Body text</p>', messages: [] })
    useAppStore.setState({ workspaces: [workspace('/workspace/brief.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('word/')]).buffer)
    mount()
    await flush()
    await flush()
    const word = host.querySelector<HTMLElement>('[data-docx-viewer]')!
    expect(word.classList.contains('bg-surface-0')).toBe(true)
    expect(word.getAttribute('style')).toBeNull()
    expect(word.querySelector('.docx-content')!.textContent).toBe('Body text')
  })

  it('spaces a Word document: whole-bold paragraphs become lead-ins, body text is untouched', async () => {
    const mammoth = await import('mammoth')
    vi.mocked(mammoth.convertToHtml).mockResolvedValueOnce({
      value: '<p><strong>Scalable Design System:</strong></p><p><strong>Client:</strong> HR leaders</p>',
      messages: [],
    })
    useAppStore.setState({ workspaces: [workspace('/workspace/brief.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('word/')]).buffer)
    mount()
    await flush()
    await flush()
    const content = host.querySelector('.docx-content')!
    const [lead, body] = content.querySelectorAll('p')
    expect(lead.className).toBe('docx-lead')
    expect(body.className).toBe('')
    expect(host.querySelector('.prose')).toBeNull()
  })

  it('hands a missing code file to the panel error boundary, which offers a window reload instead of "Try Again"', async () => {
    const mammoth = await import('mammoth')
    vi.mocked(mammoth.convertToHtml).mockRejectedValueOnce(
      new TypeError('Failed to fetch dynamically imported module: file:///dist/renderer/assets/mammoth-old.js'),
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    useAppStore.setState({ workspaces: [workspace('/workspace/brief.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('word/')]).buffer)
    act(() => {
      root.render(
        <PanelErrorBoundary panelType="document" panelId="document-1">
          <DocumentPanel panelId="document-1" workspaceId="ws-1" />
        </PanelErrorBoundary>,
      )
    })
    await flush()
    await flush()
    expect(host.textContent).toContain('Reload window')
    expect(host.textContent).not.toContain('Try Again')
  })

  it('keeps "Try Again" for a Word file that mammoth cannot read', async () => {
    const mammoth = await import('mammoth')
    vi.mocked(mammoth.convertToHtml).mockRejectedValueOnce(new Error('Could not find main document part'))
    useAppStore.setState({ workspaces: [workspace('/workspace/broken.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('word/')]).buffer)
    mount()
    await flush()
    await flush()
    expect(host.textContent).toContain('Could not find main document part')
    expect(host.textContent).toContain('Try Again')
  })

  async function mountWordDocument(html: string): Promise<HTMLElement> {
    const mammoth = await import('mammoth')
    vi.mocked(mammoth.convertToHtml).mockResolvedValueOnce({ value: html, messages: [] })
    useAppStore.setState({ workspaces: [workspace('/workspace/brief.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('word/')]).buffer)
    mount()
    await flush()
    await flush()
    return host.querySelector('.docx-content') as HTMLElement
  }

  function click(element: Element): MouseEvent {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => { element.dispatchEvent(event) })
    return event
  }

  it('opens a web link in a Word document in the system browser', async () => {
    const openExternalUrl = vi.fn()
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.openExternalUrl = openExternalUrl
    const content = await mountWordDocument('<p>See <a href="https://example.com/brief"><strong>the brief</strong></a></p>')
    const event = click(content.querySelector('strong')!)
    expect(event.defaultPrevented).toBe(true)
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/brief')
  })

  it('scrolls to a footnote in a Word document instead of navigating', async () => {
    const openExternalUrl = vi.fn()
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.openExternalUrl = openExternalUrl
    const content = await mountWordDocument('<p>Text<sup><a href="#footnote-1">[1]</a></sup></p><ol><li id="footnote-1">Note</li></ol>')
    const note = content.querySelector('#footnote-1') as HTMLElement
    note.scrollIntoView = vi.fn()
    const event = click(content.querySelector('a')!)
    expect(event.defaultPrevented).toBe(true)
    expect(note.scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(openExternalUrl).not.toHaveBeenCalled()
  })

  it('blocks other links in a Word document without opening anything', async () => {
    const openExternalUrl = vi.fn()
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.openExternalUrl = openExternalUrl
    const content = await mountWordDocument('<p><a href="file:///etc/hosts">local</a> <a href="#missing">gone</a></p>')
    for (const link of content.querySelectorAll('a')) expect(click(link).defaultPrevented).toBe(true)
    expect(openExternalUrl).not.toHaveBeenCalled()
  })

  it('reads Word documents at the preview text size setting', async () => {
    useSettingsStore.setState({ markdownPreviewFontSize: 19 })
    const content = await mountWordDocument('<p>Body</p>')
    expect(content.style.fontSize).toBe('19px')
  })

  it('destroys an in-flight PDF loading task on unmount', async () => {
    const destroy = vi.fn(async () => undefined)
    pdfMocks.getDocument.mockReturnValue({
      promise: new Promise(() => {}),
      destroy,
    })
    useAppStore.setState({ workspaces: [workspace('/workspace/report.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(Uint8Array.from([0x25, 0x50, 0x44, 0x46]).buffer)

    mount()
    await flush()
    expect(pdfMocks.getDocument).toHaveBeenCalledTimes(1)

    act(() => root.unmount())
    expect(destroy).toHaveBeenCalledTimes(1)
    root = createRoot(host)
  })
})

 it.each([3, undefined, 0, -1, 7, 1.5, Number.NaN])('T-U-036: PDF initial page %s is applied or defaults to 1', async (initialPage) => {
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
  const ws = workspace('/workspace/report.pdf', 'pdf')
  ws.panels['document-1'].initialPage = initialPage
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'ws-1' })
  fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF-1.4').buffer)
  pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 5, getPage: vi.fn(async () => ({ getViewport: () => ({ width: 200, height: 200 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
  mount()
  await flush()
  await flush()
  expect(host.textContent).toContain(`${initialPage === 3 ? 3 : 1} / 5`)
 })

it.each([[4, 4], [9, 1], [0, 1], [-1, 1], [1.5, 1]])('an open PDF asked for page %s shows page %s', async (requested, shown) => {
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
  const ws = workspace('/workspace/report.pdf', 'pdf')
  ws.panels['document-1'].initialPage = 3
  useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'ws-1' })
  fsReadBinary.mockResolvedValue(new TextEncoder().encode('%PDF-1.4').buffer)
  pdfMocks.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 5, getPage: vi.fn(async () => ({ getViewport: () => ({ width: 200, height: 200 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }), destroy: vi.fn(async () => {}) })
  mount()
  await flush()
  await flush()
  expect(host.textContent).toContain('3 / 5')
  act(() => requestDocumentPage('document-1', requested))
  expect(host.textContent).toContain(`${shown} / 5`)
})

// Video Support Test Plan §4.2.1 / §4.2.3 / §4.2.5 (REQ-003, REQ-005, REQ-007).
describe('DocumentPanel media branch (Video Support)', () => {
  async function loadVideo(options: { videoWidth?: number } = {}) {
    const { stubMediaElement } = await import('../media/mediaElementStub')
    const video = host.querySelector('video')!
    const media = stubMediaElement(video, { duration: 6, videoWidth: options.videoWidth })
    act(() => media.loaded())
    return media
  }

  it('T-I-001 a video panel never calls fsReadBinary and renders MediaViewer with a cooperate-media: src', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await flush()
    expect(fsReadBinary).not.toHaveBeenCalled()
    expect(host.querySelector('video')?.getAttribute('src')).toBe(`cooperate-media://media/ws-1?p=${encodeURIComponent('/workspace/rec/colors.mp4')}`)
  })

  it('T-I-001 an audio panel and an untyped media record also skip the byte read', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/tone.m4a', 'audio')], selectedWorkspaceId: 'ws-1' })
    mount()
    await flush()
    expect(host.querySelector('audio')).not.toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/clip.webm')], selectedWorkspaceId: 'ws-1' })
    mount()
    await flush()
    expect(host.querySelector('video')).not.toBeNull()
    expect(fsReadBinary).not.toHaveBeenCalled()
  })

  it('T-I-002 a PNG panel still reads its bytes', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/photo.png', 'image')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer)
    mount()
    await flush()
    expect(fsReadBinary).toHaveBeenCalledWith('/workspace/docs/photo.png', 'ws-1')
    expect(host.querySelector('video')).toBeNull()
  })

  it('T-I-011 a playable video title strip shows Capture frame, Captions and the caret in one view group', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    expect(host.querySelector('[data-panel-header]')).toBeNull()
    const view = host.querySelector('[data-title-controls]')!
    const groups = view.querySelectorAll('[role="group"]')
    expect(groups).toHaveLength(1)
    const group = groups[0] as HTMLElement
    expect(group.className).toContain('h-[22px]')
    expect(group.className).toContain('border-subtle')
    expect(group.className).toContain('bg-surface-2')
    const children = [...group.children]
    expect(children).toHaveLength(4)
    const capture = group.querySelector('[data-media-capture]')!
    const captions = group.querySelector('[data-media-captions]') as HTMLElement
    const caret = group.querySelector('[data-media-captions-menu]')!
    expect(capture.getAttribute('aria-label')).toBe('Capture frame')
    // Checkpoint A: no transcript yet, so captions are off and dimmed.
    expect(captions.getAttribute('aria-pressed')).toBe('false')
    expect(captions.getAttribute('aria-label')).toBe('Show captions')
    expect(captions.style.opacity).toBe('0.55')
    expect(caret.getAttribute('aria-haspopup')).toBe('menu')
    expect(caret.getAttribute('aria-label')).toBe('Captions menu')
    // Build Spec C-2: keyboard focus shows a 2px ring in the agent colour.
    for (const button of group.querySelectorAll('button')) {
      expect(button.className).toStrictEqual(expect.stringContaining('focus-visible:outline-2'))
      expect(button.className).toStrictEqual(expect.stringContaining('focus-visible:outline-agent'))
    }
  })

  it('T-I-012 audio and can\'t-play headers show no media controls', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/tone.m4a', 'audio')], selectedWorkspaceId: 'ws-1' })
    mount()
    const { stubMediaElement } = await import('../media/mediaElementStub')
    act(() => stubMediaElement(host.querySelector('audio')!, { duration: 4 }).loaded())
    expect(host.querySelector('[data-media-controls]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)

    useAppStore.setState({ workspaces: [workspace('/workspace/rec/nopicture.mov', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo({ videoWidth: 0 })
    expect(host.textContent).toContain("This video's format can't be played in")
    expect(host.querySelector('[data-media-controls]')).toBeNull()
  })

  it('T-I-012 in a narrow header the group keeps its size while the identity truncates', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    const group = host.querySelector('[data-media-controls]')!
    expect(group.className).toContain('shrink-0')
  })

  it('T-I-006 can\'t-play offers file-manager reveal for a local file but not for a runtime locator', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    const { stubMediaElement } = await import('../media/mediaElementStub')
    for (const [filePath, expected] of [['/workspace/rec/old.mp4', true], ['cooperate-runtime://srv-1/home/me/old.mp4', false]] as const) {
      useAppStore.setState({ workspaces: [workspace(filePath, 'video')], selectedWorkspaceId: 'ws-1' })
      mount()
      act(() => stubMediaElement(host.querySelector('video')!, { duration: 6 }).fail(4))
      await flush()
      const finder = [...host.querySelectorAll('button')].find(b => b.textContent === fileManagerLabel(t))
      expect(Boolean(finder), filePath).toBe(expected)
      if (finder) {
        act(() => finder.click())
        expect(shellShowInFolder).toHaveBeenCalledWith(filePath, 'ws-1')
      }
      act(() => root.unmount())
      root = createRoot(host)
    }
    vi.unstubAllGlobals()
  })

  // Video Support Test Plan §4.4.2 (REQ-009), §4.3.4 (REQ-015): captions in the panel.
  const VTT = 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nSam: red\n\n00:00:02.000 --> 00:00:04.000\nDana: green\n\n00:00:04.000 --> 00:00:06.000\nSam: blue\n'
  function withFiles(files: Record<string, string>, extra: Record<string, unknown> = {}) {
    Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, {
      fsReadDir: vi.fn(async (dir: string) => Object.keys(files).filter(p => p.slice(0, p.lastIndexOf('/')) === dir).map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), path: p, isDirectory: false }))),
      fsReadFile: vi.fn(async (path: string) => { if (path in files) return files[path]; throw new Error('ENOENT') }),
      fsStat: vi.fn(async (path: string) => ({ isFile: path in files, isDirectory: false })),
      ...extra,
    })
  }
  async function settle() {
    for (let i = 0; i < 6; i++) await flush()
  }
  const strip = () => host.querySelector('[data-caption-strip]')
  const captionsButton = () => host.querySelector('[data-media-captions]') as HTMLButtonElement

  it('T-I-016 a usable transcript shows captions by default; the Captions button hides them and saves captionsOn', async () => {
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/rec/colors.vtt': VTT })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    await settle()
    expect(strip()).not.toBeNull()
    expect(captionsButton().getAttribute('aria-pressed')).toBe('true')
    expect(captionsButton().style.color).toBe('rgb(var(--agent-rgb))')
    // The strip sits after the stage, outside the video's box (INV-04).
    expect(host.querySelector('[data-media-stage]')!.nextElementSibling).toBe(strip())
    act(() => captionsButton().click())
    expect(useAppStore.getState().workspaces[0].panels['document-1'].captionsOn).toBe(false)
    expect(strip()).toBeNull()
    expect(captionsButton().getAttribute('aria-pressed')).toBe('false')
    expect(captionsButton().style.opacity).toBe('1')
    act(() => captionsButton().click())
    expect(useAppStore.getState().workspaces[0].panels['document-1'].captionsOn).toBe(true)
    expect(strip()).not.toBeNull()
  })

  it('T-I-016 with no usable transcript there is no strip; the Captions button is dimmed and opens the captions menu', async () => {
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/rec/other.mp4': '', '/workspace/rec/notes.vtt': VTT })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    await settle()
    expect(strip()).toBeNull()
    expect(captionsButton().style.opacity).toBe('0.55')
    act(() => captionsButton().click())
    const menu = document.body.querySelector('[role="menu"]')!
    expect(menu.textContent).toContain('No transcript found')
    expect(useAppStore.getState().workspaces[0].panels['document-1'].captionsOn).toBeUndefined()
  })

  it('T-I-016 a sparse transcript shows no strip; audio never shows one', async () => {
    const sparse = 'Sam  00:00:00\na\nDana  00:02:00\nb\nSam  00:04:00\nc\nDana  00:05:50\nd'
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/rec/colors.txt': sparse })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    const { stubMediaElement } = await import('../media/mediaElementStub')
    act(() => stubMediaElement(host.querySelector('video')!, { duration: 360 }).loaded())
    await settle()
    expect(strip()).toBeNull()
    expect(captionsButton().style.opacity).toBe('0.55')
    act(() => root.unmount())
    root = createRoot(host)
    withFiles({ '/workspace/rec/tone.m4a': '', '/workspace/rec/tone.vtt': VTT })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/tone.m4a', 'audio')], selectedWorkspaceId: 'ws-1' })
    mount()
    act(() => stubMediaElement(host.querySelector('audio')!, { duration: 6 }).loaded())
    await settle()
    expect(strip()).toBeNull()
  })

  it('T-I-013 Choose transcript… makes the picked file the choice and turns captions on; an unusable pick shows why and changes nothing', async () => {
    const { useTransientNoticeStore } = await import('../ui/transientNoticeStore')
    const openTranscriptDialog = vi.fn(async () => '/workspace/notes/mine.vtt')
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/notes/mine.vtt': VTT, '/workspace/notes/summary.md': 'just words' }, { openTranscriptDialog })
    const ws = workspace('/workspace/rec/colors.mp4', 'video')
    ws.panels['document-1'].captionsOn = false
    useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    await settle()
    const openMenu = () => act(() => (host.querySelector('[data-media-captions-menu]') as HTMLButtonElement).click())
    openMenu()
    act(() => (document.body.querySelector('[data-choose-transcript]') as HTMLButtonElement).click())
    await settle()
    expect(openTranscriptDialog).toHaveBeenCalledWith('ws-1', '/workspace/rec')
    expect(useAppStore.getState().workspaces[0].mediaTranscripts).toStrictEqual({ '/workspace/rec/colors.mp4': '/workspace/notes/mine.vtt' })
    expect(useAppStore.getState().workspaces[0].panels['document-1'].captionsOn).toBe(true)
    expect(strip()).not.toBeNull()
    openMenu()
    expect(document.body.querySelector('[data-transcript-name]')!.textContent).toBe('mine.vtt')
    expect(document.body.querySelector('[data-automatic-transcript]')).not.toBeNull()
    openTranscriptDialog.mockResolvedValueOnce('/workspace/notes/summary.md')
    act(() => (document.body.querySelector('[data-choose-transcript]') as HTMLButtonElement).click())
    await settle()
    expect(useAppStore.getState().workspaces[0].mediaTranscripts).toStrictEqual({ '/workspace/rec/colors.mp4': '/workspace/notes/mine.vtt' })
    expect(useTransientNoticeStore.getState().notice).toStrictEqual(expect.objectContaining({ state: 'warning', text: "Can't use that transcript. It has no timestamps a transcript would have." }))
  })

  // Video Support Test Plan §4.7 (REQ-029 AC2).
  it('T-I-030 the moment reader registers on mount with the live time, playing state and transcript, and unregisters on unmount', async () => {
    const { mediaMomentReaders } = await import('../context/readers')
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/rec/colors.vtt': VTT })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    const media = await loadVideo()
    await settle()
    expect(mediaMomentReaders.has('document-1')).toBe(true)
    act(() => { media.element.currentTime = 2.5 })
    await act(async () => { await media.element.play() })
    expect(mediaMomentReaders.read('document-1')).toStrictEqual(expect.objectContaining({
      media: 'video', time: 2.5, playing: true, duration: 6,
      transcript: expect.objectContaining({ path: '/workspace/rec/colors.vtt', relativePath: 'rec/colors.vtt', format: 'vtt' }),
    }))
    act(() => root.unmount())
    root = createRoot(host)
    expect(mediaMomentReaders.has('document-1')).toBe(false)
  })

  it('T-I-030 with files beside the video that were all refused, the reader says the transcript is unusable', async () => {
    const { mediaMomentReaders } = await import('../context/readers')
    withFiles({ '/workspace/rec/colors.mp4': '', '/workspace/rec/notes.md': 'just a summary' })
    useAppStore.setState({ workspaces: [workspace('/workspace/rec/colors.mp4', 'video')], selectedWorkspaceId: 'ws-1' })
    mount()
    await loadVideo()
    await settle()
    expect(mediaMomentReaders.read('document-1')).toStrictEqual(expect.objectContaining({ transcript: null, transcriptStatus: 'unusable' }))
  })
})

// PPTX Presentations Test Plan §4.4 (REQ-015 reload button, REQ-016 reloader).
describe('DocumentPanel reload (PPTX Presentations REQ-015 / REQ-016)', () => {
  const PNG = () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1]).buffer
  const DOCX = () => new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode('....word/document.xml')]).buffer
  /** '%PDF-N': a PDF whose mocked document has N pages. */
  const pdfBytes = (pages: number) => new TextEncoder().encode(`%PDF-${pages}`).buffer
  const reloadButton = () => host.querySelector<HTMLButtonElement>('button[data-document-reload]')
  const pages = () => host.querySelector('[aria-label="PDF pages"]')?.textContent

  function mockPdf() {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => ({
      promise: Promise.resolve({ numPages: data[5] - 48, getPage: vi.fn(async () => ({ getViewport: () => ({ width: 200, height: 200 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }),
      destroy: vi.fn(async () => {}),
    }))
  }
  async function click(button: HTMLButtonElement) {
    await act(async () => { button.click() })
    await flush(); await flush()
  }

  it('T-I-024 keeps non-PDF view controls in title chrome and PDF controls in the floating overlay', async () => {
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/photo.png', 'image')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)
    mount()
    await flush()
    expect(host.querySelector('[data-title-controls] [data-document-reload]')).not.toBeNull()
    expect(host.querySelector('[data-panel-header], [data-pdf-controls-overlay]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/manual.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    mockPdf()
    fsReadBinary.mockResolvedValue(pdfBytes(2))
    mount()
    await flush()
    expect(host.querySelector('[data-title-controls]')).toBeNull()
    expect(host.querySelector('[data-pdf-controls-overlay] [data-document-reload]')).not.toBeNull()
  })

  it('T-I-002 PDF, Word and image headers show a Reload button; for a PDF it comes after the zoom group', async () => {
    mockPdf()
    useAppStore.setState({ workspaces: [workspace('/workspace/docs/file.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount()
    await flush(); await flush()
    const button = reloadButton()!
    expect(button.getAttribute('aria-label')).toBe('Reload')
    expect(button.disabled).toBe(false)
    const zoom = host.querySelector('[aria-label="PDF zoom"]')!
    expect(zoom.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button.closest('[data-pdf-controls-overlay]')).not.toBeNull()

    for (const [path, type, bytes] of [['/workspace/memo.docx', 'docx', DOCX()], ['/workspace/photo.png', 'image', PNG()]] as const) {
      act(() => root.unmount()); root = createRoot(host)
      useAppStore.setState({ workspaces: [workspace(path, type)], selectedWorkspaceId: 'ws-1' })
      fsReadBinary.mockResolvedValue(bytes)
      mount()
      await flush(); await flush()
      expect(reloadButton()?.getAttribute('aria-label')).toBe('Reload')
      expect(host.querySelector('[data-pdf-controls]')).toBeNull()
    }
  })

  it('T-I-002 video and audio headers have no Reload button', async () => {
    for (const [path, type] of [['/workspace/rec/colors.mp4', 'video'], ['/workspace/rec/tone.m4a', 'audio']] as const) {
      act(() => root.unmount()); root = createRoot(host)
      useAppStore.setState({ workspaces: [workspace(path, type)], selectedWorkspaceId: 'ws-1' })
      mount()
      await flush()
      expect(host.querySelector(type)).not.toBeNull()
      expect(host.querySelector('[data-document-reload]')).toBeNull()
      expect(host.querySelector('[aria-label="Reload"]')).toBeNull()
    }
  })

  it('T-I-003 a PDF on page 3 reloads the new bytes and stays on page 3; with only 2 pages now it shows page 2', async () => {
    mockPdf()
    useAppStore.setState({ workspaces: [workspace('/workspace/report.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount()
    await flush(); await flush()
    act(() => requestDocumentPage('document-1', 3))
    expect(pages()).toContain('3 / 5')

    fsReadBinary.mockResolvedValue(pdfBytes(6))
    await click(reloadButton()!)
    expect(fsReadBinary).toHaveBeenLastCalledWith('/workspace/report.pdf', 'ws-1')
    expect(new TextDecoder().decode(pdfMocks.getDocument.mock.lastCall![0].data)).toBe('%PDF-6')
    expect(pages()).toContain('3 / 6')

    fsReadBinary.mockResolvedValue(pdfBytes(2))
    await click(reloadButton()!)
    expect(pages()).toContain('2 / 2')
  })

  it('T-I-003 the registered reloader is reachable by panel id, moves to a given page, and unregisters on unmount', async () => {
    mockPdf()
    useAppStore.setState({ workspaces: [workspace('/workspace/report.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount()
    await flush(); await flush()
    const reads = fsReadBinary.mock.calls.length
    await act(async () => { await usePanelReloads.getState().reloads['document-1']!() })
    expect(fsReadBinary).toHaveBeenCalledTimes(reads + 1)
    const reload = documentReloaderFor('document-1')!
    expect(reload).toBeTypeOf('function')
    let ok: boolean | undefined
    await act(async () => { ok = await reload(4) })
    await flush(); await flush()
    expect(ok).toBe(true)
    expect(pages()).toContain('4 / 5')
    // A page past the end clamps to the last page.
    await act(async () => { await documentReloaderFor('document-1')!(9) })
    await flush(); await flush()
    expect(pages()).toContain('5 / 5')
    act(() => root.unmount()); root = createRoot(host)
    expect(documentReloaderFor('document-1')).toBeUndefined()
  })

  describe('T-I-004 scroll offset', () => {
    // jsdom has no layout: give every scroll container a fixed size and a
    // scroll position the browser would clamp to it.
    const layout = { scrollHeight: 1000, clientHeight: 200 }
    const positions = new WeakMap<Element, { top: number; left: number }>()
    const original = {
      scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!,
      scrollLeft: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')!,
      scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
      clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!,
    }
    const scrolls = (el: Element) => el.classList.contains('overflow-auto')
    let frames: FrameRequestCallback[] = []
    // An element that stops being a scroll container loses its offset, as in a browser.
    let lostScroll: Element[] = []
    let observer: MutationObserver

    beforeEach(() => {
      layout.scrollHeight = 1000; layout.clientHeight = 200; frames = []; lostScroll = []
      observer = new MutationObserver(records => {
        for (const record of records) {
          const el = record.target as Element
          if (!scrolls(el) && positions.has(el)) { positions.delete(el); lostScroll.push(el) }
        }
      })
      observer.observe(host, { attributes: true, attributeFilter: ['class'], subtree: true })
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
      const position = (el: Element) => { if (!positions.has(el)) positions.set(el, { top: 0, left: 0 }); return positions.get(el)! }
      Object.defineProperties(HTMLElement.prototype, {
        scrollTop: { configurable: true, get(this: Element) { return scrolls(this) ? position(this).top : original.scrollTop.get!.call(this) }, set(this: Element, v: number) { if (scrolls(this)) position(this).top = Math.max(0, Math.min(v, layout.scrollHeight - layout.clientHeight)) } },
        scrollLeft: { configurable: true, get(this: Element) { return scrolls(this) ? position(this).left : original.scrollLeft.get!.call(this) }, set(this: Element, v: number) { if (scrolls(this)) position(this).left = v } },
        scrollHeight: { configurable: true, get(this: Element) { return scrolls(this) ? layout.scrollHeight : original.scrollHeight.get!.call(this) } },
        clientHeight: { configurable: true, get(this: Element) { return scrolls(this) ? layout.clientHeight : original.clientHeight.get!.call(this) } },
      })
    })
    afterEach(() => {
      observer.disconnect()
      for (const key of ['scrollTop', 'scrollLeft', 'scrollHeight', 'clientHeight']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
    })

    const scroller = () => host.querySelector<HTMLElement>('.overflow-auto')!
    async function runFrames() {
      for (let i = 0; i < 70 && frames.length; i++) {
        const due = frames; frames = []
        await act(async () => { for (const cb of due) cb(0); await Promise.resolve() })
      }
    }

    it('T-I-004 a Word document keeps its scroll offset after a reload', async () => {
      useAppStore.setState({ workspaces: [workspace('/workspace/memo.docx', 'docx')], selectedWorkspaceId: 'ws-1' })
      fsReadBinary.mockResolvedValue(DOCX())
      mount()
      await flush(); await flush()
      expect(host.textContent).toContain('memo body')
      const before = scroller()
      before.scrollTop = 340; before.scrollLeft = 12
      await click(reloadButton()!)
      await runFrames()
      expect(host.textContent).toContain('memo body')
      // Word converted again: while it showed "Converting…" the container could
      // not scroll (back to 0), so the offset is the one put back afterwards.
      expect(lostScroll).toContain(before)
      expect(scroller().scrollTop).toBe(340)
      expect(scroller().scrollLeft).toBe(12)
    })

    it('T-I-004 an image keeps its scroll offset, clamped when the new content is shorter', async () => {
      useAppStore.setState({ workspaces: [workspace('/workspace/photo.png', 'image')], selectedWorkspaceId: 'ws-1' })
      fsReadBinary.mockResolvedValue(PNG())
      mount()
      await flush()
      scroller().scrollTop = 500
      await click(reloadButton()!)
      await runFrames()
      expect(scroller().scrollTop).toBe(500)

      layout.scrollHeight = 300 // the new image is shorter: at most 100 can scroll
      fsReadBinary.mockResolvedValue(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 2]).buffer)
      await click(reloadButton()!)
      await runFrames()
      expect(scroller().scrollTop).toBe(100)
      expect(host.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,iVBORwI=')
    })
  })

  it('T-I-005 a read failure on reload shows the failed state; the button is disabled while reloading; the panel keeps its id and title', async () => {
    mockPdf()
    useAppStore.setState({ workspaces: [workspace('/workspace/report.pdf', 'pdf')], selectedWorkspaceId: 'ws-1' })
    fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount()
    await flush(); await flush()

    let fail!: (error: Error) => void
    fsReadBinary.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    await act(async () => { reloadButton()!.click() })
    expect(reloadButton()!.disabled).toBe(true)
    // The old page stays on screen until the read settles.
    expect(pages()).toContain('1 / 5')
    await act(async () => { fail(new Error('File was deleted')); await Promise.resolve() })
    await flush()
    expect(host.textContent).toContain('File was deleted')
    expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === fileManagerLabel(t))).toBe(true)
    expect(host.querySelector('[data-pdf-viewer]')).toBeNull()
    expect(reloadButton()!.disabled).toBe(false)
    const panel = useAppStore.getState().workspaces[0].panels['document-1']
    expect([panel.id, panel.title, panel.filePath]).toStrictEqual(['document-1', 'Document', '/workspace/report.pdf'])

    // A failed reload through the host method reports false; a later good read recovers.
    fsReadBinary.mockRejectedValueOnce(new Error('still gone'))
    let ok: boolean | undefined
    await act(async () => { ok = await documentReloaderFor('document-1')!() })
    expect(ok).toBe(false)
    fsReadBinary.mockResolvedValue(pdfBytes(3))
    await click(reloadButton()!)
    expect(pages()).toContain('/ 3')
  })
})

describe('DocumentPanel thumbnails strip (PDF Thumbnails, Test Plan §4.1)', () => {
  /** '%PDF-N': a PDF whose mocked document has N landscape pages. */
  const pdfBytes = (pages: number) => new TextEncoder().encode(`%PDF-${pages}`).buffer
  let uiStateSet: ReturnType<typeof vi.fn>
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-pdf-controls] [data-pdf-thumbnails-toggle]')
  const strip = () => host.querySelector<HTMLElement>('[role="listbox"][aria-label="Page thumbnails"]')
  const pages = () => host.querySelector('[aria-label="PDF pages"]')?.textContent
  const panelRecord = (id = 'document-1') => useAppStore.getState().workspaces[0].panels[id]
  const settle = async () => { await flush(); await flush(); await flush() }

  function mockPdf(fail = false) {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => ({
      promise: fail ? Promise.reject(new Error('bad pdf')) : Promise.resolve({ numPages: data[5] - 48, getPage: vi.fn(async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 320 * scale, height: 180 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }),
      destroy: vi.fn(async () => {}),
    }))
  }
  function seed(extra: Partial<PanelState> = {}, others: Record<string, PanelState> = {}) {
    const ws = workspace('/workspace/docs/deck.pdf', 'pdf')
    Object.assign(ws.panels['document-1'], extra)
    Object.assign(ws.panels, others)
    useAppStore.setState({ workspaces: [ws], selectedWorkspaceId: 'ws-1' })
  }
  beforeEach(() => {
    uiStateSet = vi.fn(async () => {})
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.uiStateSet = uiStateSet
    useUIStateStore.setState({ pdfThumbnailsLast: DEFAULT_UI_STATE.pdfThumbnailsLast })
  })

  it('T-I-009 the "Page thumbnails" group comes before "PDF pages"; pressed state, names and app tooltips swap; click and Space / Enter toggle', async () => {
    mockPdf(); seed(); fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount(); await settle()
    const controls = host.querySelector('[data-pdf-controls]')!
    expect([...controls.children].map(c => c.getAttribute('aria-label'))).toStrictEqual(['Page thumbnails', 'PDF pages', 'PDF zoom'])
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true')
    expect(toggle()!.getAttribute('aria-label')).toBe('Hide page thumbnails')
    expect(toggle()!.hasAttribute('title')).toBe(false)
    expect(strip()).not.toBeNull()
    // Tooltips are the app Tooltip, shown after its 250 ms delay on focus or hover.
    await act(async () => { toggle()!.focus(); await new Promise(r => setTimeout(r, 300)) })
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('Hide page thumbnails')
    await act(async () => { toggle()!.click() })
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false')
    expect(toggle()!.getAttribute('aria-label')).toBe('Show page thumbnails')
    expect(strip()).toBeNull()
    expect(panelRecord().pdfThumbnails).toBe('hidden')
    await act(async () => { toggle()!.blur(); toggle()!.focus(); await new Promise(r => setTimeout(r, 300)) })
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('Show page thumbnails')
    // A native <button> (Space and Enter are the browser's; e2e T-E-001 presses them in the app).
    expect(toggle()!.tagName).toBe('BUTTON')
    expect(controls.querySelector('[aria-label="Page thumbnails"]')!.getAttribute('role')).toBe('group')
  })

  it('T-I-010 no thumbnails group while the PDF loads or after it fails to open', async () => {
    seed(); fsReadBinary.mockResolvedValue(pdfBytes(5))
    pdfMocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy: vi.fn(async () => {}) })
    mount(); await settle()
    expect(host.querySelector('[aria-label="PDF pages"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Page thumbnails"]')).toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    mockPdf(true)
    mount(); await settle()
    expect(host.textContent).toContain('bad pdf')
    expect(host.querySelector('[aria-label="Page thumbnails"]')).toBeNull()
  })

  it('T-I-011 keys in the strip never reach the viewer; arrows in the page area still turn the page', async () => {
    mockPdf(); seed(); fsReadBinary.mockResolvedValue(pdfBytes(5))
    mount(); await settle()
    await act(async () => { strip()!.focus(); strip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    expect(pages()).toContain('2 / 5')
    await act(async () => { strip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(pages()).toContain('2 / 5')
    const viewer = host.querySelector<HTMLElement>('[data-pdf-viewer]')!
    await act(async () => { viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(pages()).toContain('3 / 5')
    expect(strip()!.querySelector('[aria-current="page"]')!.getAttribute('aria-label')).toBe('Page 3')
  })

  it('T-I-012 showing and hiding the strip keeps the measured page area, which re-fits the page', async () => {
    mockPdf(); seed(); fsReadBinary.mockResolvedValue(pdfBytes(3))
    mount(); await settle()
    const viewer = host.querySelector<HTMLElement>('[data-pdf-viewer]')!
    Object.defineProperties(viewer, { clientWidth: { configurable: true, value: 672 }, clientHeight: { configurable: true, value: 2000 } })
    await act(async () => { resize() }); await settle()
    expect(host.querySelector<HTMLCanvasElement>('[data-pdf-viewer] canvas')!.style.width).toBe('640px')
    await act(async () => { toggle()!.click() })
    // The same page area element, so its observer keeps measuring it.
    expect(host.querySelector('[data-pdf-viewer]')).toBe(viewer)
    Object.defineProperty(viewer, 'clientWidth', { configurable: true, value: 841 })
    await act(async () => { resize() }); await settle()
    expect(host.querySelector<HTMLCanvasElement>('[data-pdf-viewer] canvas')!.style.width).toBe('809px')
    await act(async () => { toggle()!.click() })
    expect(host.querySelector('[data-pdf-viewer]')).toBe(viewer)
  })

  it('T-I-015 a narrow body steps the strip aside with the toggle still pressed; widening brings it back at its saved width', async () => {
    mockPdf(); seed({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 140 }); fsReadBinary.mockResolvedValue(pdfBytes(3))
    mount(); await settle()
    const body = host.querySelector<HTMLElement>('[data-pdf-viewer]')!.parentElement!
    Object.defineProperty(body, 'clientWidth', { configurable: true, value: 400 })
    await act(async () => { resize() })
    expect(strip()).toBeNull()
    expect(host.querySelector('[role="separator"]')).toBeNull()
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true')
    expect(panelRecord().pdfThumbnails).toBe('docked')
    Object.defineProperty(body, 'clientWidth', { configurable: true, value: 560 })
    await act(async () => { resize() })
    expect(host.querySelector<HTMLElement>('[data-pdf-strip]')!.style.width).toBe('140px')
    // A saved width over the maximum draws at the maximum and stays saved.
    act(() => useAppStore.getState().setPanelPdfThumbnails('ws-1', 'document-1', { pdfThumbnailsWidth: 500 }))
    expect(host.querySelector<HTMLElement>('[data-pdf-strip]')!.style.width).toBe(`${560 - 1 - 320 - 32}px`)
    expect(panelRecord().pdfThumbnailsWidth).toBe(500)
    // Narrow again, then the toggle hides it as usual.
    Object.defineProperty(body, 'clientWidth', { configurable: true, value: 400 })
    await act(async () => { resize() })
    await act(async () => { toggle()!.click() })
    expect(panelRecord().pdfThumbnails).toBe('hidden')
  })

  it('T-I-016 an undefined panel takes the last choice on its first load; restored panels keep theirs; reloads and failed loads write nothing; changes write the last choice', async () => {
    const other = { id: 'document-2', type: 'document', title: 'Other', filePath: '/workspace/other.pdf', documentType: 'pdf', pdfThumbnails: 'docked', pdfThumbnailsWidth: 300 } as PanelState
    mockPdf(); seed({}, { 'document-2': other }); fsReadBinary.mockResolvedValue(pdfBytes(3))
    useUIStateStore.setState({ pdfThumbnailsLast: { shown: false, width: 200 } })
    mount(); await settle()
    expect(panelRecord()).toMatchObject({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 200 })
    expect(strip()).toBeNull()
    expect(panelRecord('document-2')).toMatchObject({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 300 })
    // A reload is not a first load: a changed last choice is not re-applied.
    useUIStateStore.setState({ pdfThumbnailsLast: { shown: true, width: 250 } })
    await act(async () => { await documentReloaderFor('document-1')!() }); await settle()
    expect(panelRecord()).toMatchObject({ pdfThumbnails: 'hidden', pdfThumbnailsWidth: 200 })
    // Showing the strip writes the last choice; the other panel is unchanged.
    await act(async () => { toggle()!.click() })
    expect(uiStateSet).toHaveBeenLastCalledWith('pdfThumbnailsLast', { shown: true, width: 200 })
    expect(panelRecord('document-2')).toMatchObject({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 300 })
    act(() => root.unmount()); root = createRoot(host)

    // A restored panel keeps its own value.
    seed({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 240 })
    useUIStateStore.setState({ pdfThumbnailsLast: { shown: false, width: 120 } })
    mount(); await settle()
    expect(panelRecord()).toMatchObject({ pdfThumbnails: 'docked', pdfThumbnailsWidth: 240 })
    act(() => root.unmount()); root = createRoot(host)

    // A PDF that fails to open gets nothing written.
    mockPdf(true); seed()
    uiStateSet.mockClear()
    mount(); await settle()
    expect(panelRecord().pdfThumbnails).toBeUndefined()
    expect(uiStateSet).not.toHaveBeenCalled()
  })

  it('T-I-031 a reload cancels the strip\'s renders before it destroys the old document', async () => {
    const order: string[] = []
    vi.stubGlobal('IntersectionObserver', class {
      callback: (entries: { target: Element; isIntersecting: boolean }[]) => void
      constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void) { this.callback = cb }
      observe(target: Element) { queueMicrotask(() => this.callback([{ target, isIntersecting: true }])) }
      disconnect() {}
    })
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 3, getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 320 * scale, height: 180 * scale }),
        // Thumbnail renders never finish on their own; the main page render does.
        render: ({ canvas }: { canvas: HTMLCanvasElement }) => canvas.closest('[data-pdf-viewer]')
          ? { promise: Promise.resolve(), cancel: vi.fn() }
          : { promise: new Promise(() => {}), cancel: () => { order.push('cancel thumbnail') } },
      })) }),
      destroy: vi.fn(async () => { order.push('destroy document') }),
    }))
    seed({ pdfThumbnails: 'docked' }); fsReadBinary.mockResolvedValue(pdfBytes(3))
    mount(); await settle()
    expect(strip()).not.toBeNull()
    await act(async () => { await documentReloaderFor('document-1')!() }); await settle()
    expect(order).toContain('destroy document')
    expect(order.indexOf('cancel thumbnail')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('cancel thumbnail')).toBeLessThan(order.indexOf('destroy document'))
  })

  it('T-I-033 a retry after a PDF fails hands pdf.js its own copy of the bytes each time, and recovers when they open', async () => {
    let attempt = 0
    const given: Uint8Array[] = []
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => {
      given.push(data)
      attempt++
      return {
        promise: attempt === 1 ? Promise.reject(new Error('bad pdf')) : Promise.resolve({ numPages: 3, getPage: vi.fn(async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 320 * scale, height: 180 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }),
        destroy: vi.fn(async () => {}),
      }
    })
    seed({ pdfThumbnails: 'docked' }); fsReadBinary.mockResolvedValue(pdfBytes(3))
    mount(); await settle()
    expect(host.textContent).toContain('bad pdf')
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Try Again')!
    await act(async () => { retry.click() }); await settle()
    expect(pages()).toContain('1 / 3')
    expect(given).toHaveLength(2)
    expect(given[0]).not.toBe(given[1])
    expect([...given[1]]).toStrictEqual([...given[0]])
  })

  it('T-I-035 Try Again reads the file again, so a PDF fixed on disk opens from its new bytes', async () => {
    const parsed: string[] = []
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => {
      const text = new TextDecoder().decode(data)
      parsed.push(text)
      return {
        promise: text === '%PDF-broken' ? Promise.reject(new Error('bad pdf')) : Promise.resolve({ numPages: 5, getPage: vi.fn(async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 320 * scale, height: 180 * scale }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) })) }),
        destroy: vi.fn(async () => {}),
      }
    })
    seed({ pdfThumbnails: 'hidden' })
    fsReadBinary.mockResolvedValueOnce(new TextEncoder().encode('%PDF-broken').buffer).mockResolvedValueOnce(pdfBytes(5))
    mount(); await settle()
    expect(host.textContent).toContain('bad pdf')
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Try Again')!
    await act(async () => { retry.click() }); await settle()
    expect(fsReadBinary).toHaveBeenCalledTimes(2)
    expect(parsed).toStrictEqual(['%PDF-broken', '%PDF-5'])
    expect(pages()).toContain('1 / 5')
  })

  it('T-I-036 Try Again when the file can no longer be read shows the failed-to-load state, not a crash', async () => {
    pdfMocks.getDocument.mockImplementation(() => ({ promise: Promise.reject(new Error('bad pdf')), destroy: vi.fn(async () => {}) }))
    seed({ pdfThumbnails: 'hidden' })
    fsReadBinary.mockResolvedValueOnce(pdfBytes(3)).mockRejectedValueOnce(new Error('ENOENT: no such file'))
    mount(); await settle()
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Try Again')!
    await act(async () => { retry.click() }); await settle()
    expect(fsReadBinary).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('That file or folder no longer exists.')
    expect(host.querySelector('[data-pdf-controls-overlay]')).not.toBeNull()
  })

  it('T-I-034 a document whose getPage throws (destroyed mid-reload) shows the render error instead of crashing the panel', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({ setTransform: vi.fn() } as unknown as CanvasRenderingContext2D)
    pdfMocks.getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 3, getPage: () => { throw new TypeError("Cannot read properties of null (reading 'sendWithPromise')") } }),
      destroy: vi.fn(async () => {}),
    }))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    seed({ pdfThumbnails: 'hidden' }); fsReadBinary.mockResolvedValue(pdfBytes(3))
    mount(); await settle()
    expect(host.textContent).toContain('sendWithPromise')
    expect(host.querySelector('[data-pdf-controls-overlay]')).not.toBeNull()
    expect(errors.mock.calls.some(call => String(call[0]).includes('The above error occurred'))).toBe(false)
    errors.mockRestore()
  })
})


describe('a document read before its window was shown', () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47]
  const image = () => atob(host.querySelector('img')!.getAttribute('src')!.split(',')[1]).length
  beforeEach(async () => {
    __resetReadAheadForTest()
    useAppStore.setState({ workspaces: [workspace('/workspace/a.png', 'image')], selectedWorkspaceId: 'ws-1' })
    ;(window.electronAPI as unknown as Record<string, unknown>).fsReadBinaryUpTo = async () => Uint8Array.from(PNG).buffer
    await readFileAhead('document-1', '/workspace/a.png', 'ws-1', 'bytes', () => true)
  })

  it('is shown at once, and corrected if the file changed', async () => {
    let answer!: (bytes: ArrayBuffer) => void
    fsReadBinary.mockReturnValue(new Promise(resolve => { answer = resolve }))
    mount(); await flush()
    expect(image()).toBe(4)
    answer(Uint8Array.from([...PNG, 1]).buffer); await flush()
    expect(image()).toBe(5)
  })

  it('gives way to the error when the file can no longer be read', async () => {
    fsReadBinary.mockRejectedValue(new Error('Permission denied'))
    mount(); await flush(); await flush()
    expect(host.querySelector('img')).toBeNull()
    expect(host.textContent).toContain('Permission denied')
  })
})
