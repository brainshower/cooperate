import { defaultShortcutsFor, type ShortcutAction, type ShortcutPlatform, type StoredShortcut } from '../../shared/types'
import { platformKeyLabel } from '../../shared/shortcutPlatform'
import { t } from '../../shared/i18n'

export type HelpAction = ShortcutAction | 'globalSettings' | 'closeWindow' | 'fullScreen'
type TextId = keyof typeof import('../../shared/i18n/locales/en/dialogs.json').quickView
type Row = { id: TextId } & (
  | { commands: ShortcutAction[]; still?: boolean; developer?: boolean }
  | { gesture: 'navigate' | 'pan' | 'drag' }
  | { mac: string[]; other: string[]; action?: HelpAction }
)

export const groups: { id: TextId; rows: Row[] }[] = [
  { id: 'startHere', rows: [
    { id: 'commandPalette', commands: ['commandPalette'] },
    { id: 'toggleSearch', commands: ['toggleSearch'] },
    { id: 'zoomToFit', commands: ['zoomToFit'] },
    { id: 'zoomToSelection', commands: ['zoomToSelection'] },
    { id: 'move', gesture: 'navigate' },
    { id: 'pan', gesture: 'drag' },
    { id: 'toggleMinimap', commands: ['toggleMinimap'] },
    { id: 'newAgent', commands: ['newAgent'] },
    { id: 'newBrowser', commands: ['newBrowser'] },
    { id: 'newEditor', commands: ['newEditor'] },
    { id: 'releaseToCanvas', commands: ['releaseToCanvas'], still: true },
  ] },
  { id: 'moving', rows: [
    { id: 'zoomToFit', commands: ['zoomToFit'] },
    { id: 'zoomToSelection', commands: ['zoomToSelection'] },
    { id: 'zoomToPointer', commands: ['zoomToPointer'] },
    { id: 'fitToContents', commands: ['fitToContents'] },
    { id: 'zoomIn', commands: ['zoomIn', 'zoomOut', 'zoomReset'] },
    { id: 'move', gesture: 'navigate' },
    { id: 'pan', gesture: 'pan' },
    { id: 'toggleTool', commands: ['toggleTool'] },
    { id: 'tidyUp', commands: ['tidyUp'] },
    { id: 'fitSection', commands: ['fitSection'] },
  ] },
  { id: 'creating', rows: [
    { id: 'newAgent', commands: ['newAgent'] },
    { id: 'newBrowser', commands: ['newBrowser'] },
    { id: 'newEditor', commands: ['newEditor'] },
    { id: 'newCanvas', commands: ['newCanvas'] },
    { id: 'newTerminal', commands: ['newTerminal'] },
    { id: 'newWorkspace', commands: ['newWorkspace'] },
    { id: 'openWorkspace', commands: ['openWorkspace'] },
  ] },
  { id: 'finding', rows: [
    { id: 'commandPalette', commands: ['commandPalette'] },
    { id: 'toggleSearch', commands: ['toggleSearch'] },
    { id: 'toggleSidebar', commands: ['toggleSidebar'] },
    { id: 'toggleMinimap', commands: ['toggleMinimap'] },
    { id: 'interfaceBigger', commands: ['interfaceBigger', 'interfaceSmaller', 'interfaceReset'] },
    { id: 'globalSettings', mac: ['⌘,'], other: ['Ctrl+,'], action: 'globalSettings' },
    { id: 'workspaceConfiguration', commands: ['workspaceConfiguration'] },
    { id: 'shortcutHelp', commands: ['shortcutHelp'] },
  ] },
  { id: 'ai', rows: [
    { id: 'quickChat', commands: ['quickChat'] },
    { id: 'voiceNew', commands: ['voiceNew'] },
    { id: 'voiceContinue', commands: ['voiceContinue'] },
    { id: 'dictate', commands: ['dictate'] },
    { id: 'showRelated', commands: ['showRelated'] },
    { id: 'contextCopy', commands: ['contextCopy'] },
    { id: 'contextReadout', commands: ['contextReadout'], developer: true },
    { id: 'contextFlag', commands: ['contextFlag'], developer: true },
  ] },
  { id: 'windows', rows: [
    { id: 'focusNext', commands: ['focusNext', 'focusPrevious'] },
    { id: 'nextTab', commands: ['nextTab', 'previousTab'] },
    { id: 'enter', mac: ['Enter'], other: ['Enter'] },
    { id: 'releaseToCanvas', commands: ['releaseToCanvas'], still: true },
    { id: 'closePanel', commands: ['closePanel'] },
    { id: 'deleteNode', commands: ['deleteNode'] },
    { id: 'nextWorkspace', commands: ['nextWorkspace', 'previousWorkspace'] },
    { id: 'switchWorkspaceWindow', commands: ['switchWorkspaceWindow'] },
    { id: 'closeWindow', mac: ['⇧⌘W'], other: ['Ctrl+Shift+W'], action: 'closeWindow' },
  ] },
  { id: 'documents', rows: [
    { id: 'markdownPreview', commands: ['markdownPreview'] },
    { id: 'toggleOutline', commands: ['toggleOutline'] },
    { id: 'autocomplete', mac: ['⌃Space'], other: ['Ctrl+Space'] },
  ] },
  { id: 'browser', rows: [
    { id: 'address', mac: ['⌘L'], other: ['Ctrl+L'] },
    { id: 'reload', mac: ['⌘R', '⇧⌘R'], other: ['Ctrl+R', 'Ctrl+Shift+R'] },
    { id: 'history', mac: ['⌘[', '⌘]'], other: ['Ctrl+[', 'Ctrl+]'] },
    { id: 'findPage', mac: ['⌘F'], other: ['Ctrl+F'] },
  ] },
  { id: 'terminal', rows: [
    { id: 'line', mac: ['⌘←', '⌘→'], other: ['Home', 'End'] },
    { id: 'copyPaste', mac: ['⌘C', '⌘V'], other: ['Ctrl+Shift+C', 'Ctrl+Shift+V'] },
  ] },
  { id: 'standard', rows: [
    { id: 'clipboard', mac: ['⌘C', '⌘X', '⌘V'], other: ['Ctrl+C', 'Ctrl+X', 'Ctrl+V'] },
    { id: 'undoRedo', mac: ['⌘Z', '⇧⌘Z'], other: ['Ctrl+Z', 'Ctrl+Shift+Z'] },
    { id: 'selectAll', mac: ['⌘A'], other: ['Ctrl+A'] },
    { id: 'save', mac: ['⌘S'], other: ['Ctrl+S'] },
    { id: 'find', mac: ['⌘F'], other: ['Ctrl+F'] },
    { id: 'close', mac: ['⌘W'], other: ['Ctrl+W'] },
    { id: 'globalSettings', mac: ['⌘,'], other: ['Ctrl+,'], action: 'globalSettings' },
    { id: 'fullScreen', mac: ['⌃⌘F'], other: ['F11'], action: 'fullScreen' },
    { id: 'quit', mac: ['⌘Q'], other: ['Ctrl+Q'] },
  ] },
]

