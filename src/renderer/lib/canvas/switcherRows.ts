// =============================================================================
// switcherRows — what a switcher row shows for an item (Phase 13 REQ-017,
// Build Spec B.5 / C-5): icon, icon colour, title and locator. Pure over an
// injected context so the locator table is unit-tested; `rowContextFor`
// builds the real context from the stores.
// =============================================================================

import { activeBrowserTab, isStartPageUrl, type PanelState } from '../../../shared/types'
import { panelIconFor, type PanelIcon } from '../../panels/panelIcons'
import { panelRowLabel } from '../panelTitle'
import { currentAgentWindowGoal } from '../agent/agentWindowTitle'
import { abbreviateLocalPath, relativeDisplayPath } from '../fs/displayPath'
import { LOCAL_RUNTIME_ID, parseLocator } from '../../../shared/runtimeLocator'
import type { SwitcherItem } from './switcherItems'
import { extensionGlyph } from '../../extensions/extensionIdentity'
import { panelFavicon } from '../../panels/browserUrl'

export type SwitcherIcon =
  /** A browser tab: its favicon, or BrowserFavicon's muted globe when absent. */
  | { kind: 'favicon'; src?: string }
  /** PANEL_ICONS[type] in its --panel-* token colour. */
  | { kind: 'panel'; Icon: PanelIcon; color: string }

export interface SwitcherRowData {
  icon: SwitcherIcon
  title: string
  locator: string
}

export interface RowContext {
  /** The workspace root locator; file locators are shown relative to it. */
  rootPath?: string
  /** A terminal's working directory (read at ptyIdForPanel), or null. */
  terminalCwd: (panelId: string) => string | null
  /** The Cate Agent panel's active conversation title, or null. */
  agentTitle: (panelId: string) => string | null
  /** The backing folder of a file-backed tool panel (board, map), or null. */
  toolPath: (panel: PanelState) => string | null
  /** The workspace is on a server: a page icon shows only when main fetched
   *  it through the server (phase 23 INV-03). */
  remote?: boolean
}

/** Icon colours are the theme-aware --panel-* tokens (Build Spec B.5, D-1),
 *  never the dock tab's fixed Tailwind tints. */
export const PANEL_ICON_COLORS: Record<PanelState['type'], string> = {
  terminal: 'var(--panel-terminal)',
  browser: 'var(--panel-browser)',
  editor: 'var(--panel-editor)',
  document: 'var(--panel-editor)',
  canvas: 'var(--panel-canvas)',
  kanban: 'var(--panel-kanban)',
  map: 'var(--panel-map)',
  search: 'var(--panel-search)',
  cateAgent: 'rgb(var(--agent-rgb))',
  extension: 'var(--panel-extension)',
  outline: 'var(--panel-outline)',
  contextReadout: 'var(--panel-context)',
  artifact: 'var(--panel-artifact)',
}

const HOME = typeof process !== 'undefined' && process.env?.HOME ? process.env.HOME : null

function withTilde(path: string): string {
  if (HOME && (path === HOME || path.startsWith(HOME + '/'))) return '~' + path.slice(HOME.length)
  return abbreviateLocalPath(path)
}

function directoryOf(locator: string): string {
  const { runtimeId, path } = parseLocator(locator)
  const sep = runtimeId === LOCAL_RUNTIME_ID && path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const index = path.lastIndexOf(sep)
  return index <= 0 ? (index === 0 ? sep : '') : path.slice(0, index)
}

/** A folder relative to the workspace root; outside it, absolute with `~`. */
function folderLocator(folder: string, rootPath: string | undefined): string {
  if (!folder) return ''
  if (rootPath) {
    const root = parseLocator(rootPath).path.replace(/\/+$/, '')
    const plain = parseLocator(folder).path
    if (plain === root) return ''
    const relative = relativeDisplayPath(folder, rootPath)
    if (relative !== plain) return relative
  }
  return withTilde(parseLocator(folder).path)
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return ''
  }
}

export function switcherLocator(_item: SwitcherItem, panel: PanelState, ctx: RowContext): string {
  switch (panel.type) {
    case 'browser': {
      const page = activeBrowserTab(panel)
      return page && !isStartPageUrl(page.url) ? hostOf(page.url) : ''
    }
    case 'editor':
    case 'document':
      return panel.filePath ? folderLocator(directoryOf(panel.filePath), ctx.rootPath) : ''
    case 'terminal': {
      const cwd = ctx.terminalCwd(panel.id)
      return cwd ? withTilde(cwd) : ''
    }
    case 'cateAgent':
      return ctx.agentTitle(panel.id) ?? ''
    case 'kanban':
    case 'map':
    case 'search': {
      const path = ctx.toolPath(panel) ?? (panel.filePath ? directoryOf(panel.filePath) : null)
      return path ? folderLocator(path, ctx.rootPath) : ''
    }
    default:
      return ''
  }
}

export function switcherTitle(_item: SwitcherItem, panel: PanelState): string {
  const page = panel.type === 'browser' ? activeBrowserTab(panel) : undefined
  if (page && !isStartPageUrl(page.url)) return page.title || page.url
  return (panel.type === 'cateAgent' ? currentAgentWindowGoal(panel.id) : null) ?? panelRowLabel(panel)
}

export function switcherIcon(_item: SwitcherItem, panel: PanelState, remote = false): SwitcherIcon {
  if (panel.type === 'browser') {
    return { kind: 'favicon', src: panelFavicon(activeBrowserTab(panel)?.favicon, remote) }
  }
  // An extension's row carries the extension's own icon, muted once it is removed (Extensions C-1).
  if (panel.type === 'extension') {
    const { Icon, removed } = extensionGlyph(panel.extensionId)
    return { kind: 'panel', Icon, color: removed ? 'var(--text-muted)' : PANEL_ICON_COLORS.extension }
  }
  // A terminal keeps the Terminal glyph even while an agent CLI runs in it.
  return { kind: 'panel', Icon: panelIconFor(panel), color: PANEL_ICON_COLORS[panel.type] }
}

/** Everything SwitcherRow renders for one item. */
export function switcherRowData(item: SwitcherItem, panel: PanelState, ctx: RowContext): SwitcherRowData {
  return { icon: switcherIcon(item, panel, ctx.remote === true), title: switcherTitle(item, panel), locator: switcherLocator(item, panel, ctx) }
}
