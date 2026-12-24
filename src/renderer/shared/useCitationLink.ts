import { useRef } from 'react'
import { isAllowedGuestUrl } from '../../shared/guestUrl'
import { useAppStore } from '../stores/appStore'
import { peekCanvasStoreForPanel } from '../stores/canvasStore'
import { handleBrowserMethod } from '../lib/browser/browserDriver'
import { collectPanelIds } from '../../shared/collectPanelIds'
import type { FollowLink } from './MarkdownContent'

/** Placement carries provenance; deliberately no ownership/lifetime edge. */
export function useCitationLink(workspaceId: string, sourcePanelId: string): FollowLink {
  const browser = useRef<string | null>(null)
  return (url, event) => {
    if (!isAllowedGuestUrl(url, { citation: true })) return
    const app = useAppStore.getState()
    const workspace = app.workspaces.find(item => item.id === workspaceId)
    const reuse = browser.current && workspace?.panels[browser.current]
    if (reuse && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      void handleBrowserMethod(workspaceId, 'cate.browser.open', { panelId: reuse.id, url })
      return
    }
    const canvasPanel = Object.values(workspace?.panels ?? {}).filter(panel => panel.type === 'canvas').map(panel => ({ id: panel.id, state: peekCanvasStoreForPanel(panel.id)?.getState() })).find(canvas => Object.values(canvas.state?.nodes ?? {}).some(node => collectPanelIds(node.dockLayout).includes(sourcePanelId)))
    const source = Object.values(canvasPanel?.state?.nodes ?? {}).find(node => collectPanelIds(node.dockLayout).includes(sourcePanelId))
    const position = source ? { x: source.origin.x + source.size.width + 24, y: source.origin.y } : undefined
    browser.current = app.createBrowser(workspaceId, url, position, { target: 'canvas', ...(canvasPanel ? { canvasPanelId: canvasPanel.id } : {}), ...(position ? { position } : {}) }, undefined, 'authenticated')
  }
}