const directions = {
  navigate: ['navigateUp','navigateDown','navigateLeft','navigateRight'],
  pan: ['panUp','panDown','panLeft','panRight'],
} as const

export function visibleRows(rows: Row[], platform: ShortcutPlatform, shortcuts: Record<ShortcutAction, StoredShortcut>, capture: boolean) {
  const key = (action: ShortcutAction) => platformKeyLabel(shortcuts[action], platform)
  const mac = platform === 'darwin'
  const defaults = defaultShortcutsFor(platform)
  return rows.flatMap(row => {
    let action: HelpAction | undefined
    let keys: string[]
    if ('commands' in row) {
      if (row.developer && !capture) return []
      keys = row.commands.map(key).filter(Boolean)
      if (!row.still) action = row.commands[0]
    } else if ('gesture' in row) {
      keys = []
      if (row.gesture !== 'drag') {
        const commands = directions[row.gesture]
        const unchanged = commands.every(id => key(id) === platformKeyLabel(defaults[id], platform))
        const modifier = row.gesture === 'navigate' ? (mac ? '⌘' : 'Ctrl') : (mac ? '⇧' : 'Shift')
        keys = unchanged ? [modifier + ' + ' + t('dialogs:quickView.arrow')] : commands.map(key).filter(Boolean)
      }
      if (row.gesture !== 'navigate') keys.push(t('dialogs:quickView.drag'))
    } else {
      keys = mac ? row.mac : row.other
      action = row.action
    }
    return keys.length ? [{ id: row.id, keys, action }] : []
  })
}
