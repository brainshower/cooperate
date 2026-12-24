import { EDIT_NAMES } from './fileEditTools'
import { t } from './i18n'
// Labels are resource keys, resolved when the lines are built for display.
export const CAPABILITY_MAPPING = [
  { key: 'files', labelKey: 'context:owner.capabilities.files.allowed', deniedKey: 'context:owner.capabilities.files.denied', matches: (tool: string) => EDIT_NAMES.has(tool) },
  { key: 'browser', labelKey: 'context:owner.capabilities.browser.allowed', deniedKey: 'context:owner.capabilities.browser.denied', matches: (tool: string) => tool.startsWith('browser_') },
  { key: 'boards', labelKey: 'context:owner.capabilities.boards.allowed', deniedKey: 'context:owner.capabilities.boards.denied', matches: (tool: string) => tool.startsWith('board_') },
  { key: 'maps', labelKey: 'context:owner.capabilities.maps.allowed', deniedKey: 'context:owner.capabilities.maps.denied', matches: (tool: string) => tool.startsWith('map_') && !['map_read', 'map_search', 'map_changes'].includes(tool) },
  { key: 'ask', labelKey: 'context:owner.capabilities.ask.allowed', deniedKey: 'context:owner.capabilities.ask.denied', matches: (tool: string) => tool === 'ask_user' },
  { key: 'spawn', labelKey: 'context:owner.capabilities.spawn.allowed', deniedKey: 'context:owner.capabilities.spawn.denied', matches: (tool: string) => tool === 'spawn_agent' },
] as const

/** Runtime launch tools and grants only; role files are never read by presentation. */
export function capabilityLines(allowedTools: readonly string[], grants: readonly string[]) {
  return CAPABILITY_MAPPING.map(({ key, labelKey, deniedKey, matches }) => {
    const allowed = allowedTools.some(matches) && (key !== 'spawn' || grants.includes('spawn'))
    return { key, label: t(allowed ? labelKey : deniedKey), allowed }
  })
}
