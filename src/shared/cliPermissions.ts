// =============================================================================
// CLI permission matrix — the single source of truth for what the first-party
// `cate` CLI may do, shared by the main-process gate (cateApiHandlers) and the
// settings UI (Global Settings → Terminal agents).
//
// Shape: surface (row) × access level (column). Read observes, Control acts.
// Each cell is one boolean setting; a method is matched to its cell by
// namespace prefix, and anything in a covered namespace that is not listed as a
// read method counts as control — so a NEW verb lands in the stricter cell
// rather than escaping the matrix.
//
// This is the fine-grained first-party layer on top of the extension scope
// system (see requiredScopeFor / GRANTED_SCOPES): scopes say which namespaces a
// caller may touch at all, permissions say which half of a namespace the user
// has allowed the CLI. Extensions are unaffected — they are governed by their
// manifest scopes plus consent prompts.
// =============================================================================

import { englishText, t, type AppKey } from './i18n'
import { cliText } from './i18n/cliText'
import type { AppSettings } from './types'
import { ACTIVE_TOOLS } from './toolManifest'
import { DATA_READ_COMMANDS } from './dataCommands'
import { EXTENSION_COMMANDS, EXTENSION_COMMAND_NAMES } from './extensionCommands'
import { agentBrowserCommandAccess, validateAgentBrowserCommand } from './agentBrowserCommand'

export type CliPermissionKey = Extract<
  keyof AppSettings,
  | 'cliBrowserReadEnabled'
  | 'cliBrowserNavigateEnabled'
  | 'cliBrowserControlEnabled'
  | 'cliTerminalReadEnabled'
  | 'cliTerminalInputEnabled'
  | 'cliPanelReadEnabled'
  | 'cliPanelControlEnabled'
  | 'cliEditorReadEnabled'
  | 'cliEditorControlEnabled'
  | 'cliNotifyEnabled'
  | 'cliAgentReadEnabled'
  | 'cliAgentControlEnabled'
  | 'cliWorkspaceReadEnabled'
  | 'cliSearchEnabled'
  | 'cliToolsReadEnabled'
  | 'cliToolsControlEnabled'
>

export interface CliPermissionCell {
  key: CliPermissionKey
  /** The column id. Its display name comes from `cliAccessLabel`. Navigate sits
   *  between Read and Control: it changes which page is shown but cannot submit. */
  access: 'Read' | 'Navigate' | 'Control'
  /** Stable error slug returned when this cell is off. */
  code: string
  /** Resource key of what the cell allows, shown as the cell's tooltip in settings. */
  detailKey: AppKey
}

export interface CliPermissionSurface {
  /** Stable row id. */
  id: string
  /** Resource key of the row label in the matrix, and the first half of the error text. */
  labelKey: AppKey
  descriptionKey?: AppKey
  /** cate.* method prefixes this row governs. */
  prefixes: string[]
  /** Methods under those prefixes that only observe. Everything else is control. */
  readMethods: string[]
  /** Methods that change what is displayed but cannot submit. Optional: only the
   *  Browser row has a middle tier. Everything not listed here or in
   *  readMethods is control, so a new method fails into the stricter cell. */
  navigateMethods?: string[]
  read?: CliPermissionCell
  navigate?: CliPermissionCell
  control?: CliPermissionCell
}

/** The matrix columns, in order of increasing capability. Derived from here by
 *  both the settings UI and the denial errors so the two cannot drift. */
export const CLI_ACCESS_LEVELS = ['Read', 'Navigate', 'Control'] as const
export type CliAccessLevel = (typeof CLI_ACCESS_LEVELS)[number]

const CLI_ACCESS_LABEL_KEYS = {
  Read: 'settings:terminalAgents.access.read',
  Navigate: 'settings:terminalAgents.access.navigate',
  Control: 'settings:terminalAgents.access.control',
} as const satisfies Record<CliAccessLevel, AppKey>

