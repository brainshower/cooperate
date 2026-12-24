// =============================================================================
// Names an extension panel sees, from the brand registry (REQ-010): the global
// it calls (`window.<extensionGlobal>`) and the query parameters that name its
// extension, workspace and panel in the webview URL. The proxy server builds
// the URL and the cateHost preload reads it, both through this module, so the
// two always agree.
// =============================================================================

import { BRAND } from './brand'

/** The global the host API is exposed as in an extension panel. Keep the
 *  `Window` declaration in extension-host-api.d.ts in step (a test checks it). */
export const EXTENSION_GLOBAL = BRAND.pinned.extensionGlobal

const PARAM_PREFIX = BRAND.pinned.extensionParamPrefix

/** The query parameter names, `<prefix>Ext`, `<prefix>Ws`, `<prefix>Panel`. */
export const EXTENSION_PANEL_PARAMS = {
  extensionId: `${PARAM_PREFIX}Ext`,
  workspaceId: `${PARAM_PREFIX}Ws`,
  panelId: `${PARAM_PREFIX}Panel`,
} as const

export interface ExtensionPanelIdentity {
  extensionId: string
  workspaceId: string
  panelId: string
}

/** The query string (without `?`) that names a panel's guest. */
export function extensionPanelQuery(identity: ExtensionPanelIdentity): string {
  return (
    `${EXTENSION_PANEL_PARAMS.extensionId}=${encodeURIComponent(identity.extensionId)}` +
    `&${EXTENSION_PANEL_PARAMS.workspaceId}=${encodeURIComponent(identity.workspaceId)}` +
    `&${EXTENSION_PANEL_PARAMS.panelId}=${encodeURIComponent(identity.panelId)}`
  )
}

/** The guest identity read from a webview URL's query string; '' for a missing one. */
export function readExtensionPanelQuery(search: string): ExtensionPanelIdentity {
  const params = new URLSearchParams(search)
  return {
    extensionId: params.get(EXTENSION_PANEL_PARAMS.extensionId) ?? '',
    workspaceId: params.get(EXTENSION_PANEL_PARAMS.workspaceId) ?? '',
    panelId: params.get(EXTENSION_PANEL_PARAMS.panelId) ?? '',
  }
}
