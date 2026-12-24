// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

vi.mock('../fs/filePanelLookup', () => ({ findFilePanel: vi.fn() }))
vi.mock('../workspace/panelReveal', () => ({ revealPanel: vi.fn() }))
vi.mock('../../workspaceSearch/pinnedPlacement', () => ({ searchHitPlacement: vi.fn() }))

import { openMarkdownLinkTarget, type OpenLinkDependencies } from './openMarkdownLink'

type Kind = 'file' | 'dir'

function deps(files: Record<string, Kind>, openPanels: Record<string, string> = {}) {
  const calls = {
    stat: vi.fn(async (path: string) => {
      const kind = files[path]
      return kind ? { isFile: kind === 'file', isDirectory: kind === 'dir' } : null
    }),
    findOpenPanel: vi.fn((_ws: string, path: string) => openPanels[path]),
    revealPanel: vi.fn(async () => true),
    openPanel: vi.fn(() => 'new-panel'),
    placement: vi.fn(() => ({ target: 'canvas', canvasPanelId: 'canvas-1' }) as const),
    openInOwnApp: vi.fn(async () => undefined),
    revealFolder: vi.fn(),
    requestJump: vi.fn(),
    revealLineOnLoad: vi.fn(),
  }
  return calls as typeof calls & OpenLinkDependencies
}

describe('openMarkdownLinkTarget — outside the workspace', () => {
  // `outside` is what main would allow for the click: readable only once allowed.
  function outsideDeps(outside: Record<string, Kind | 'none'>) {
    const allowed = new Set<string>()
    const d = deps({})
    d.stat.mockImplementation(async (path: string) => {
      const kind = allowed.has(path) ? outside[path] : undefined
      return kind === 'file' || kind === 'dir' ? { isFile: kind === 'file', isDirectory: kind === 'dir' } : null
    })
    const allowClicked = vi.fn(async (path: string) => {
      const kind = outside[path]
      if (kind === 'file') { allowed.add(path); return { locator: path } }
      return kind === 'dir' ? 'folder' as const : 'none' as const
    })
    return Object.assign(d, { allowClicked })
  }

  it('T-U-026 a file outside the workspace is allowed by the click, then opens like any other', async () => {
    const d = outsideDeps({ '/Volumes/Sites/ideas/theme.md': 'file' })
    await expect(openMarkdownLinkTarget('ws', ['/r/Volumes/Sites/ideas/theme.md', '/Volumes/Sites/ideas/theme.md'], { heading: 'scope' }, d, 'board')).resolves.toBe('opened')
    expect(d.allowClicked.mock.calls).toStrictEqual([['/r/Volumes/Sites/ideas/theme.md', 'ws'], ['/Volumes/Sites/ideas/theme.md', 'ws']])
    expect(d.openPanel).toHaveBeenCalledWith('ws', '/Volumes/Sites/ideas/theme.md', undefined, expect.anything(), undefined, { markdownPreview: true })
    expect(d.requestJump).toHaveBeenCalledWith('new-panel', { heading: 'scope' })
  })

  it('T-U-026 a folder outside the workspace is left to the system file manager, not Files', async () => {
    const d = outsideDeps({ '/Volumes/Sites/ideas': 'dir' })
    await expect(openMarkdownLinkTarget('ws', ['/Volumes/Sites/ideas'], undefined, d)).resolves.toBe('opened')
    expect(d.revealFolder).not.toHaveBeenCalled()
    expect(d.openPanel).not.toHaveBeenCalled()
  })

  it('T-U-026 reads and opens the granted path when it differs from the link', async () => {
    const alias = '/Volumes/Shortcut/theme.md'
    const locator = '/Volumes/Sites/ideas/theme.md'
    const d = deps({ [locator]: 'file' })
    d.allowClicked = vi.fn(async () => ({ locator }))

    await expect(openMarkdownLinkTarget('ws', [alias], undefined, d)).resolves.toBe('opened')
    expect(d.stat.mock.calls).toStrictEqual([[alias, 'ws'], [locator, 'ws']])
    expect(d.openPanel).toHaveBeenCalledWith('ws', locator, undefined, expect.anything(), undefined, { markdownPreview: true })
  })

  it('T-U-026 nothing there, or nothing allowed, is still missing', async () => {
    const d = outsideDeps({ '/Volumes/Sites/gone.md': 'none' })
    await expect(openMarkdownLinkTarget('ws', ['/Volumes/Sites/gone.md'], undefined, d)).resolves.toBe('missing')
    expect(d.openPanel).not.toHaveBeenCalled()
  })
})

