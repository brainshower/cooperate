import type { StoreApi } from 'zustand'
import { measureScrollOverflow } from '../../shared/panelOverflow'
import type { Size } from '../../shared/types'
import type { CanvasStore } from '../stores/canvas/storeTypes'
import { findPanelGuest, readPanelContentSize, readPanelFitMeasurement } from './panelContentSize'
import { shrinkCanvasPanel } from './shrinkCanvasPanel'

const MAX_PASSES = 4
const FIT_TIMEOUT_MS = 2000
const LAYOUT_DELAY_MS = 50

/** Fit live content. Manual fits of guest panels can also reclaim unused space. */
export async function fitCanvasPanel(
  store: StoreApi<CanvasStore>, nodeId: string, frame: HTMLElement, panelId: string,
  { allowMove = false, shrinkToMinimum }: { allowMove?: boolean; shrinkToMinimum?: Size } = {},
): Promise<{ changed: boolean; capped: boolean; moved: boolean } | null> {
  const guest = findPanelGuest(frame, panelId)
  const scrollArea = guest ? null : frame.querySelector<HTMLElement>('[data-fit-content]')
  if (!guest && !scrollArea) return null
  let expected = store.getState().nodes[nodeId]
  const origin = expected?.origin
  const guestVersion = guest?.getAttribute('data-artifact-frame-version')
  let changed = false
  let capped = false
  let measured = false
  let live = false
  let navigating = false
  const cancel = () => { navigating = true }
  guest?.addEventListener('did-start-navigation', cancel)
  guest?.addEventListener('render-process-gone', cancel)

  function currentGeometry() {
    const node = store.getState().nodes[nodeId]
    return node && !navigating && frame.isConnected &&
      (scrollArea ? frame.contains(scrollArea) : findPanelGuest(frame, panelId) === guest &&
        guest?.getAttribute('data-artifact-frame-version') === guestVersion && !guest?.hasAttribute('data-extension-loading')) &&
      node.size === expected?.size && node.origin === expected?.origin &&
      !node.isPinned && !node.preMaximizeOrigin &&
      node.dockLayout.type === 'tabs' && node.dockLayout.panelIds.length === 1 &&
      node.dockLayout.panelIds[0] === panelId
  }

  const deadline = Date.now() + FIT_TIMEOUT_MS
  try {
    for (let pass = 0; pass < MAX_PASSES && Date.now() < deadline; pass++) {
      if (!currentGeometry()) break
      let result
      if (guest) {
        result = await readPanelContentSize(frame, guest, panelId, expected.size, !live, deadline - Date.now())
      } else if (scrollArea?.clientWidth && scrollArea.clientHeight) {
        const overflow = measureScrollOverflow(scrollArea)
        const scale = scrollArea.currentCSSZoom / frame.currentCSSZoom
        result = { live: true, size: {
          width: expected.size.width + Math.ceil(overflow.width * scale),
          height: expected.size.height + Math.ceil(overflow.height * scale),
        } }
      }
      if (!result || !currentGeometry()) break
      measured = true
      live ||= result.live
      const applied = store.getState().fitNodeContents(nodeId, result.size, allowMove)
      if (!applied) break
      changed ||= applied.changed
      capped = applied.capped
      if (!applied.changed) break
      expected = store.getState().nodes[nodeId]
      if (pass + 1 < MAX_PASSES) await new Promise(resolve => setTimeout(resolve, LAYOUT_DELAY_MS))
    }
    if (measured && !capped && guest && shrinkToMinimum && currentGeometry()) {
      const before = expected.size
      const shrink = await shrinkCanvasPanel(frame, guest, panelId, before, shrinkToMinimum, () => !!currentGeometry())
      if (shrink && currentGeometry() && (shrink.size.width < before.width || shrink.size.height < before.height)) {
        store.getState().resizeNode(nodeId, shrink.size)
        expected = store.getState().nodes[nodeId]
        if (shrink.verify) {
          await new Promise(resolve => setTimeout(resolve, LAYOUT_DELAY_MS))
          if (currentGeometry()) {
            const final = await readPanelFitMeasurement(guest, FIT_TIMEOUT_MS)
            if (currentGeometry() && final?.fits !== true) {
              // A change in host chrome or guest layout can invalidate the
              // probe once the real window resizes. Restore the verified fit.
              const restored = store.getState().fitNodeContents(nodeId, before, allowMove)
              expected = store.getState().nodes[nodeId]
              capped = restored?.capped ?? capped
            }
          }
        }
        changed ||= expected.size.width !== before.width || expected.size.height !== before.height
      }
    }
    return measured ? { changed, capped, moved: !!currentGeometry() && (expected.origin.x !== origin?.x || expected.origin.y !== origin?.y) } : null
  } finally {
    guest?.removeEventListener('did-start-navigation', cancel)
    guest?.removeEventListener('render-process-gone', cancel)
  }
}
