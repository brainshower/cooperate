// =============================================================================
// Panel type definitions for the renderer
// =============================================================================

import type { BrowserJar, BrowserTab } from '../../shared/types'
import type { CodingAgentLaunch } from '../../shared/codingAgentRuns'

// -----------------------------------------------------------------------------
// Base panel props
// -----------------------------------------------------------------------------

export interface PanelProps {
  panelId: string
  workspaceId: string
  nodeId?: string
}

// -----------------------------------------------------------------------------
// Panel-specific props
// -----------------------------------------------------------------------------

export interface TerminalPanelProps extends PanelProps {
  initialInput?: string
  codingAgentLaunch?: CodingAgentLaunch
}

export interface EditorPanelProps extends PanelProps {
  filePath?: string
}

export interface OutlinePanelProps extends PanelProps {
  sourceEditorPanelId: string
}

export interface BrowserPanelProps extends PanelProps {
  /** Immutable creator identity; agent-created panels stay live before focus. */
  creatorActorId: string
  /** Per-panel proxy URL (issue #241). When set, the panel runs in its own
   *  proxy-derived session instead of the shared browser session. */
  proxyUrl?: string
  /** Which cookie jar this panel runs in (PanelState.browserJar). */
  browserJar?: BrowserJar
  /** Canonical persisted navigation state. */
  tabs: BrowserTab[]
  activeTabId: string
}

export interface ExtensionPanelProps extends PanelProps {
  /** Manifest id of the extension hosting this panel. */
  extensionId?: string
  /** Panel id WITHIN the extension's manifest (one extension can declare many). */
  extensionPanelId?: string
  /** The item this panel shows; none for an extension from before items. */
  extensionItemId?: string
  /** The record the panel was last asked to land on. */
  extensionRecordId?: string
}
