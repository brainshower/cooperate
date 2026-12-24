// The theme inside an extension panel (REQ-020, Build Spec C-3). The panel's
// page gets its variables before first paint from its preload; here is what
// the frame does afterwards: on every theme switch it sends the new theme to
// the open panel (`theme.change`, no reload) and replaces the scrollbar rules
// it injected, since the guest cannot read the app's own CSS variables.
import { CATE_HOST_EVENT } from '../../shared/ipc-channels'
import { extensionPanelTheme } from '../../shared/extensionPanelTheme'
import type { Theme } from '../../shared/theme'

export interface ThemedWebview {
  send(channel: string, ...args: unknown[]): void
  insertCSS(css: string): Promise<string>
  removeInsertedCSS?(key: string): Promise<void>
}

/** The app's scrollbar treatment with the current theme's thumb colours baked in. */
export function guestScrollbarCss(): string {
  const vars = getComputedStyle(document.documentElement)
  const thumb = vars.getPropertyValue('--scrollbar-thumb').trim() || 'rgba(255,255,255,0.15)'
  const hover = vars.getPropertyValue('--scrollbar-thumb-hover').trim() || 'rgba(255,255,255,0.25)'
  return (
    '::-webkit-scrollbar{width:6px;height:6px}' +
    '::-webkit-scrollbar-track{background:transparent}' +
    `::-webkit-scrollbar-thumb{background:${thumb};border-radius:3px}` +
    `::-webkit-scrollbar-thumb:hover{background:${hover}}`
  )
}

/** Tells the panel's page the theme changed. False when the guest is not there to hear it. */
export function sendPanelTheme(webview: Pick<ThemedWebview, 'send'>, panelId: string, theme: Theme): boolean {
  try {
    webview.send(CATE_HOST_EVENT, { panelId, topic: 'theme.change', payload: extensionPanelTheme(theme) })
    return true
  } catch { return false }
}

/** Injects the scrollbar rules, taking out the ones injected before (`previous`).
 *  Resolves the new rules' key, or null when the guest is gone. */
export async function refreshScrollbarCss(webview: ThemedWebview, previous: string | null): Promise<string | null> {
  try {
    if (previous && webview.removeInsertedCSS) await webview.removeInsertedCSS(previous).catch(() => undefined)
    return await webview.insertCSS(guestScrollbarCss())
  } catch { return null }
}
