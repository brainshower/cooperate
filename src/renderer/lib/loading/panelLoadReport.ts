import type { PanelLoadReport } from '../../../shared/optimizationCapture'

export function createPanelLoadReport(workspaceId: string | undefined, panelId: string | undefined) {
  let started: number | undefined
  let completed = 0

  function send(report: PanelLoadReport) {
    if (workspaceId && panelId) window.electronAPI?.capturePanelLoad?.(workspaceId, panelId, report)
  }

  return {
    attached(webview: { getWebContentsId(): number }) {
      try { send({ kind: 'guest-attached', webContentsId: webview.getWebContentsId() }) }
      catch { /* Guest can close between dom-ready and the report. */ }
    },
    begin() { started = performance.now() },
    ready() {
      if (started === undefined) return
      send({ kind: 'load-ok', ms: performance.now() - started, reload: completed++ > 0 })
      started = undefined
    },
    failed(code: string) {
      if (started === undefined) return
      send({ kind: 'load-fail', code, firstLoad: completed++ === 0 })
      started = undefined
    },
    renderError(message: string) { send({ kind: 'render-error', message }) },
  }
}
