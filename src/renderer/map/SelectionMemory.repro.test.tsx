// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import MapView from './MapView'
import { mapSnapshot, mapActors } from './fixtures.test-support'
import type { MapPanelMemory } from './panelMemory'
import { createPaneMemory } from './panelMemory'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root, memory: MapPanelMemory
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  memory = { mapId: 'map-one', view: {}, stack: {}, archived: {}, searchOpen: {}, query: {}, detail: {}, composer: {}, draft: {}, pane: createPaneMemory() } as MapPanelMemory })
afterEach(() => { act(() => root.unmount()); host.remove() })
const face = (id: string) => host.querySelector<HTMLElement>(`[data-node-id="${id}"]`)
async function click(el: Element | null) { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
async function press(el: Element | null) { await act(async () => { el!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) }) }
async function esc() { await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }) }
async function renderMap() { await act(async () => { root.render(<MapView memory={memory} snapshot={mapSnapshot()} actors={mapActors} writable sessionKey="repro" onAction={vi.fn()} onMarkRead={vi.fn()} />) }) }

test('memory after background press', async () => {
  await renderMap(); await click(face('beta'))
  console.log('memory.selected after click:', memory.view.value?.selected)
  await press(host.querySelector('[data-map-scroll]'))
  console.log('aria-selected:', face('beta')!.getAttribute('aria-selected'))
  console.log('memory.selected after background press:', memory.view.value?.selected, '| detail:', memory.detail.value)
})
test('memory after Escape rungs', async () => {
  await renderMap(); await click(face('beta'))
  host.querySelector<HTMLElement>('section[aria-label="Map"]')!.focus()
  await esc(); await esc()
  console.log('aria-selected:', face('beta')!.getAttribute('aria-selected'))
  console.log('memory.selected after two Escapes:', memory.view.value?.selected, '| detail:', memory.detail.value)
})