/** The column heading for an access level. */
export function cliAccessLabel(access: CliAccessLevel): string {
  return t(CLI_ACCESS_LABEL_KEYS[access])
}

/** The cell a surface exposes for a column, or undefined when it has none —
 *  Notifications has no read cell, and only Browser has a navigate cell. */
export function cliPermissionCellFor(
  surface: CliPermissionSurface,
  access: CliAccessLevel,
): CliPermissionCell | undefined {
  if (access === 'Read') return surface.read
  if (access === 'Navigate') return surface.navigate
  return surface.control
}

export const CLI_PERMISSIONS: CliPermissionSurface[] = [
  {
    id: 'browser',
    labelKey: 'settings:terminalAgents.surfaces.browser',
    prefixes: ['cate.browser.'],
    // Observation only. Anything that can change the page, the guest's
    // environment, or the machine's clipboard is control — including
    // `evaluate`, which cannot be proven read-only from its text.
    readMethods: [
      'cate.browser.search',
      'cate.browser.readCommand',
      'cate.browser.tabs',
    ],
    // Group B (REQ-018): CLI subcommands intercepted before the argv
    // passthrough, classified by the host method each dispatches. These must be
    // listed explicitly — they are not read methods, so leaving them out would
    // silently drop them into Control and contradict the mapping table.
    navigateMethods: [
      'cate.browser.open',      // open, navigate, new-panel
      'cate.browser.tabNew',
      'cate.browser.tabSelect',
      'cate.browser.tabClose',
      'cate.browser.viewport',
      'cate.browser.resize',
    ],
    read: {
      key: 'cliBrowserReadEnabled',
      access: 'Read',
      code: 'browser-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliBrowserReadEnabled',
    },
    navigate: {
      key: 'cliBrowserNavigateEnabled',
      access: 'Navigate',
      code: 'browser-navigate-disabled',
      detailKey: 'settings:terminalAgents.cells.cliBrowserNavigateEnabled',
    },
    control: {
      key: 'cliBrowserControlEnabled',
      access: 'Control',
      code: 'browser-control-disabled',
      detailKey: 'settings:terminalAgents.cells.cliBrowserControlEnabled',
    },
  },
  {
    id: 'workspace',
    labelKey: 'settings:terminalAgents.surfaces.workspace',
    prefixes: ['cate.workspace.'],
    readMethods: ['cate.workspace.get', 'cate.workspace.search', 'cate.workspace.read', 'cate.workspace.status', 'cate.workspace.outline', 'cate.workspace.chatSearch'],
    read: {
      key: 'cliWorkspaceReadEnabled', access: 'Read', code: 'workspace-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliWorkspaceReadEnabled',
    },
  },
  {
    id: 'terminal',
    labelKey: 'settings:terminalAgents.surfaces.terminal',
    prefixes: ['cate.terminal.'],
    readMethods: ['cate.terminal.read'],
    read: {
      key: 'cliTerminalReadEnabled',
      access: 'Read',
      code: 'terminal-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliTerminalReadEnabled',
    },
    control: {
      key: 'cliTerminalInputEnabled',
      access: 'Control',
      code: 'terminal-input-disabled',
      detailKey: 'settings:terminalAgents.cells.cliTerminalInputEnabled',
    },
  },
  {
    id: 'panels',
    labelKey: 'settings:terminalAgents.surfaces.panels',
    // canvas.createPanel is the host method behind `cate panel create`, so the
    // canvas namespace belongs to this row too.
    prefixes: ['cate.panel.', 'cate.canvas.'],
    readMethods: [
      'cate.panel.list',
      'cate.panel.claims',
      'cate.panel.find',
      'cate.panel.history',
      'cate.panel.messages',
      'cate.panel.target.current',
      'cate.panel.target.set',
      'cate.panel.target.clear',
    ],
    read: {
      key: 'cliPanelReadEnabled',
      access: 'Read',
      code: 'panel-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliPanelReadEnabled',
    },
    control: {
      key: 'cliPanelControlEnabled',
      access: 'Control',
      code: 'panel-control-disabled',
      detailKey: 'settings:terminalAgents.cells.cliPanelControlEnabled',
    },
  },
  {
    id: 'editor',
    labelKey: 'settings:terminalAgents.surfaces.editor',
    prefixes: ['cate.editor.'],
    readMethods: [],
    read: {
      key: 'cliEditorReadEnabled',
      access: 'Read',
      code: 'editor-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliEditorReadEnabled',
    },
    control: {
      key: 'cliEditorControlEnabled',
      access: 'Control',
      code: 'editor-control-disabled',
      detailKey: 'settings:terminalAgents.cells.cliEditorControlEnabled',
    },
  },
  {
    id: 'notifications',
    labelKey: 'settings:terminalAgents.surfaces.notifications',
    prefixes: ['cate.ui.'],
    readMethods: [],
    control: {
      key: 'cliNotifyEnabled',
      access: 'Control',
      code: 'notify-disabled',
      detailKey: 'settings:terminalAgents.cells.cliNotifyEnabled',
    },
  },
  {
    id: 'agents',
    labelKey: 'settings:terminalAgents.surfaces.agents',
    prefixes: ['cate.codingAgent.', 'cate.actor.', 'cate.agent.', 'cate.ask.', 'cate.lock.', 'cate.artifact.', 'cate.data.', 'cate.extension.', ...ACTIVE_TOOLS.filter(([, tool]) => tool.permissions.control === 'cliAgentControlEnabled').map(([, tool]) => `${tool.hostNamespace}.`)],
    readMethods: [
      'cate.artifact.list',
      'cate.artifact.screenshot',
      'cate.artifact.changes',
      // Extension data and the extension commands: the reads, straight from the command tables.
      ...DATA_READ_COMMANDS.map(command => `cate.data.${command}`),
      ...EXTENSION_COMMAND_NAMES.filter(command => EXTENSION_COMMANDS[command].access === 'read').map(command => `cate.extension.${command}`),
      'cate.codingAgent.list',
      'cate.codingAgent.wait',
      'cate.codingAgent.inspect',
      'cate.codingAgent.review',
      'cate.lock.list',
      'cate.actor.whoami',
      'cate.agent.wait',
      'cate.agent.overview',
      'cate.actor.list',
      'cate.actor.capabilities',
      'cate.actor.status',
      'cate.actor.history',
    ],
    read: {
      key: 'cliAgentReadEnabled',
      access: 'Read',
      code: 'agent-read-disabled',
      detailKey: 'settings:terminalAgents.cells.cliAgentReadEnabled',
    },
    control: {
      key: 'cliAgentControlEnabled',
      access: 'Control',
      code: 'agent-control-disabled',
      detailKey: 'settings:terminalAgents.cells.cliAgentControlEnabled',
    },
  },
  {
    // Search is its own surface, not a Browser cell (REQ-014): it makes an
    // outbound network call on the user's account and costs money per query,
    // which is not observation of a page. One cell, in the acting column — the
    // same shape Notifications has.
    id: 'search',
    labelKey: 'settings:terminalAgents.surfaces.search',
    prefixes: ['cate.search.'],
    readMethods: [],
    control: {
      key: 'cliSearchEnabled',
      access: 'Control',
      code: 'search-disabled',
      detailKey: 'settings:terminalAgents.cells.cliSearchEnabled',
    },
  },
  {
    id: 'externalTools',
    labelKey: 'externalTools:section.title',
    descriptionKey: 'externalTools:permissions.description',
    prefixes: ['cate.tools.'],
    readMethods: ['cate.tools.list', 'cate.tools.describe'],
    read: { key: 'cliToolsReadEnabled', access: 'Read', code: 'cli-tools-read-disabled', detailKey: 'externalTools:permissions.read' },
    control: { key: 'cliToolsControlEnabled', access: 'Control', code: 'cli-tools-control-disabled', detailKey: 'externalTools:permissions.control' },
  },
]

