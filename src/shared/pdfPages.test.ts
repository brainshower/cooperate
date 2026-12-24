// PDF page window frame names — building a page window's frame name from a panel id and reading the panel id back
// NO-TRACE: shared helper with no plan case of its own; the INV-08 open decision and the bounds/close routing that use it are T-U-013 and T-U-015 in src/main/windows/pdfPagesWindow.test.ts (pdf-thumbnails §4.2)
import { describe, expect, it } from 'vitest'

import { panelIdFromFrameName, pdfPagesFrameName } from './pdfPages'

describe(pdfPagesFrameName, () => {
  it('names a page window cate-pdf-pages: followed by the panel id', () => {
    const name = pdfPagesFrameName('panel-1')

    expect(name).toBe('cate-pdf-pages:panel-1')
  })
})

describe(panelIdFromFrameName, () => {
  it('reads the panel id from a page window frame name', () => {
    const panelId = panelIdFromFrameName('cate-pdf-pages:panel-1')

    expect(panelId).toBe('panel-1')
  })

  it('gives back the same panel id from a name built by pdfPagesFrameName, even when the id contains colons', () => {
    const panelId = panelIdFromFrameName(pdfPagesFrameName('deck:2:copy'))

    expect(panelId).toBe('deck:2:copy')
  })

  it.each([
    ['another window type', 'cate-navigator-1'],
    ['the prefix not at the start', 'x-cate-pdf-pages:panel-1'],
    ['a different case', 'CATE-PDF-PAGES:panel-1'],
    ['an empty name', ''],
  ])('returns null for %s (%j)', (_label, frameName) => {
    const panelId = panelIdFromFrameName(frameName)

    expect(panelId).toBeNull()
  })

  it('returns null for the prefix with no panel id after it', () => {
    const panelId = panelIdFromFrameName('cate-pdf-pages:')

    expect(panelId).toBeNull()
  })
})
