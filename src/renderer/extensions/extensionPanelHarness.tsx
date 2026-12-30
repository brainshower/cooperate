// Test support for extension panels: an installed extension, an item, the
// bridge an open panel talks to, and a host to render into. Not app code.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { ExtensionItemsChanged, ExtensionItemView, ExtensionPanelReloadRequest, ExtensionView, UpgradeFailureNotice } from '../../shared/extensionData'
import type { ExtensionLoadProgress } from '../../shared/extensionLoadProgress'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useAppStore } from '../stores/appStore'
import { useInterruptStore } from '../interrupts/interruptStore'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { useExtensionFixRequests } from './askAgentToFixExtension'
import { PROJECT_DIR } from '../../shared/brandFolders'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export const EXTENSION_ID = 'sticky-board'
export const ITEM_ID = 'itm_1a2b3c'

export function extensionView(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return {
    id: EXTENSION_ID, name: 'Sticky Board', icon: 'note', version: 3, state: 'ready', origin: 'agent', removed: false,
    whenToUse: '', howTo: null, serverBacked: false, access: [], buildChat: 'cate-agent:ws:cate-direct:c1', buildWorkspace: 'ws', declared: { name: 'Sticky Board', icon: 'note', whenToUse: '' },
    itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: ['new', 'open', 'rename', 'archive', 'delete'], single: false, records: ['note', 'group'] }],
    recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }, { kind: 'group', label: 'group', plural: 'groups' }],
    ...overrides,
  }
}

export function itemView(overrides: Partial<ExtensionItemView> = {}): ExtensionItemView {
  return { id: ITEM_ID, name: 'Vendor renewal', kind: 'board', extension: EXTENSION_ID, savedIn: 'workspace', path: `${PROJECT_DIR}/extensions/sticky-board/vendor-renewal`,
    archived: false, missing: false, readOnly: null, ...overrides }
}

/** The bridge, with every call an open panel makes. Tests change `item`, `menuChoice` and `proxy` to steer it. */
export function installBridge() {
  const itemListeners = new Set<(change: ExtensionItemsChanged) => void>()
  const reloadListeners = new Set<(payload: ExtensionPanelReloadRequest) => void>()
  const upgradeListeners = new Set<(notice: UpgradeFailureNotice) => void>()
  const bridge = {
    item: itemView() as ExtensionItemView | null,
    menuChoice: null as string | null,
    proxy: (async () => ({ url: 'http://127.0.0.1:9/ext/tok/?x', preloadPath: '/p/extensionHost.js' })) as () => Promise<{ url: string; preloadPath: string } | { error: string } | null>,
    actionResult: { ok: true } as unknown,
    /** What a joined page has received so far. */
    progress: null as ExtensionLoadProgress | null,
    failures: [] as UpgradeFailureNotice[],
    menus: [] as NativeContextMenuItem[][],
    /** As the main process says an item changed. */
    itemChanged(kind: ExtensionItemsChanged['kind'] = 'changed', itemId = ITEM_ID) { for (const listener of [...itemListeners]) listener({ workspaceId: 'ws', itemId, kind }) },
    /** As `extension reload` reaches the window. */
    reloadPanels(extensionId = EXTENSION_ID, tracked?: { requestId: string; panelIds: string[] }) {
      for (const listener of [...reloadListeners]) listener(tracked ? { extensionId, ...tracked } : { extensionId })
    },
    /** As the main process says the program behind the panels restarted or was given up on (GAP-057). */
    followProgram(panelIds: string[], extensionId = EXTENSION_ID) {
      for (const listener of [...reloadListeners]) listener({ extensionId, panelIds, follow: true })
    },
    upgradeFailed(notice: UpgradeFailureNotice) { for (const listener of [...upgradeListeners]) listener(notice) },
    api: {
      extensionProxyUrl: vi.fn(async (_args: { extensionId: string; workspaceId: string; panelId: string }) => bridge.proxy()),
      extensionLoadProgress: vi.fn(async () => bridge.progress),
      extensionPanelClosed: vi.fn(),
      extensionServerRestart: vi.fn(async () => ({ ok: true })),
      extensionList: vi.fn(async () => []),
      extensionInstalled: vi.fn(async () => useExtensionsStore.getState().installed),
      extensionApprovals: vi.fn(async () => []),
      onExtensionsChanged: vi.fn(() => () => {}),
      onContextGuestFocus: vi.fn(() => () => {}),
      extensionItem: vi.fn(async (_workspaceId: string, _itemId: string) => bridge.item),
      extensionItems: vi.fn(async () => (bridge.item ? [bridge.item] : [])),
      onExtensionItemsChanged: vi.fn((listener: (change: ExtensionItemsChanged) => void) => { itemListeners.add(listener); return () => { itemListeners.delete(listener) } }),
      extensionItemAction: vi.fn(async (_request: unknown) => bridge.actionResult),
      extensionPanelLog: vi.fn(),
      onExtensionPanelReload: vi.fn((listener: (payload: ExtensionPanelReloadRequest) => void) => { reloadListeners.add(listener); return () => { reloadListeners.delete(listener) } }),
      extensionPanelReloadReply: vi.fn(),
      showContextMenu: vi.fn(async (items: NativeContextMenuItem[]) => { bridge.menus.push(items); return bridge.menuChoice }),
      extensionUpgradeFailures: vi.fn(async (_workspaceId: string) => bridge.failures),
      extensionUpgradeNoticeShown: vi.fn(),
      onExtensionUpgradeFailed: vi.fn((listener: (notice: UpgradeFailureNotice) => void) => { upgradeListeners.add(listener); return () => { upgradeListeners.delete(listener) } }),
      interruptRespond: vi.fn(async () => undefined),
      contextWindowId: () => 1,
    },
  }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = bridge.api
  return bridge
}
export type Bridge = ReturnType<typeof installBridge>

