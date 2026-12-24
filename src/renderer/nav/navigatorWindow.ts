// Electron embeds the same-origin child document in the existing Navigator.
import { navigatorFrameName } from '../../shared/navigator'
import { openChildWindow, type OpenedChildWindow } from '../lib/childWindow'

export { mirrorDocument } from '../lib/childWindow'

export type OpenedNavigator = OpenedChildWindow

export function openNavigatorWindow(generation: number, title: string): OpenedNavigator | null {
  return openChildWindow(navigatorFrameName(generation), '', title, 'data-navigator-root')
}
