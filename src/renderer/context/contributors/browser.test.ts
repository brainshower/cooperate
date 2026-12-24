// jsdom: the browser contributor — the page level (REQ-015) and the page
// selection enrichment over a stubbed read (REQ-039).
// Test Plan: context-service §4.1.15, context-service §4.4.1
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_NEW_TAB_URL, type PanelState } from '../../../shared/types'
import type { ContextEnrichment } from '../../../shared/contextCapture'
import { portalRegistry } from '../../lib/portalRegistry'
import { capture, resetCaptureSequence, type CaptureReads } from '../capture'
import { useCaptureStore } from '../captureStore'
import { browserContributor, contributeBrowser } from './browser'
import { terminalContributor } from './terminal'

const url = 'https://example.com/path'
const loaded = { title: 'x', activeTabId: 't2', tabs: [
  { id: 't2', url, title: 'Example Domain' },
] }
const pageLevel = { kind: 'page', id: url, label: 'Example Domain', detail: { truncated: false, url } }

describe('browser contributor (REQ-015)', () => {
  it('T-U-029 panel page → page(<url>, title) with the URL as id and in detail.url; start page → id null, New Tab, url null present; empty title → host', () => {
    const page = contributeBrowser(loaded)
    expect(page.levels).toStrictEqual([pageLevel])

    const start = contributeBrowser({ title: 'Browser', activeTabId: 't1', tabs: [{ id: 't1', url: BROWSER_NEW_TAB_URL, title: '' }] })
    expect(start.levels).toStrictEqual([{ kind: 'page', id: null, label: 'New Tab', detail: { truncated: false, url: null } }])
    expect('url' in start.levels[0].detail!).toBe(true)

    const untitled = contributeBrowser({ title: 'Browser', activeTabId: 't1', tabs: [{ id: 't1', url: 'https://docs.example.org:8443/a/b', title: '  ' }] })
    expect(untitled.levels[0]).toMatchObject({ id: 'https://docs.example.org:8443/a/b', label: 'docs.example.org:8443' })

    const noTabs = contributeBrowser({ title: 'Browser' })
    expect(noTabs.levels[0]).toMatchObject({ kind: 'page', id: null, label: 'New Tab', detail: { url: null } })
  })
})

describe('browser page selection (REQ-039)', () => {
  const enrichmentOf = async (read: () => Promise<string | null>): Promise<ContextEnrichment> => {
    const contribution = contributeBrowser(loaded, read)
    expect(contribution.enrich).toBeDefined()
    return contribution.enrich!
  }

  it('T-U-056 selected text → page › selection(null, "(page selection)") with text, range null and rangeUnavailable', async () => {
    const contribution = contributeBrowser(loaded, async () => 'the words the user chose')
    expect(contribution.levels).toStrictEqual([pageLevel])
    await expect(contribution.enrich).resolves.toStrictEqual({ insertLevels: { afterIndex: 0, levels: [{
      kind: 'selection', id: null, label: '(page selection)', range: null, rangeUnavailable: 'browser page: no source range',
      detail: { truncated: false, text: 'the words the user chose' },
    }] } })
  })

  it('T-U-056 the reader does not truncate: the leaf carries the whole text for the assembler to bound', async () => {
    const long = 'x'.repeat(5_000)
    const enrichment = await enrichmentOf(async () => long)
    expect(enrichment.insertLevels!.levels[0].detail).toStrictEqual({ truncated: false, text: long })
  })

  it('T-U-056 "", whitespace-only or null → the page level alone, no selection level, no empty text', async () => {
    for (const value of ['', '  \n\t ', null]) {
      const contribution = contributeBrowser(loaded, async () => value)
      expect(contribution.levels).toStrictEqual([pageLevel])
      const enrichment = await contribution.enrich!
      expect(enrichment.insertLevels).toBeUndefined()
      expect(JSON.stringify(enrichment)).not.toContain('text')
    }
    // No reader at all (start page, no guest mounted): nothing to enrich.
    const bare = contributeBrowser(loaded)
    expect(bare.enrich).toBeUndefined()
    expect(bare.enrichField).toBeUndefined()
  })

  it('T-U-057 the contribution names enrichField "selection" and inserts the leaf directly after the page level', async () => {
    const contribution = contributeBrowser(loaded, async () => 'chosen')
    expect(contribution.enrichField).toBe('selection')
    expect(contribution.levels.map((level) => level.kind)).toStrictEqual(['page'])
    const enrichment = await contribution.enrich!
    expect(enrichment.insertLevels!.afterIndex).toBe(0)
    expect(enrichment.insertLevels!.levels.map((level) => level.kind)).toStrictEqual(['selection'])
  })

  describe('through the pipeline', () => {
    const browser: PanelState = { id: 'p-b', type: 'browser', isDirty: false, owner: null, creatorActorId: 'human:me', ...loaded }
    const terminal: PanelState = { id: 'p-t', type: 'terminal', title: 'Shell', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const readSelection = vi.fn(async () => 'selected in the page')
    const reads = (active: PanelState): CaptureReads => ({
      now: () => '2026-09-22T10:00:00.000Z',
      windowId: () => 3,
      workspace: () => ({ id: 'ws', name: 'Cate' }),
      activePanel: () => active,
      panelById: (id) => [browser, terminal].find((panel) => panel.id === id) ?? null,
      contributorFor: (type) => (type === 'browser' ? browserContributor : type === 'terminal' ? terminalContributor : 'none'),
      location: () => null,
      selection: () => null,
      panelElement: () => null,
      send: () => {},
    })
    afterEach(() => { portalRegistry.unregister(browser.id); readSelection.mockClear(); resetCaptureSequence(); useCaptureStore.setState({ lastRecord: null, floating: null }) })

    it('T-U-057 an unfocused browser panel is never consulted for a selection; the focused one is read once (AC7, INV-05)', async () => {
      portalRegistry.register(browser.id, { readSelection } as any)
      const unfocused = await capture('readout', reads(terminal))
      expect(readSelection).not.toHaveBeenCalled()
      expect(JSON.stringify(unfocused.envelope)).not.toContain('selected in the page')
      expect(JSON.stringify(unfocused.envelope)).not.toContain(url)

      const focused = await capture('readout', reads(browser))
      expect(readSelection).toHaveBeenCalledExactlyOnceWith()
      expect(focused.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'page', 'selection'])
      expect(focused.envelope.path[1]).toStrictEqual({ kind: 'page', id: url, label: 'Example Domain' })
      expect(focused.envelope.path[2].detail).toStrictEqual({ truncated: false, text: 'selected in the page' })
    })
  })
})
