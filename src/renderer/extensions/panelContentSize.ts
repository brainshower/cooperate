import { create } from 'zustand'
import type { Size } from '../../shared/types'
import { ARTIFACT_FRAME_CHANNEL } from '../../shared/artifacts'
import type { PanelFitMeasurement } from '../../shared/panelOverflow'

export const usePanelContentSizes = create<Record<string, Size>>(() => ({}))

export function isPanelContentSize(value: unknown): value is Size {
  if (!value || typeof value !== 'object') return false
  const { width, height } = value as Size
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
}

/** Add the host chrome and convert the guest CSS pixels to canvas units. */
export function measurePanelContentSize(frame: HTMLElement, webview: HTMLElement, report: Size, nodeSize: Size): Size | null {
  const frameRect = frame.getBoundingClientRect()
  const guestRect = webview.getBoundingClientRect()
  if (!frameRect.width || !frameRect.height || !guestRect.width || !guestRect.height) return null
  const guestScale = webview.currentCSSZoom / frame.currentCSSZoom
  const size = {
    width: Math.ceil(report.width * guestScale + (frameRect.width - guestRect.width) * nodeSize.width / frameRect.width),
    height: Math.ceil(report.height * guestScale + (frameRect.height - guestRect.height) * nodeSize.height / frameRect.height),
  }
  return isPanelContentSize(size) ? size : null
}

export type PanelGuest = HTMLElement & { send(channel: string, payload: unknown): Promise<void> }

export function findPanelGuest(frame: HTMLElement, panelId: string): PanelGuest | null {
  const id = CSS.escape(panelId)
  return frame.querySelector<PanelGuest>(
    `[data-extension-panel-id="${id}"], [data-artifact-viewer="${id}"] [data-artifact-frame]`,
  )
}

export async function readPanelFitMeasurement(guest: PanelGuest, timeoutMs: number): Promise<{
  size: Size | null; viewport?: Size; fits: boolean | null
} | null> {
  if (timeoutMs <= 0 || !guest.clientWidth || !guest.clientHeight || guest.hasAttribute('data-extension-loading')) return null
  const extension = guest.hasAttribute('data-extension-panel-id')
  const requestId = crypto.randomUUID()
  const version = guest.getAttribute('data-artifact-frame-version')
  const channel = extension ? 'cate:panelContentMeasured' : ARTIFACT_FRAME_CHANNEL
  const measurement = await new Promise<Awaited<ReturnType<typeof readPanelFitMeasurement>>>(resolve => {
    const finish = (value: Awaited<ReturnType<typeof readPanelFitMeasurement>>) => {
      clearTimeout(timeout)
      guest.removeEventListener('ipc-message', onMessage)
      guest.removeEventListener('did-start-navigation', cancel)
      guest.removeEventListener('render-process-gone', cancel)
      resolve(value)
    }
    const cancel = () => finish(null)
    const onMessage = (event: Event) => {
      const message = event as Event & { channel: string; args: unknown[] }
      const reply = message.args?.[0] as (Partial<PanelFitMeasurement> & { type?: string; requestId?: string }) | undefined
      if (message.channel !== channel || reply?.requestId !== requestId || (!extension && reply.type !== 'content-size')) return
      const size = reply.size
      if (size === null || (size && Number.isFinite(size.width) && size.width >= 0 &&
        Number.isFinite(size.height) && size.height >= 0)) {
        finish({ size, viewport: isPanelContentSize(reply.viewport) ? reply.viewport : undefined,
          fits: typeof reply.fits === 'boolean' ? reply.fits : null })
      }
    }
    const timeout = setTimeout(cancel, Math.min(timeoutMs, 500))
    guest.addEventListener('ipc-message', onMessage)
    guest.addEventListener('did-start-navigation', cancel)
    guest.addEventListener('render-process-gone', cancel)
    try {
      const sending = extension ? guest.send('cate:measurePanelContent', requestId)
        : guest.send(ARTIFACT_FRAME_CHANNEL, { type: 'content-size:measure', requestId })
      void Promise.resolve(sending).catch(cancel)
    } catch { cancel() }
  })
  return guest.isConnected && version === guest.getAttribute('data-artifact-frame-version') ? measurement : null
}

/** Read current overflow. Use a published size when the guest has no identifiable scroll area. */
export async function readPanelContentSize(
  frame: HTMLElement, guest: PanelGuest, panelId: string, nodeSize: Size, useReport: boolean, timeoutMs: number,
): Promise<{ size: Size; live: boolean } | null> {
  const measurement = await readPanelFitMeasurement(guest, timeoutMs)
  if (!measurement) return null
  const overflow = measurement.size
  if (overflow === null) {
    const report = guest.hasAttribute('data-extension-panel-id') && useReport && usePanelContentSizes.getState()[panelId]
    const size = report ? measurePanelContentSize(frame, guest, report, nodeSize) : nodeSize
    return size ? { size, live: false } : null
  }
  const scale = guest.currentCSSZoom / frame.currentCSSZoom
  const size = {
    width: nodeSize.width + Math.ceil(overflow.width * scale),
    height: nodeSize.height + Math.ceil(overflow.height * scale),
  }
  return isPanelContentSize(size) ? { size, live: true } : null
}

export function setPanelContentSize(panelId: string, size: Size | null): void {
  usePanelContentSizes.setState(sizes => {
    if (size) {
      if (sizes[panelId]?.width === size.width && sizes[panelId]?.height === size.height) return sizes
      return { ...sizes, [panelId]: size }
    }
    if (!Object.hasOwn(sizes, panelId)) return sizes
    const next = { ...sizes }
    delete next[panelId]
    return next
  }, true)
}
