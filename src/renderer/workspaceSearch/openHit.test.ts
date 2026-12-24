// @vitest-environment jsdom
// Test Plan: pptx-presentations §4.3.1
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceSearchExtensionItem, WorkspaceSearchHit } from '../../shared/workspaceSearch'
import type { ExtensionOpenTarget } from '../../shared/extensionData'

vi.mock('../lib/fs/fileRouting', async (original) => ({ ...await original<typeof import('../lib/fs/fileRouting')>(), openFileAsPanel: vi.fn() }))
vi.mock('../lib/editor/editorReveal', () => ({ setPendingReveal: vi.fn() }))
const artifacts = vi.hoisted(() => ({ openArtifact: vi.fn(async () => 'viewer-panel') }))
vi.mock('../artifacts/openArtifact', () => ({ openArtifact: artifacts.openArtifact }))

import { openWorkspaceSearchHit, type OpenHitDependencies } from './openHit'
import { openSearchRecord, type OpenExtensionHitDependencies } from './openExtensionHit'
import { RankedResults } from './RankedResults'

function hit(path: string, section = 'document', line?: number): WorkspaceSearchHit {
  return { path, section, sectionLabel: section, snippet: 'match', ...(line ? { line } : {}) }
}

function dependencies() {
  const deps: OpenHitDependencies = {
    openFileAsPanel: vi.fn(() => 'panel-1'),
    setPendingReveal: vi.fn(),
    canvasPlacement: vi.fn((_workspaceId: string, type: 'document' | 'editor') => ({ target: 'canvas' as const, canvasPanelId: `canvas:${type}` })),
    revealFile: vi.fn(async () => undefined),
    openExternalFile: vi.fn(async () => undefined),
    dismiss: vi.fn(),
  }
  return deps
}