/** The window's state as a panel finds it: one workspace, its panel, the installed list. */
export function resetWindow(options: { installed?: ExtensionView[]; rootPath?: string; panelTitle?: string } = {}): void {
  // A panel may be on screen while the window changes under it.
  act(() => {
    useExtensionsStore.setState({ entries: [], installed: options.installed ?? [extensionView()], approvals: [], installedLoaded: true })
    useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: options.rootPath ?? '/work', panels: {
      'panel-1': { id: 'panel-1', type: 'extension', title: options.panelTitle ?? 'Vendor renewal', isDirty: false, extensionId: EXTENSION_ID, extensionPanelId: 'main', extensionItemId: ITEM_ID },
    } }] } as never)
    useInterruptStore.setState({ pending: [], resolvedIds: [] } as never)
    useTransientNoticeStore.setState({ notice: null })
    useExtensionFixRequests.setState({ asked: {}, sending: {} })
  })
}

export function createHost() {
  const element = document.createElement('div')
  document.body.append(element)
  let root: Root = createRoot(element)
  return {
    element,
    async render(node: React.ReactNode) { await act(async () => { root.render(node) }) },
    /** Lets promises that are already settled reach the screen. */
    async settle() { await act(async () => { await Promise.resolve(); await Promise.resolve() }) },
    reset() { act(() => root.unmount()); root = createRoot(element) },
    button(text: string) { return [...document.querySelectorAll('button')].find(item => item.textContent === text) },
    async click(element: Element | null | undefined) {
      if (!element) throw new Error('nothing to click')
      await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    },
  }
}

/** The panel's `<webview>`, with the methods Electron gives it. */
export function guest(container: ParentNode = document) {
  const element = container.querySelector('webview') as (HTMLElement & { reload: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; insertCSS: ReturnType<typeof vi.fn>; removeInsertedCSS: ReturnType<typeof vi.fn>; getWebContentsId: () => number }) | null
  if (element && !element.reload) {
    element.reload = vi.fn()
    element.send = vi.fn()
    element.insertCSS = vi.fn(async () => 'css-key')
    element.removeInsertedCSS = vi.fn(async () => undefined)
    element.getWebContentsId = () => 7
  }
  return element
}

/** One of the webview's own events, with its fields. */
export function emit(element: Element, type: string, fields: Record<string, unknown> = {}): void {
  act(() => { element.dispatchEvent(Object.assign(new Event(type), fields)) })
}
