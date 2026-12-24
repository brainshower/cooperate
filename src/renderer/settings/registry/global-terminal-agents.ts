import { CLI_PERMISSIONS, cliPermissionAnchor } from '../../../shared/cliPermissions'
import type { SettingEntry } from './types'
export const globalTerminalAgents = [
  {
    screen: 'global',
    section: 'terminal-agents',
    kind: 'row',
    anchor: 'let-terminal-agents-control-cooperate',
    labelKey: 'settings:terminalAgents.enable.label',
    descriptionKey: 'settings:terminalAgents.enable.description',
  },
  {
    screen: 'global',
    section: 'terminal-agents',
    kind: 'group',
    anchor: 'permissions',
    keywordsKey: 'settings:terminalAgents.permissions.keywords',
    labelKey: 'settings:terminalAgents.permissions.title',
    descriptionKey: 'settings:terminalAgents.permissions.description',
  },
  ...CLI_PERMISSIONS.flatMap((surface) =>
    [surface.read, surface.navigate, surface.control].flatMap((cell) =>
      cell
        ? [
            {
              screen: 'global' as const,
              section: 'terminal-agents' as const,
              kind: 'row' as const,
              anchor: cliPermissionAnchor(cell.key),
              group: 'permissions',
              labelKey: surface.labelKey,
              descriptionKey: cell.detailKey,
            },
          ]
        : []
    )
  ),
] as const satisfies readonly SettingEntry[]