describe(openWorkspaceSearchHit, () => {
  it('opens PDFs at the hit page and DOCX/images at the top', async () => {
    const deps = dependencies()

    await openWorkspaceSearchHit(hit('/workspace/report.pdf', 'p7'), { workspaceId: 'ws', host: 'panel' }, deps)
    await openWorkspaceSearchHit(hit('/workspace/report.docx', 'h:intro'), { workspaceId: 'ws', host: 'panel' }, deps)
    await openWorkspaceSearchHit(hit('/workspace/diagram.png'), { workspaceId: 'ws', host: 'panel' }, deps)

    expect(deps.openFileAsPanel).toHaveBeenNthCalledWith(1, 'ws', '/workspace/report.pdf', undefined, { target: 'canvas', canvasPanelId: 'canvas:document' }, 7)
    expect(deps.openFileAsPanel).toHaveBeenNthCalledWith(2, 'ws', '/workspace/report.docx', undefined, { target: 'canvas', canvasPanelId: 'canvas:document' })
    expect(deps.openFileAsPanel).toHaveBeenNthCalledWith(3, 'ws', '/workspace/diagram.png', undefined, { target: 'canvas', canvasPanelId: 'canvas:document' })
    expect(deps.setPendingReveal).not.toHaveBeenCalled()
  })

  it('opens text/code in an editor and records its line reveal', async () => {
    const deps = dependencies()

    await openWorkspaceSearchHit(hit('/workspace/src/app.ts', 'document', 42), { workspaceId: 'ws', host: 'panel' }, deps)

    expect(deps.openFileAsPanel).toHaveBeenCalledWith('ws', '/workspace/src/app.ts', undefined, { target: 'canvas', canvasPanelId: 'canvas:editor' })
    expect(deps.setPendingReveal).toHaveBeenCalledWith('panel-1', { line: 42 })
  })

  it.each(['deck.pptx', 'book.xlsx', 'document.odt', 'archive.epub'])(
    'reveals and opens unsupported format %s through the OS boundary',
    async (name) => {
      const deps = dependencies()
      const path = `/workspace/${name}`

      await openWorkspaceSearchHit(hit(path), { workspaceId: 'ws', host: 'panel' }, deps)

      expect(deps.revealFile).toHaveBeenCalledWith(path, 'ws')
      expect(deps.openExternalFile).toHaveBeenCalledWith(path, 'ws')
      expect(deps.openFileAsPanel).not.toHaveBeenCalled()
    },
  )

  it.each(['notes.txt', 'app.ts', 'data.csv', 'index.html', 'brief.rtf'])(
    'opens known text/code format %s in Cate with a line reveal',
    async (name) => {
      const deps = dependencies()
      const path = `/workspace/${name}`

      await openWorkspaceSearchHit(hit(path, 'document', 6), { workspaceId: 'ws', host: 'panel' }, deps)

      expect(deps.openFileAsPanel).toHaveBeenCalledWith('ws', path, undefined, { target: 'canvas', canvasPanelId: 'canvas:editor' })
      expect(deps.setPendingReveal).toHaveBeenCalledWith('panel-1', { line: 6 })
      expect(deps.openExternalFile).not.toHaveBeenCalled()
    },
  )

  it('contains external no-handler failures at the boundary without an in-app fallback', async () => {
    const deps = dependencies()
    vi.mocked(deps.revealFile).mockRejectedValueOnce(new Error('finder unavailable'))
    vi.mocked(deps.openExternalFile).mockRejectedValueOnce(new Error('no application'))

    await expect(openWorkspaceSearchHit(
      hit('/workspace/deck.pptx'),
      { workspaceId: 'ws', host: 'overlay' },
      deps,
    )).resolves.toBeUndefined()

    expect(deps.revealFile).toHaveBeenCalledOnce()
    expect(deps.openExternalFile).toHaveBeenCalledOnce()
    expect(deps.openFileAsPanel).not.toHaveBeenCalled()
    expect(deps.dismiss).toHaveBeenCalledOnce()
  })

  it('the default and "Open on canvas" place a panel on the current canvas; "Open in new tab" and a missing canvas use the centre dock', async () => {
    const deps = dependencies()
    const pdf = hit('/workspace/report.pdf', 'p7')

    await openWorkspaceSearchHit(pdf, { workspaceId: 'ws', host: 'panel' }, deps)
    await openWorkspaceSearchHit(pdf, { workspaceId: 'ws', host: 'panel', target: 'canvas' }, deps)
    await openWorkspaceSearchHit(pdf, { workspaceId: 'ws', host: 'panel', target: 'tab' }, deps)
    vi.mocked(deps.canvasPlacement).mockReturnValueOnce(undefined)
    await openWorkspaceSearchHit(pdf, { workspaceId: 'ws', host: 'panel' }, deps)

    const placements = vi.mocked(deps.openFileAsPanel).mock.calls.map(call => call[3])
    expect(placements).toStrictEqual([
      { target: 'canvas', canvasPanelId: 'canvas:document' },
      { target: 'canvas', canvasPanelId: 'canvas:document' },
      { target: 'dock', zone: 'center' },
      { target: 'dock', zone: 'center' },
    ])
    // The tab keeps the routed target: still the hit's page.
    expect(vi.mocked(deps.openFileAsPanel).mock.calls[2][4]).toBe(7)
    expect(deps.canvasPlacement).toHaveBeenCalledTimes(3)
  })

  it('dismisses an overlay after opening, but preserves panels and Shift-open overlays', async () => {
    const overlay = dependencies()
    const panel = dependencies()
    const shifted = dependencies()

    await openWorkspaceSearchHit(hit('/workspace/a.txt', 'document', 2), { workspaceId: 'ws', host: 'overlay' }, overlay)
    await openWorkspaceSearchHit(hit('/workspace/a.txt', 'document', 2), { workspaceId: 'ws', host: 'panel' }, panel)
    await openWorkspaceSearchHit(hit('/workspace/a.txt', 'document', 2), { workspaceId: 'ws', host: 'overlay', preserveOverlay: true }, shifted)

    expect(overlay.dismiss).toHaveBeenCalledOnce()
    expect(panel.dismiss).not.toHaveBeenCalled()
    expect(shifted.dismiss).not.toHaveBeenCalled()
  })

  it('preserves a symlink-root runtime locator byte-for-byte through the open boundary', async () => {
    const deps = dependencies()
    const locator = 'cooperate-runtime://local/tmp/workspace-alias/docs/report.pdf'

    await openWorkspaceSearchHit(hit(locator, 'p3'), { workspaceId: 'alias-workspace', host: 'overlay' }, deps)

    expect(deps.openFileAsPanel).toHaveBeenCalledWith('alias-workspace', locator, undefined, { target: 'canvas', canvasPanelId: 'canvas:document' }, 3)
  })

  it('does not canonicalize or rewrite a local path under a symlinked workspace root', async () => {
    const deps = dependencies()
    const aliasedPath = '/tmp/cate-workspace-alias/docs/notes.md'

    await openWorkspaceSearchHit(hit(aliasedPath, 'document', 9), { workspaceId: 'alias-workspace', host: 'panel' }, deps)

    expect(deps.openFileAsPanel).toHaveBeenCalledWith('alias-workspace', aliasedPath, undefined, { target: 'canvas', canvasPanelId: 'canvas:editor' })
    expect(deps.setPendingReveal).toHaveBeenCalledWith('panel-1', { line: 9 })
  })
})