describe('openMarkdownLinkTarget', () => {
  it('opens a Markdown file in preview and asks it to jump to the heading', async () => {
    const d = deps({ '/r/docs/spec.md': 'file' })
    await expect(openMarkdownLinkTarget('ws', ['/r/docs/spec.md'], { heading: 'scope' }, d)).resolves.toBe('opened')
    expect(d.openPanel).toHaveBeenCalledWith('ws', '/r/docs/spec.md', undefined, { target: 'canvas', canvasPanelId: 'canvas-1' }, undefined, { markdownPreview: true })
    expect(d.requestJump).toHaveBeenCalledWith('new-panel', { heading: 'scope' })
  })

  it('opens other text files in the editor at a line, once the file has loaded', async () => {
    const d = deps({ '/r/src/app.ts': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/src/app.ts'], { line: 42 }, d)
    expect(d.openPanel).toHaveBeenCalledWith('ws', '/r/src/app.ts', undefined, expect.anything(), undefined, undefined)
    expect(d.revealLineOnLoad).toHaveBeenCalledWith('new-panel', 42)
    expect(d.requestJump).not.toHaveBeenCalled()
  })

  it('jumps an already open file to a line straight away', async () => {
    const d = deps({ '/r/src/app.ts': 'file' }, { '/r/src/app.ts': 'panel-3' })
    await openMarkdownLinkTarget('ws', ['/r/src/app.ts'], { line: 7 }, d)
    expect(d.requestJump).toHaveBeenCalledWith('panel-3', { line: 7 })
    expect(d.revealLineOnLoad).not.toHaveBeenCalled()
  })

  it('uses the first candidate that exists', async () => {
    const d = deps({ '/docs/spec.md': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/docs/spec.md', '/docs/spec.md'], undefined, d)
    expect(d.stat).toHaveBeenCalledTimes(2)
    expect(d.openPanel).toHaveBeenCalledWith('ws', '/docs/spec.md', undefined, expect.anything(), undefined, { markdownPreview: true })
  })

  it('brings an already open file into view instead of opening it twice', async () => {
    const d = deps({ '/r/notes.md': 'file' }, { '/r/notes.md': 'panel-7' })
    await openMarkdownLinkTarget('ws', ['/r/notes.md'], { heading: 'todo' }, d)
    expect(d.openPanel).not.toHaveBeenCalled()
    expect(d.revealPanel).toHaveBeenCalledWith('ws', 'panel-7')
    expect(d.requestJump).toHaveBeenCalledWith('panel-7', { heading: 'todo' })
  })

  it('T-U-022 asks for a placement beside the panel the link was clicked in', async () => {
    const d = deps({ '/r/src/app.ts': 'file', '/r/plan.pdf': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/src/app.ts'], undefined, d, 'preview-panel')
    await openMarkdownLinkTarget('ws', ['/r/plan.pdf'], undefined, d, 'preview-panel')
    expect(d.placement.mock.calls).toStrictEqual([['ws', 'editor', 'preview-panel'], ['ws', 'document', 'preview-panel']])
  })

  it('opens PDFs and Word files in the Document panel without a jump', async () => {
    const d = deps({ '/r/brief.docx': 'file', '/r/plan.pdf': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/brief.docx'], { heading: 'x' }, d)
    await openMarkdownLinkTarget('ws', ['/r/plan.pdf'], { line: 3 }, d)
    expect(d.placement).toHaveBeenCalledWith('ws', 'document', undefined)
    expect(d.openPanel).toHaveBeenCalledTimes(2)
    expect(d.requestJump).not.toHaveBeenCalled()
    expect(d.revealLineOnLoad).not.toHaveBeenCalled()
  })

  it('opens formats the app can’t show in their own app', async () => {
    const d = deps({ '/r/budget.xlsx': 'file', '/r/deck.PPTX': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/budget.xlsx'], undefined, d)
    await openMarkdownLinkTarget('ws', ['/r/deck.PPTX'], undefined, d)
    expect(d.openInOwnApp).toHaveBeenCalledWith('/r/budget.xlsx', 'ws')
    expect(d.openInOwnApp).toHaveBeenCalledWith('/r/deck.PPTX', 'ws')
    expect(d.openPanel).not.toHaveBeenCalled()
  })

  it('still counts as opened when the other app fails to launch', async () => {
    const d = deps({ '/r/budget.xlsx': 'file' })
    d.openInOwnApp.mockRejectedValueOnce(new Error('no handler'))
    await expect(openMarkdownLinkTarget('ws', ['/r/budget.xlsx'], undefined, d)).resolves.toBe('opened')
  })

  it('reveals a folder in Files', async () => {
    const d = deps({ '/r/docs/images': 'dir' })
    await expect(openMarkdownLinkTarget('ws', ['/r/docs/images'], undefined, d)).resolves.toBe('opened')
    expect(d.revealFolder).toHaveBeenCalledWith('/r/docs/images')
    expect(d.openPanel).not.toHaveBeenCalled()
  })

  it('opens in a new tab when there is no canvas', async () => {
    const d = deps({ '/r/a.md': 'file' })
    d.placement.mockReturnValueOnce(undefined as never)
    await openMarkdownLinkTarget('ws', ['/r/a.md'], undefined, d)
    expect(d.openPanel).toHaveBeenCalledWith('ws', '/r/a.md', undefined, { target: 'dock', zone: 'center' }, undefined, { markdownPreview: true })
  })

  it('reports a missing file and opens nothing', async () => {
    const d = deps({})
    await expect(openMarkdownLinkTarget('ws', ['/r/gone.md', '/gone.md'], { heading: 'x' }, d)).resolves.toBe('missing')
    expect(d.openPanel).not.toHaveBeenCalled()
    expect(d.requestJump).not.toHaveBeenCalled()
  })

  it('reports missing for an empty candidate list', async () => {
    await expect(openMarkdownLinkTarget('ws', [], undefined, deps({}))).resolves.toBe('missing')
  })
})

describe('openMarkdownLinkTarget — deck templates (PPTX Presentations REQ-013)', () => {
  it('T-U-070 a link to a .potx opens it in its own app, not a panel', async () => {
    const d = deps({ '/r/brand.potx': 'file', '/r/Brand.POTX': 'file' })
    await expect(openMarkdownLinkTarget('ws', ['/r/brand.potx'], undefined, d)).resolves.toBe('opened')
    await openMarkdownLinkTarget('ws', ['/r/Brand.POTX'], undefined, d)
    expect(d.openInOwnApp.mock.calls).toStrictEqual([['/r/brand.potx', 'ws'], ['/r/Brand.POTX', 'ws']])
    expect(d.openPanel).not.toHaveBeenCalled()
  })

  it('T-U-070 links to .xlsx and .doc still open in their own app', async () => {
    const d = deps({ '/r/book.xlsx': 'file', '/r/old.doc': 'file' })
    await openMarkdownLinkTarget('ws', ['/r/book.xlsx'], undefined, d)
    await openMarkdownLinkTarget('ws', ['/r/old.doc'], undefined, d)
    expect(d.openInOwnApp.mock.calls).toStrictEqual([['/r/book.xlsx', 'ws'], ['/r/old.doc', 'ws']])
    expect(d.openPanel).not.toHaveBeenCalled()
  })
})