/** The cell governing `method`, or undefined when no row covers its namespace
 *  (those methods are governed by scopes alone). A method under a covered
 *  namespace that is not a listed read method resolves to that row's control
 *  cell — new verbs fail into the stricter half. */
export function cliPermissionForMethod(method: string): CliPermissionCell | undefined {
  for (const surface of CLI_PERMISSIONS) {
    if (!surface.prefixes.some((p) => method.startsWith(p))) continue
    // Order matters and is the fail-into-stricter property (REQ-019): both
    // lookups are allowlists, so anything unlisted falls through to control.
    if (surface.readMethods.includes(method)) return surface.read
    if (surface.navigateMethods?.includes(method)) return surface.navigate
    // A row without the matching cell (e.g. Notifications has no read half)
    // leaves the method ungated rather than permanently denied.
    return surface.control
  }
  return undefined
}

/** Request-aware variant used by the first-party gate. It prevents a caller
 * from placing an acting native command inside the read-only method envelope. */
export function cliPermissionForRequest(
  method: string,
  args: unknown,
): CliPermissionCell | undefined {
  if (method === 'cate.browser.readCommand') {
    const browser = CLI_PERMISSIONS[0]
    try {
      const raw = args && typeof args === 'object'
        ? (args as { command?: unknown }).command
        : undefined
      const access = agentBrowserCommandAccess(validateAgentBrowserCommand(raw))
      // Three-way, but only ever downward from the envelope's nominal Read: a
      // Navigate verb in a read envelope resolves to Navigate, an acting one to
      // Control. Nothing here can promote a verb toward Read.
      if (access === 'Navigate') return browser.navigate ?? browser.control
      if (access === 'Control') return browser.control
    } catch {
      // Malformed or unparseable argv resolves to the strictest cell (REQ-020).
      return browser.control
    }
  }
  return cliPermissionForMethod(method)
}

