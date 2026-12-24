// =============================================================================
// Panel registry (renderer side)
//
// Extends the shared per-type data in `src/shared/panels.ts` with renderer-only
// concerns: the Phosphor icon component, the lazy panel component, and a
// factory that maps to the right `appStore.createXxx()` call.
//
// Every place that used to switch on `panel.type` should read from
// PANEL_REGISTRY here instead. Adding a new panel type is a two-touch change:
//   1. add a SharedPanelDefinition in src/shared/panels.ts
//   2. add a RendererPanelDefinition entry here
// Nothing else in the renderer or main process needs to know about it.
// =============================================================================

import React, { type LazyExoticComponent, type ComponentType } from 'react'
import type { Icon as PhosphorIcon } from '@phosphor-icons/react'
import type { BrowserJar, PanelType, Point, PanelState } from '../../shared/types'
import type { PanelPlacement } from '../stores/appStore'
import { useAppStore } from '../stores/appStore'
import { PANEL_DEFINITIONS, type SharedPanelDefinition } from '../../shared/panels'
import { PanelErrorBoundary } from '../ui/PanelErrorBoundary'
import { PANEL_ICONS } from './panelIcons'
import type { PanelProps } from './types'
import type { ContextContributor } from '../context/contributors/contributor'
import { artifactContributor } from '../context/contributors/artifact'
import { kanbanContributor } from '../context/contributors/kanban'
import { mapContributor } from '../context/contributors/map'
import { terminalContributor } from '../context/contributors/terminal'
import { browserContributor } from '../context/contributors/browser'
import { editorContributor } from '../context/contributors/editor'
import { canvasContributor } from '../context/contributors/canvas'
import { cateAgentContributor } from '../context/contributors/agentChat'
import { documentContributor } from '../context/contributors/document'
import { searchContributor } from '../context/contributors/search'
import { extensionContributor } from '../context/contributors/extension'
import { outlineContributor } from '../context/contributors/outline'

// -----------------------------------------------------------------------------
// Lazy-loaded panel components. The `import(...)` expression on the right-hand
// side is what splits each panel into its own chunk, so this file is the only
// place that knows the per-type chunk boundary.
// -----------------------------------------------------------------------------

const MapPanel = React.lazy(() => import('./MapPanel'))
const KanbanPanel = React.lazy(() => import('./KanbanPanel'))
const TerminalPanel = React.lazy(() => import('./TerminalPanel'))
const EditorPanel = React.lazy(() => import('./EditorPanel'))
const OutlinePanel = React.lazy(() => import('./OutlinePanel'))
const BrowserPanel = React.lazy(() => import('./BrowserPanel'))
const CanvasPanel = React.lazy(() => import('./CanvasPanel'))
const CateAgentPanel = React.lazy(() => import('../../agent/renderer/AgentPanel'))
const DocumentPanel = React.lazy(() => import('./DocumentPanel'))
const ExtensionPanel = React.lazy(() => import('./ExtensionPanel'))
const SearchPanel = React.lazy(() => import('./SearchPanel'))
const ContextReadoutPanel = React.lazy(() => import('./ContextReadoutPanel'))
const ArtifactPanel = React.lazy(() => import('./ArtifactPanel'))

// -----------------------------------------------------------------------------
// Renderer definition
// -----------------------------------------------------------------------------

/** Arguments accepted by panel factories. Each factory ignores fields it
 *  doesn't understand — e.g. the git factory ignores `filePath`. */
export interface PanelCreateArgs {
  workspaceId: string
  boardId?: string
  mapId?: string
  artifactId?: string
  canvasPoint?: Point
  placement?: PanelPlacement
  /** Editor only. */
  filePath?: string
  /** Outline only: editor panel whose document it describes. */
  sourceEditorPanelId?: string
  /** Browser only. */
  url?: string
  /** Browser only: which cookie jar the new panel runs in. Set to 'research'
   *  by agent-facing callers (REQ-027); UI callers leave it. */
  jar?: BrowserJar
  /** Terminal only. */
  initialInput?: string
  /** Document only. */
  documentType?: 'pdf' | 'docx' | 'image' | 'video' | 'audio'
  /** Extension only. */
  extensionId?: string
  /** Extension only — panel id within the extension's manifest. */
  extensionPanelId?: string
  /** Search only. */
  searchInitial?: import('../../shared/types').PanelSearchState
}