describe('openWorkspaceSearchHit — deck templates (PPTX Presentations REQ-013)', () => {
  it.each(['brand.potx', 'Brand.POTX'])('T-U-070 a %s hit opens in its own app, never in a panel', async (name) => {
    const deps = dependencies()
    const path = `/workspace/${name}`
    await openWorkspaceSearchHit(hit(path), { workspaceId: 'ws', host: 'panel' }, deps)
    expect(deps.openExternalFile).toHaveBeenCalledWith(path, 'ws')
    expect(deps.revealFile).toHaveBeenCalledWith(path, 'ws')
    expect(deps.openFileAsPanel).not.toHaveBeenCalled()
  })

  it('T-U-070 .xlsx still opens externally and .doc still opens in the editor', async () => {
    const deps = dependencies()
    await openWorkspaceSearchHit(hit('/workspace/book.xlsx'), { workspaceId: 'ws', host: 'panel' }, deps)
    expect(deps.openExternalFile).toHaveBeenCalledExactlyOnceWith('/workspace/book.xlsx', 'ws')
    await openWorkspaceSearchHit(hit('/workspace/old.doc', 'document', 3), { workspaceId: 'ws', host: 'panel' }, deps)
    expect(deps.openExternalFile).toHaveBeenCalledTimes(1)
    expect(deps.openFileAsPanel).toHaveBeenCalledExactlyOnceWith('ws', '/workspace/old.doc', undefined, { target: 'canvas', canvasPanelId: 'canvas:editor' })
  })
})

describe('an artifact result', () => {
  const artifactHit = (id = 'art_1a2b3c', label = 'Vendor comparison'): WorkspaceSearchHit => ({ path: '', section: '', sectionLabel: '', snippet: '', artifact: { id, label } })

  it('T-U-056 opens or focuses the viewer by the artifact’s id, and never as a file', async () => {
    artifacts.openArtifact.mockClear()
    const deps = dependencies()
    await expect(openWorkspaceSearchHit(artifactHit(), { workspaceId: 'ws', host: 'panel' }, deps)).resolves.toBeUndefined()
    expect(artifacts.openArtifact).toHaveBeenCalledExactlyOnceWith('ws', 'art_1a2b3c')
    expect(deps.openFileAsPanel).not.toHaveBeenCalled()
    expect(deps.revealFile).not.toHaveBeenCalled()
    expect(deps.openExternalFile).not.toHaveBeenCalled()
    expect(deps.setPendingReveal).not.toHaveBeenCalled()
    expect(deps.dismiss).not.toHaveBeenCalled()
  })

  it('T-U-056 from the overlay the search closes once the artifact is open, unless it is kept open', async () => {
    const deps = dependencies()
    await openWorkspaceSearchHit(artifactHit(), { workspaceId: 'ws', host: 'overlay' }, deps)
    expect(deps.dismiss).toHaveBeenCalledTimes(1)
    const kept = dependencies()
    await openWorkspaceSearchHit(artifactHit(), { workspaceId: 'ws', host: 'overlay', preserveOverlay: true }, kept)
    expect(kept.dismiss).not.toHaveBeenCalled()
  })

  it('T-U-056 an artifact deleted since the search is still opened by its id, with no notice in the search', async () => {
    // The opener does not ask whether the artifact exists; the viewer it opens says it was
    // deleted. That viewer is checked in the running app: T-E-025, "a result shown before the artifact was deleted".
    const openArtifact = vi.fn(async () => 'not-found-viewer')
    const deps = { ...dependencies(), openArtifact }
    await expect(openWorkspaceSearchHit(artifactHit('art_dead00', 'Gone'), { workspaceId: 'ws', host: 'overlay' }, deps)).resolves.toBeUndefined()
    expect(openArtifact).toHaveBeenCalledExactlyOnceWith('ws', 'art_dead00')
    expect(deps.dismiss).toHaveBeenCalledTimes(1)
  })

  it('T-U-056 "Open in new tab" and "Open on canvas" open the viewer the same way', async () => {
    artifacts.openArtifact.mockClear()
    await openWorkspaceSearchHit(artifactHit(), { workspaceId: 'ws', host: 'panel', target: 'tab' }, dependencies())
    await openWorkspaceSearchHit(artifactHit(), { workspaceId: 'ws', host: 'panel', target: 'canvas' }, dependencies())
    expect(artifacts.openArtifact.mock.calls).toStrictEqual([['ws', 'art_1a2b3c'], ['ws', 'art_1a2b3c']])
  })
})

