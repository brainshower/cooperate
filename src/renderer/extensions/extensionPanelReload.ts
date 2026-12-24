import type { ExtensionPanelReloadReply } from '../../shared/extensionData'

type ReloadGuest = (requestId?: string, preserveFocus?: boolean, follow?: boolean) => void

const guests = new Map<string, { extensionId: string; reload: ReloadGuest }>()

export function registerExtensionReloadGuest(panelId: string, extensionId: string, reload: ReloadGuest): () => void {
  const guest = { extensionId, reload }
  guests.set(panelId, guest)
  return () => { if (guests.get(panelId) === guest) guests.delete(panelId) }
}

export function replyToExtensionReload(reply: ExtensionPanelReloadReply): void {
  window.electronAPI.extensionPanelReloadReply?.(reply)
}

/** One listener per owning window, including panels without a mounted guest. */
export function listenForExtensionReloads(): (() => void) | undefined {
  return window.electronAPI.onExtensionPanelReload?.(request => {
    if (!request.requestId) {
      const only = 'panelIds' in request ? request.panelIds : undefined
      const follow = 'follow' in request && request.follow === true
      for (const [panelId, guest] of guests) {
        if (guest.extensionId !== request.extensionId) continue
        if (only && !only.includes(panelId)) continue
        guest.reload(undefined, undefined, follow)
      }
      return
    }
    for (const panelId of request.panelIds) {
      const guest = guests.get(panelId)
      // `follow`: a joined server's update reload; its program was restarted there (REQ-004).
      if (guest?.extensionId === request.extensionId) guest.reload(request.requestId, request.preserveFocus, request.follow === true)
      else replyToExtensionReload({ requestId: request.requestId, panelId, status: 'deferred' })
    }
  })
}