export interface RendererPanelDefinition extends SharedPanelDefinition {
  icon: PhosphorIcon | ComponentType<{ size?: number; className?: string }>
  /** React.lazy() wrapped panel component. Accepts the standard PanelProps
   *  plus optional per-type extras (filePath/url/zoomLevel) — the dispatcher
   *  reads those off the PanelState. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Component: LazyExoticComponent<ComponentType<any>>
  /** Spawn a fresh panel of this type into the workspace. Returns the new
   *  panelId or null if creation failed. */
  create: (args: PanelCreateArgs) => string | null
  props: (panel: PanelState, ctx: PanelRenderContext) => Record<string, unknown>
  /** The panel type's context contributor (Context Service REQ-006), or the
   *  literal `'none'` to opt out. Required on every type: a panel type
   *  without it fails typecheck (INV-10). */
  describeContext: ContextContributor | 'none'
}

export interface PanelRenderContext {
  workspaceId: string
  nodeId: string
  zoomLevel?: number
  renderPanelContent?: (panelId: string, nodeId: string, zoomLevel: number) => React.ReactNode
}

const baseProps = (panel: PanelState, ctx: PanelRenderContext): Record<string, unknown> => ({
  panelId: panel.id,
  workspaceId: ctx.workspaceId,
  nodeId: ctx.nodeId,
})

// -----------------------------------------------------------------------------
// Registry
// -----------------------------------------------------------------------------

export const PANEL_REGISTRY: Record<PanelType, RendererPanelDefinition> = {
  artifact: {
    describeContext: artifactContributor,
    ...PANEL_DEFINITIONS.artifact, icon: PANEL_ICONS.artifact, Component: ArtifactPanel,
    create: ({ workspaceId, artifactId, canvasPoint, placement }) => artifactId ? trackCreated('artifact', useAppStore.getState().createArtifact(workspaceId, artifactId, canvasPoint, placement)) : null,
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), artifactId: panel.artifactId }),
  },
  kanban: {
    describeContext: kanbanContributor,
    ...PANEL_DEFINITIONS.kanban, icon: PANEL_ICONS.kanban, Component: KanbanPanel,
    create: ({ workspaceId, boardId, canvasPoint, placement }) => trackCreated('kanban', useAppStore.getState().createKanban(workspaceId, boardId, canvasPoint, placement)),
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), boardId: panel.boardId }),
  },
  map: {
    describeContext: mapContributor,
    ...PANEL_DEFINITIONS.map, icon: PANEL_ICONS.map, Component: MapPanel,
    create: ({ workspaceId, mapId, canvasPoint, placement }) => trackCreated('map', useAppStore.getState().createMap(workspaceId, mapId, canvasPoint, placement)),
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), mapId: panel.mapId }),
  },
  terminal: {
    describeContext: terminalContributor,
    ...PANEL_DEFINITIONS.terminal,
    icon: PANEL_ICONS.terminal,
    Component: TerminalPanel,
    create: ({ workspaceId, canvasPoint, placement, initialInput }) =>
      trackCreated('terminal', useAppStore.getState().createTerminal(workspaceId, initialInput, canvasPoint, placement) || null),
    props: (panel, ctx) => ({
      ...baseProps(panel, ctx),
      codingAgentLaunch: panel.codingAgentLaunch,
    }),
  },
  browser: {
    describeContext: browserContributor,
    ...PANEL_DEFINITIONS.browser,
    icon: PANEL_ICONS.browser,
    Component: BrowserPanel,
    create: ({ workspaceId, canvasPoint, placement, url, jar }) =>
      trackCreated('browser', useAppStore.getState().createBrowser(workspaceId, url, canvasPoint, placement, undefined, jar) || null),
    props: (panel, ctx) => ({
      ...baseProps(panel, ctx),
      proxyUrl: panel.proxyUrl,
      browserJar: panel.browserJar,
      creatorActorId: panel.creatorActorId,
      tabs: panel.tabs,
      activeTabId: panel.activeTabId,
      zoomLevel: ctx.zoomLevel ?? 1,
    }),
  },
  editor: {
    describeContext: editorContributor,
    ...PANEL_DEFINITIONS.editor,
    icon: PANEL_ICONS.editor,
    Component: EditorPanel,
    create: ({ workspaceId, canvasPoint, placement, filePath }) =>
      trackCreated('editor', useAppStore.getState().createEditor(workspaceId, filePath, canvasPoint, placement) || null),
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), filePath: panel.filePath }),
  },
  outline: {
    describeContext: outlineContributor,
    ...PANEL_DEFINITIONS.outline,
    icon: PANEL_ICONS.outline,
    Component: OutlinePanel,
    create: () => null,
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), sourceEditorPanelId: panel.sourceEditorPanelId }),
  },
  canvas: {
    describeContext: canvasContributor,
    ...PANEL_DEFINITIONS.canvas,
    icon: PANEL_ICONS.canvas,
    Component: CanvasPanel,
    create: ({ workspaceId, canvasPoint, placement }) =>
      trackCreated('canvas', useAppStore.getState().createCanvas(workspaceId, canvasPoint, placement) || null),
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), renderPanelContent: ctx.renderPanelContent }),
  },
  cateAgent: {
    describeContext: cateAgentContributor,
    ...PANEL_DEFINITIONS.cateAgent,
    icon: PANEL_ICONS.cateAgent,
    Component: CateAgentPanel,
    create: ({ workspaceId, canvasPoint, placement }) =>
      trackCreated('cateAgent', useAppStore.getState().createCateAgent(workspaceId, canvasPoint, placement) || null),
    props: baseProps,
  },
  document: {
    describeContext: documentContributor,
    ...PANEL_DEFINITIONS.document,
    icon: PANEL_ICONS.document,
    Component: DocumentPanel,
    create: ({ workspaceId, canvasPoint, placement, filePath, documentType }) =>
      trackCreated('document', useAppStore.getState().createDocument(workspaceId, filePath, documentType, canvasPoint, placement) || null),
    props: (panel, ctx) => ({ ...baseProps(panel, ctx), filePath: panel.filePath }),
  },
  search: {
    describeContext: searchContributor,
    ...PANEL_DEFINITIONS.search,
    icon: PANEL_ICONS.search,
    Component: SearchPanel,
    create: ({ workspaceId, canvasPoint, placement, searchInitial }) =>
      searchInitial
        ? trackCreated('search', useAppStore.getState().createSearch(workspaceId, searchInitial, canvasPoint, placement) || null)
        : null,
    props: baseProps,
  },
  contextReadout: {
    // The pinned readout is transparent to capture (REQ-021): it opts out.
    describeContext: 'none',
    ...PANEL_DEFINITIONS.contextReadout,
    icon: PANEL_ICONS.contextReadout,
    Component: ContextReadoutPanel,
    create: ({ workspaceId, canvasPoint, placement }) =>
      trackCreated('contextReadout', useAppStore.getState().createContextReadout(workspaceId, canvasPoint, placement) || null),
    props: baseProps,
  },
  extension: {
    describeContext: extensionContributor,
    ...PANEL_DEFINITIONS.extension,
    icon: PANEL_ICONS.extension,
    Component: ExtensionPanel,
    create: ({ workspaceId, canvasPoint, placement, extensionId, extensionPanelId }) =>
      extensionId && extensionPanelId
        ? trackCreated('extension', useAppStore.getState().createExtensionPanel(workspaceId, extensionId, extensionPanelId, canvasPoint, placement) || null)
        : null,
    props: (panel, ctx) => ({
      ...baseProps(panel, ctx),
      extensionId: panel.extensionId,
      extensionPanelId: panel.extensionPanelId,
      extensionItemId: panel.extensionItemId,
      extensionRecordId: panel.extensionRecordId,
    }),
  },
}

