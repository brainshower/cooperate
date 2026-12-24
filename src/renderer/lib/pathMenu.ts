import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { pathKey } from '../../shared/pathUtils'
import { isLocalLocator, isLocatorUnderRoot, parseLocator } from '../../shared/runtimeLocator'
import type { PanelState } from '../../shared/types'
import { copyFileText } from '../sidebar/copyFileText'
import { useUIStore } from '../stores/uiStore'
import { fileManagerLabel } from './fileManagerLabel'
import { showHostContextMenu } from './hostWindow'
import { downloadToThisComputer } from './download'
import { detectShortcutPlatform } from '../../shared/shortcutPlatform'

export function panelTitlePath(panel: PanelState | undefined, terminalFolder?: string): string | undefined {
  if (panel?.type === 'terminal') return terminalFolder
  if (panel?.type === 'editor' || panel?.type === 'document') return panel.filePath
}

export function isPathMenuClick(event: { button: number; metaKey: boolean; ctrlKey: boolean }): boolean {
  return event.button === 0 && (detectShortcutPlatform() === 'darwin' ? event.metaKey : event.ctrlKey)
}

export function titlePathLabel(locator: string, home: string | undefined): string {
  const { path } = parseLocator(locator)
  if (!home || !isLocatorUnderRoot(locator, home)) return path
  const homePath = parseLocator(home).path.replace(/[\\/]+$/, '')
  return '~' + path.slice(homePath.length)
}

export function folderChain(locator: string, home: string | undefined): Array<{ label: string; path: string }> {
  if (!isLocalLocator(locator)) return []
  const { path } = parseLocator(locator)
  const separator = path.includes('\\') ? '\\' : '/'
  const normalized = path.replace(/\\/g, '/')
  const root = normalized.match(/^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/)?.[0]
  if (!root) return []
  const segments = normalized.slice(root.length).split('/').filter(Boolean)
  const homeBoundary = home && isLocatorUnderRoot(locator, home) ? pathKey(parseLocator(home).path) : undefined
  const chain: Array<{ label: string; path: string }> = []
  for (let length = segments.length; length >= 0; length--) {
    const entry = root + segments.slice(0, length).join('/')
    const atHome = homeBoundary !== undefined && pathKey(entry) === homeBoundary
    chain.push({ label: atHome ? t('canvas:docking.pathMenu.home') : segments[length - 1] ?? root, path: entry.replaceAll('/', separator) })
    if (atHome) break
  }
  return chain
}

export function createPathMenu({ locator, root, home, workspaceId, host, includeChain, routeToMain, isFolder }: {
  locator: string
  /** The path is a folder (a terminal's): it has no Download… (REQ-041 saves files only). */
  isFolder?: boolean
  root?: string
  home?: string
  workspaceId?: string
  host: Window
  includeChain?: boolean
  routeToMain?: boolean
}) {
  const entries = includeChain ? folderChain(locator, home) : []
  const inWorkspace = isLocatorUnderRoot(locator, root)
  const items: NativeContextMenuItem[] = [
    ...entries.map(({ label }, index) => ({ id: `path:chain:${index}`, label })),
    ...(entries.length ? [{ type: 'separator' } as const] : []),
    { id: 'path:navigator', label: t('canvas:docking.pathMenu.revealInNavigator'), enabled: inWorkspace },
    ...(isLocalLocator(locator) ? [{ id: 'path:reveal', label: fileManagerLabel(t) }]
      : isFolder ? [] : [{ id: 'path:download', label: t('canvas:docking.pathMenu.download') }]),
    { id: 'path:copy', label: t('canvas:docking.pathMenu.copyPath') },
  ]

  const run = async (id: string): Promise<void> => {
    if (id === 'path:navigator') {
      if (!inWorkspace) return
      if (routeToMain) await window.electronAPI.revealInMainNavigator(locator)
      else useUIStore.getState().revealInFileTree(locator)
      return
    }
    if (id === 'path:download') {
      if (!isLocalLocator(locator) && !isFolder) await downloadToThisComputer(locator, workspaceId)
      return
    }
    const source = parseLocator(locator).path
    if (id === 'path:copy') {
      await copyFileText(source, host)
      return
    }
    const entry = id.startsWith('path:chain:') ? entries[Number(id.slice('path:chain:'.length))] : undefined
    const target = entry?.path ?? (id === 'path:reveal' ? source : undefined)
    if (!target || !isLocalLocator(locator)) return
    try {
      if (entry) await window.electronAPI.shellShowInFolder(target, workspaceId, source)
      else await window.electronAPI.shellShowInFolder(target, workspaceId)
    } catch (error) {
      host.alert(shownText(String(error)))
    }
  }
  return { items, run }
}

export async function openTitlePathMenu(options: Parameters<typeof createPathMenu>[0]): Promise<void> {
  const { items, run } = createPathMenu({ ...options, includeChain: true })
  const choice = await showHostContextMenu(options.host, items).catch(() => null)
  if (choice) await run(choice)
}