describe('a record of an extension\'s item', () => {
  const recordHit = (overrides: Partial<WorkspaceSearchExtensionItem> = {}, snippet = 'Call Northwind about the renewal terms'): WorkspaceSearchHit => ({
    path: '/ws/.cooperate/extensions/sticky-board/vendor-renewal/records/note_aaaaaa.md', section: 'body', sectionLabel: 'note · Vendor renewal', snippet, score: 1, record: 'note_aaaaaa',
    item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', archived: false, folder: '.cooperate/extensions/sticky-board/vendor-renewal',
      recordKind: 'note', summary: 'Call Northwind about the renewal terms', part: 'body', extensionName: 'Sticky Board', icon: 'note', recordLabel: 'note', kindLabel: 'board', ...overrides },
  })
  const target: ExtensionOpenTarget = { item: { id: 'itm_aaaaaa', name: 'Vendor renewal', kind: 'board', extension: 'sticky-board' }, record: 'note_aaaaaa', extensionPanelId: 'main' }
  function recordDependencies(overrides: Partial<OpenExtensionHitDependencies> = {}): OpenExtensionHitDependencies {
    return {
      target: vi.fn(async () => target),
      findPanel: vi.fn(() => undefined),
      reveal: vi.fn(async () => true),
      create: vi.fn(() => 'new-panel'),
      landOn: vi.fn(async () => ({ ok: true })),
      canvasPlacement: vi.fn(() => ({ target: 'canvas' as const, canvasPanelId: 'canvas-1' })),
      ...overrides,
    }
  }
  function renderRows(hits: WorkspaceSearchHit[], query = 'northwind'): { host: HTMLDivElement; done: () => void } {
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.createElement('div'); document.body.appendChild(host)
    const root = createRoot(host)
    act(() => root.render(React.createElement(RankedResults, { hits, mode: 'ranked', query, state: 'results', maxDocuments: 20, canLoadMore: false, hasMoreCursor: false, loadingMore: false, onLoadMore: () => {}, onOpenHit: () => {} })))
    return { host, done: () => { act(() => root.unmount()); host.remove() } }
  }

  it('T-U-135 the row shows the extension\'s icon in the extension colour, the summary with the match marked, and "<record kind> · <item name>"', () => {
    const { host, done } = renderRows([recordHit()])
    const row = host.querySelector<HTMLElement>('[data-testid="search-document"]')!
    expect(row.getAttribute('data-item-kind')).toBe('record')
    expect(row.getAttribute('data-extension')).toBe('sticky-board')
    const icon = row.querySelector<HTMLElement>('[data-item-icon="extension"]')!
    expect(icon.getAttribute('data-extension-icon')).toBe('note')
    expect(icon.getAttribute('data-removed')).toBe('false')
    expect(icon.querySelector('svg')!.style.color).toBe('var(--panel-extension)')
    const summary = row.querySelector<HTMLElement>('.ws-filename')!
    expect(summary.textContent).toBe('Call Northwind about the renewal terms')
    expect([...summary.querySelectorAll('mark')].map(mark => mark.textContent)).toStrictEqual(['Northwind'])
    expect(row.querySelector('[data-record-location]')!.textContent).toBe('note · Vendor renewal')
    // The match is in the summary the row already shows: it is not repeated underneath.
    expect(row.querySelector('.ws-snippet')).toBeNull()
    done()
  })

  it('T-U-135 a match further down the record, or in a field, shows the matching text under the summary and names the field', () => {
    const body = renderRows([recordHit({}, 'They want a longer notice period from Northwind.')])
    expect(body.host.querySelector('.ws-filename')!.textContent).toBe('Call Northwind about the renewal terms')
    expect(body.host.querySelector('.ws-snippet')!.textContent).toBe('They want a longer notice period from Northwind.')
    // Its text matched: no label says so. With several matches the row counts them and each names its part.
    expect(body.host.querySelector('[data-match-part]')).toBeNull()
    body.done()
    const both = renderRows([recordHit({}, 'They want a longer notice period from Northwind.'), { ...recordHit({ part: 'tags' }, 'northwind'), section: 'field-tags' }])
    expect(both.host.querySelector('[data-match-part]')!.textContent).toBe('2 matches')
    expect(both.host.querySelector('[data-testid="search-section-hit"] .ws-chip')!.textContent).toBe('tags')
    both.done()
    const field = renderRows([{ ...recordHit({ recordKind: 'person', recordLabel: 'person', summary: 'Dana Ruiz', name: 'Northwind team', part: 'company' }, 'Northwind Traders'), section: 'field-company' }])
    expect(field.host.querySelector('[data-record-location]')!.textContent).toBe('person · Northwind team')
    expect(field.host.querySelector('.ws-snippet')!.textContent).toBe('Northwind Traders')
    expect(field.host.querySelector('[data-match-part]')!.textContent).toBe('company')
    field.done()
  })

  it('T-U-135 a removed extension\'s record has the generic icon, muted, under the extension\'s last name; an archived item\'s says so', () => {
    const { host, done } = renderRows([recordHit({ removed: true, icon: undefined, extensionName: 'Shopping Lists', archived: true })])
    const icon = host.querySelector<HTMLElement>('[data-item-icon="extension"]')!
    expect(icon.getAttribute('data-removed')).toBe('true')
    expect(icon.getAttribute('data-extension-icon')).toBe('')
    expect(icon.getAttribute('title')).toBe('Shopping Lists')
    expect(icon.querySelector('svg')!.style.color).toBe('var(--text-muted)')
    expect(host.querySelector('[data-record-location]')!.textContent).toBe('note · Vendor renewal')
    expect(host.querySelector('[data-testid="search-document"]')!.getAttribute('data-archived')).toBe('true')
    expect([...host.querySelectorAll('.ws-chip')].map(chip => chip.textContent)).toContain('Archived')
    done()
  })

  /** The item itself, found by its name: no record, no record kind, no summary. */
  const itemHit = (overrides: Partial<WorkspaceSearchExtensionItem> = {}): WorkspaceSearchHit => ({
    path: '/ws/.cooperate/extensions/sticky-board/vendor-renewal/item.yaml', section: 'name', sectionLabel: 'board', snippet: 'Vendor renewal', score: 1,
    item: { id: 'itm_aaaaaa', extension: 'sticky-board', kind: 'board', name: 'Vendor renewal', archived: false, folder: '.cooperate/extensions/sticky-board/vendor-renewal',
      part: 'name', extensionName: 'Sticky Board', icon: 'note', kindLabel: 'board', ...overrides },
  })
  const itemTarget: ExtensionOpenTarget = { ...target, record: null }

  it('T-U-135 an item found by its own name is the same row: the extension\'s icon, its name with the match marked, and its kind where a record says "<record kind> · <item name>"', () => {
    const { host, done } = renderRows([itemHit()], 'vendor')
    const row = host.querySelector<HTMLElement>('[data-testid="search-document"]')!
    expect(row.getAttribute('data-item-kind')).toBe('record')
    expect(row.getAttribute('data-extension')).toBe('sticky-board')
    expect(row.querySelector<HTMLElement>('[data-item-icon="extension"]')!.getAttribute('data-extension-icon')).toBe('note')
    const title = row.querySelector<HTMLElement>('.ws-filename')!
    expect(title.textContent).toBe('Vendor renewal')
    expect([...title.querySelectorAll('mark')].map(mark => mark.textContent)).toStrictEqual(['Vendor'])
    expect(row.querySelector('[data-record-location]')!.textContent).toBe('board')
    // The name is the match: it is not repeated underneath, and no label says what matched.
    expect(row.querySelector('.ws-snippet')).toBeNull()
    expect(row.querySelector('[data-match-part]')).toBeNull()
    done()
  })

  it('T-U-135 a removed extension\'s item has the generic icon, muted, and its kind by its id; an archived one says so; one whose kind has no label shows the kind\'s id', () => {
    const { host, done } = renderRows([itemHit({ removed: true, icon: undefined, extensionName: 'Shopping Lists', kindLabel: undefined, kind: 'list', archived: true })], 'vendor')
    const icon = host.querySelector<HTMLElement>('[data-item-icon="extension"]')!
    expect(icon.getAttribute('data-removed')).toBe('true')
    expect(icon.querySelector('svg')!.style.color).toBe('var(--text-muted)')
    expect(host.querySelector('[data-record-location]')!.textContent).toBe('list')
    expect([...host.querySelectorAll('.ws-chip')].map(chip => chip.textContent)).toStrictEqual(['Archived'])
    done()
  })

  it('T-U-135 opening an item found by its name opens the item on the current canvas with no record, and the extension is told none', async () => {
    const deps = recordDependencies({ target: vi.fn(async () => itemTarget) })
    await expect(openSearchRecord(itemHit(), { workspaceId: 'ws' }, deps)).resolves.toStrictEqual({})
    expect(deps.target).toHaveBeenCalledExactlyOnceWith('ws', 'itm_aaaaaa', undefined)
    expect(deps.create).toHaveBeenCalledExactlyOnceWith('ws', itemTarget, { target: 'canvas', canvasPanelId: 'canvas-1' })
    expect(deps.reveal).toHaveBeenCalledExactlyOnceWith('ws', 'new-panel')
    expect(deps.landOn).not.toHaveBeenCalled()
    // With no canvas it is a tab; already open, it is brought forward and not opened twice.
    const noCanvas = recordDependencies({ target: vi.fn(async () => itemTarget), canvasPlacement: vi.fn(() => undefined) })
    await openSearchRecord(itemHit(), { workspaceId: 'ws' }, noCanvas)
    expect(noCanvas.create).toHaveBeenCalledWith('ws', itemTarget, { target: 'dock', zone: 'center' })
    const open = recordDependencies({ target: vi.fn(async () => itemTarget), findPanel: vi.fn(() => 'open-panel') })
    await openSearchRecord(itemHit(), { workspaceId: 'ws' }, open)
    expect(open.create).not.toHaveBeenCalled()
    expect(open.reveal).toHaveBeenCalledExactlyOnceWith('ws', 'open-panel')
    expect(open.landOn).not.toHaveBeenCalled()
    // From the overlay it goes the record's way, never as a file.
    const openRecord = vi.fn(async () => ({}))
    const overlay = { ...dependencies(), openRecord }
    await openWorkspaceSearchHit(itemHit(), { workspaceId: 'ws', host: 'overlay' }, overlay)
    expect(openRecord).toHaveBeenCalledTimes(1)
    expect(overlay.openFileAsPanel).not.toHaveBeenCalled()
    expect(overlay.dismiss).toHaveBeenCalledTimes(1)
  })

  it('T-U-135 an item deleted since the search opens nothing and leaves a notice naming its kind', async () => {
    const gone = recordDependencies({ target: vi.fn(async () => null) })
    await expect(openSearchRecord(itemHit(), { workspaceId: 'ws' }, gone)).resolves.toStrictEqual({ notice: 'This board no longer exists.' })
    expect(gone.create).not.toHaveBeenCalled()
    expect(gone.reveal).not.toHaveBeenCalled()
    await expect(openSearchRecord(itemHit({ kindLabel: undefined, kind: 'list' }), { workspaceId: 'ws' }, gone)).resolves.toStrictEqual({ notice: 'This list no longer exists.' })
    // A record hit that lost its record id is still nothing to open.
    const { record: _record, ...noRecord } = recordHit()
    const other = recordDependencies()
    await expect(openSearchRecord(noRecord, { workspaceId: 'ws' }, other)).resolves.toStrictEqual({})
    expect(other.target).not.toHaveBeenCalled()
  })

  it('T-U-135 opening it opens the item at the record, never as a file; the overlay closes unless it is kept open', async () => {
    const openRecord = vi.fn(async () => ({}))
    const deps = { ...dependencies(), openRecord }
    await expect(openWorkspaceSearchHit(recordHit(), { workspaceId: 'ws', host: 'overlay', target: 'tab' }, deps)).resolves.toBeUndefined()
    expect(openRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ record: 'note_aaaaaa' }), { workspaceId: 'ws', target: 'tab' })
    expect(deps.openFileAsPanel).not.toHaveBeenCalled()
    expect(deps.setPendingReveal).not.toHaveBeenCalled()
    expect(deps.dismiss).toHaveBeenCalledTimes(1)
    const kept = { ...dependencies(), openRecord }
    await openWorkspaceSearchHit(recordHit(), { workspaceId: 'ws', host: 'overlay', preserveOverlay: true }, kept)
    expect(kept.dismiss).not.toHaveBeenCalled()
  })

  it('T-U-135 an item that is not open opens on the current canvas at the record, and the extension is told the record', async () => {
    const deps = recordDependencies()
    await expect(openSearchRecord(recordHit(), { workspaceId: 'ws' }, deps)).resolves.toStrictEqual({})
    expect(deps.target).toHaveBeenCalledWith('ws', 'itm_aaaaaa', 'note_aaaaaa')
    expect(deps.create).toHaveBeenCalledExactlyOnceWith('ws', target, { target: 'canvas', canvasPanelId: 'canvas-1' })
    expect(deps.reveal).toHaveBeenCalledWith('ws', 'new-panel')
    expect(deps.landOn).toHaveBeenCalledExactlyOnceWith('ws', 'itm_aaaaaa', 'new-panel', 'note_aaaaaa')
  })

  it('T-U-135 with no canvas, or with "Open in new tab", it opens as a tab', async () => {
    const noCanvas = recordDependencies({ canvasPlacement: vi.fn(() => undefined) })
    await openSearchRecord(recordHit(), { workspaceId: 'ws' }, noCanvas)
    expect(noCanvas.create).toHaveBeenCalledWith('ws', target, { target: 'dock', zone: 'center' })
    const asTab = recordDependencies()
    await openSearchRecord(recordHit(), { workspaceId: 'ws', target: 'tab' }, asTab)
    expect(asTab.canvasPlacement).not.toHaveBeenCalled()
    expect(asTab.create).toHaveBeenCalledWith('ws', target, { target: 'dock', zone: 'center' })
    expect(asTab.landOn).toHaveBeenCalledWith('ws', 'itm_aaaaaa', 'new-panel', 'note_aaaaaa')
  })

  it('T-U-135 an item that is already open is revealed, not opened twice, and still told the record', async () => {
    const deps = recordDependencies({ findPanel: vi.fn(() => 'open-panel') })
    await expect(openSearchRecord(recordHit(), { workspaceId: 'ws' }, deps)).resolves.toStrictEqual({})
    expect(deps.create).not.toHaveBeenCalled()
    expect(deps.reveal).toHaveBeenCalledExactlyOnceWith('ws', 'open-panel')
    expect(deps.landOn).toHaveBeenCalledExactlyOnceWith('ws', 'itm_aaaaaa', 'open-panel', 'note_aaaaaa')
  })

  it('T-U-135 an item or a record deleted since the search opens nothing and leaves a notice; so does a panel that could not be made', async () => {
    const gone = recordDependencies({ target: vi.fn(async () => null) })
    await expect(openSearchRecord(recordHit(), { workspaceId: 'ws' }, gone)).resolves.toStrictEqual({ notice: 'This note no longer exists.' })
    expect(gone.create).not.toHaveBeenCalled()
    expect(gone.reveal).not.toHaveBeenCalled()
    expect(gone.landOn).not.toHaveBeenCalled()
    // From the overlay the search stays open with the notice.
    const deps = { ...dependencies(), openRecord: vi.fn(async () => ({ notice: 'This note no longer exists.' })) }
    await expect(openWorkspaceSearchHit(recordHit(), { workspaceId: 'ws', host: 'overlay' }, deps)).resolves.toStrictEqual({ notice: 'This note no longer exists.' })
    expect(deps.dismiss).not.toHaveBeenCalled()
    const notMade = recordDependencies({ create: vi.fn(() => null) })
    await expect(openSearchRecord(recordHit(), { workspaceId: 'ws' }, notMade)).resolves.toStrictEqual({})
    expect(notMade.landOn).not.toHaveBeenCalled()
    // A hit that is not a record is none of this function's business.
    const other = recordDependencies()
    await expect(openSearchRecord(hit('/workspace/a.md'), { workspaceId: 'ws' }, other)).resolves.toStrictEqual({})
    expect(other.target).not.toHaveBeenCalled()
  })
})
