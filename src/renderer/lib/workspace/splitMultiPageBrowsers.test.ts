// Test Plan: window-top-declutter §4.4.4
import { expect, vi, test } from 'vitest'
import type { PanelState } from '../../../shared/types'
import { splitMultiPageBrowser } from './splitMultiPageBrowsers'

const original = {
  id: 'browser', title: 'Web', type: 'browser', isDirty: false, owner: null, creatorActorId: 'human:test',
  browserJar: 'research', proxyUrl: 'socks5://proxy.example:1080', activeTabId: 'last',
  tabs: [
    { id: 'first', url: 'https://first.example', title: 'First' },
    { id: 'pinned', url: 'https://pinned.example', title: 'Pinned', favicon: 'https://pinned.example/favicon.ico', pinned: true },
    { id: 'last', url: 'https://last.example', title: 'Last', pinned: false },
  ],
} satisfies PanelState

test('T-U-013 splits pages in displayed order and retains the active page and settings', () => {
  const allocate = vi.fn().mockReturnValueOnce('second').mockReturnValueOnce('third')
  const result = splitMultiPageBrowser(original, allocate)!
  expect(result.selected).toBe('third')
  expect(result.panels.map(panel => [panel.id, panel.activeTabId])).toStrictEqual([
    ['browser', 'pinned'], ['second', 'first'], ['third', 'last'],
  ])
  expect(result.panels.flatMap(panel => panel.tabs)).toStrictEqual([
    { id: 'pinned', url: 'https://pinned.example', title: 'Pinned', favicon: 'https://pinned.example/favicon.ico' },
    { id: 'first', url: 'https://first.example', title: 'First' },
    { id: 'last', url: 'https://last.example', title: 'Last' },
  ])
  for (const panel of result.panels) {
    expect(panel).toMatchObject({ browserJar: original.browserJar, proxyUrl: original.proxyUrl })
    expect(panel.title).toBe(panel.tabs?.[0].title)
  }
})

test('T-U-014 uses the first page for a stale selection and repeats without allocating duplicates', () => {
  const allocate = vi.fn().mockReturnValueOnce('second').mockReturnValueOnce('third')
  const result = splitMultiPageBrowser({ ...original, activeTabId: 'missing' }, allocate)!
  expect(result.selected).toBe(original.id)
  for (const panel of result.panels) expect(splitMultiPageBrowser(panel, allocate)).toBeUndefined()
  expect(allocate).toHaveBeenCalledTimes(2)
  const pinned = { ...original, tabs: [original.tabs[1]], activeTabId: 'pinned' }
  expect(splitMultiPageBrowser(pinned, allocate)?.panels[0].tabs?.[0]).not.toHaveProperty('pinned')
})
