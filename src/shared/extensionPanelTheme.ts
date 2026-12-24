// The theme an extension panel gets (Extensions Requirements REQ-020): the
// app theme as `cate.theme.get()` returns it, plus the shadcn variables an
// artifact frame gets, so the UI kit looks the same in both.

import { artifactFrameTheme } from './artifactTheme'
import type { CateHostTheme } from './extension-host-api'
import type { Theme } from './theme'
import { mergeThemeApp } from './themeResolution'

export interface ExtensionPanelTheme extends CateHostTheme {
  /** The shadcn variables set on the panel's page (`--background`, `--primary`, `--chart-1` …). */
  vars: Record<string, string>
}

export function extensionPanelTheme(theme: Theme): ExtensionPanelTheme {
  return { id: theme.id, type: theme.type, app: mergeThemeApp(theme), terminal: theme.terminal as unknown as Record<string, string>, vars: { ...artifactFrameTheme(theme).vars } }
}