/** The cell owning a setting key. Every key in CliPermissionKey has one. */
export function cliPermissionCellByKey(key: CliPermissionKey): CliPermissionCell {
  for (const surface of CLI_PERMISSIONS) {
    for (const access of CLI_ACCESS_LEVELS) {
      const cell = cliPermissionCellFor(surface, access)
      if (cell?.key === key) return cell
    }
  }
  // eslint-disable-next-line messages/no-hardcoded-message -- a missing permission cell is a programming error
  throw new Error(`no CLI permission cell for ${key}`)
}

/** Error returned when a cell is off. Names the cell so the caller can fix it.
 *  It goes to the CLI and to agents, and the CLI reads its `code: ` prefix, so
 *  it is fixed English whatever the display language or the pseudo switch. */
export function cliPermissionDenied(cell: CliPermissionCell): string {
  return cliText('app.permissionDenied', { code: cell.code, ...cliPermissionLabels(cell) })
}

/** The same display labels used by the permission grid and its refusal text. */
export function cliPermissionLabels(cell: CliPermissionCell): { surface: string; access: string } {
  const surface=CLI_PERMISSIONS.find(row=>row.read===cell || row.navigate===cell || row.control===cell)
  return {
    surface: surface ? englishText({key:surface.labelKey}) : String(undefined),
    access: englishText({key:CLI_ACCESS_LABEL_KEYS[cell.access]}),
  }
}

/** Stable settings anchor for a permission cell, independent of its wording. */
export function cliPermissionAnchor(key: CliPermissionKey): string {
  for (const surface of CLI_PERMISSIONS) {
    for (const cell of [surface.read, surface.navigate, surface.control]) {
      if (cell?.key === key) {
        const anchor = surface.id === 'externalTools' ? 'external-tools' : surface.id
        return `${anchor}-${cell.access.toLowerCase()}`
      }
    }
  }
  return key
}
