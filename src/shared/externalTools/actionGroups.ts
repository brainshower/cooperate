import { GALLERY } from './gallery'
import type { ActionGroup, ActionInfo, ActionSetting, ToolRecord } from './types'

const SENDS = /(?:^|[^a-z0-9])(?:send|publish|post|pay|transfer)(?:$|[^a-z0-9])/i
const DELETES = /(?:^|[^a-z0-9])(?:delete|remove|destroy|trash|drop|purge)(?:$|[^a-z0-9])/i
const READS = /(?:^|[^a-z0-9])(?:get|list|search|read)(?:$|[^a-z0-9])/i
const FIGMA_READS = new Set(['get_design_context', 'get_variable_defs', 'get_screenshot', 'get_metadata', 'get_code_connect_map', 'get_figjam', 'whoami'])

export function isFigmaWrite(tool: ToolRecord, action: ActionInfo): boolean {
  return tool.galleryId === 'figma' && !FIGMA_READS.has(action.name)
}

export function isDestructiveAction(action: ActionInfo) {
  return action.hints?.destructiveHint === true || DELETES.test(action.name)
}

export function defaultActionGroup(action: ActionInfo): ActionGroup {
  if (action.hints) {
    if (action.hints.destructiveHint) return 'sends'
    if (action.hints.readOnlyHint) return 'reads'
    return 'changes'
  }
  if (SENDS.test(action.name) || isDestructiveAction(action)) return 'sends'
  if (READS.test(action.name)) return 'reads'
  return 'changes'
}

export function isCatchAll(action: ActionInfo): boolean {
  const text = `${action.name.replace(/[_-]/g, ' ')} ${action.description ?? ''}`
  const props = action.inputSchema.properties
  const freeRequest = !!props && typeof props === 'object' && ('method' in props || 'url' in props)
  return /\b(run any|raw|execute)\b/i.test(text) || (/\brequest\b/i.test(text) && freeRequest)
}

export function actionPolicy(tool: ToolRecord, action: ActionInfo): {
  group: ActionGroup
  setting: ActionSetting
  forcedOff: boolean
  catchAll: boolean
} {
  const saved = Object.hasOwn(tool.actions, action.name) ? tool.actions[action.name] : undefined
  const group = saved?.group ?? defaultActionGroup(action)
  const forcedOff = isFigmaWrite(tool, action)
  const catchAll = isCatchAll(action)
  const gallery = GALLERY.find(entry => entry.id === tool.galleryId)
  const override = gallery?.settingOverrides?.[action.name]
  const setting = forcedOff ? 'off' : saved?.setting ?? override ?? (group === 'sends' || catchAll ? 'ask' : 'on')
  return { group, setting, forcedOff, catchAll }
}
