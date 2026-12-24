import { englishT } from '../../shared/i18n'
// =============================================================================
// Control (REQ-041): any agent reads any item; changing one needs to be among
// its controllers. The user, and a panel acting for the user, never need it.
// =============================================================================

import { refusal, type DataRefusal, type ItemFile } from '../../shared/extensionData'
import type { DataCaller } from './types'

export function inControl(caller: DataCaller, item: Pick<ItemFile, 'controllers'> & Partial<Pick<ItemFile, 'id'>>): boolean {
  return caller.kind !== 'agent' || item.controllers.includes(caller.id) || (item.id !== undefined && caller.selectedItem?.(item.id) === true)
}

export function controlRefusal(caller: DataCaller, item: Pick<ItemFile, 'controllers' | 'id' | 'name'>): DataRefusal | null {
  if (inControl(caller, item)) return null
  return refusal('not-in-control', englishT('extensions:itemControl.joinFirst', { item: String(item.name), itemId: String(item.id), command: String(item.id) }))
}

/** `item.yaml` controllers with one more agent. */
export function withController(controllers: readonly string[], actorId: string): string[] {
  return controllers.includes(actorId) ? [...controllers] : [...controllers, actorId]
}