/** Wrap a create() result with an anonymous usage signal. Lives on the registry
 *  path (command palette, toolbar, welcome screen) — the user-initiated creation
 *  surface — so session restore (which calls appStore.createX directly) does not
 *  inflate the counts. No-ops when the panel wasn't created. */
function trackCreated(type: PanelType, id: string | null): string | null {
  if (id) {
    try { window.electronAPI?.trackFeatureUsed?.('panel_created', { type }) } catch { /* noop */ }
  }
  return id
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** Lookup the renderer definition for a panel type. Falls back to the editor
 *  definition for unknown values so the UI degrades to a sensible default
 *  rather than blowing up. */
export function getPanelDef(type: PanelType | string): RendererPanelDefinition {
  return PANEL_REGISTRY[type as PanelType] ?? PANEL_REGISTRY.editor
}

/** Render the component for a panel. Reads the panel's per-type extras off
 *  the panel state itself, so callers don't need to know which extras any
 *  given type expects. Caller wraps in <Suspense> at the boundary it wants. */
export function renderPanelComponent(
  panel: PanelState,
  ctx: PanelRenderContext,
): React.ReactElement | null {
  const def = PANEL_REGISTRY[panel.type]
  if (!def) return null
  const { Component } = def
  const props = def.props(panel, ctx) as PanelProps & Record<string, unknown>
  // Wrap every panel in its own error boundary so a render error in one panel
  // fails in place rather than collapsing the whole window through the single
  // top-level boundary. Keyed by panel id so a reused slot resets cleanly.
  return React.createElement(
    PanelErrorBoundary,
    { panelType: panel.type, panelId: panel.id },
    React.createElement(Component, { ...props, key: panel.id }),
  )
}
