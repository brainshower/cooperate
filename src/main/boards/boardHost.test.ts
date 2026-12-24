import { ACTIVE_TOOLS } from '../../shared/toolManifest'
import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ actor: { id: 'agent:pi:one', kind: 'agent', displayName: 'Researcher', color: '#4DD964', createdAt: '' } as unknown,
  settings: { cliEnabled: true, cliAgentControlEnabled: true } as Record<string, boolean>, run: vi.fn(async () => ({ ok: true })), ipc: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', () => ({ app: { on: vi.fn(), getPath: () => '/tmp' }, ipcMain: { on: vi.fn(), handle: (name: string, handler: (...args: any[]) => any) => h.ipc.set(name, handler) }, dialog: {}, BrowserWindow: {} }))
vi.mock('../extensions/ExtensionManager', () => ({ extensionManager: { getManifest: () => ({ cateApi: ['coding-agent'] }), isEnabled: () => true } }))
vi.mock('../extensions/ExtensionServerManager', () => ({ extensionServerManager: {} }))
vi.mock('../extensions/proxyServer', () => ({ getProxyUrlFor: vi.fn(), identityForGuestUrl: vi.fn() }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {} }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/tmp' }) }))
vi.mock('../windowRegistry', () => ({ getActiveMainWindow: vi.fn(), getWindow: vi.fn(), focusWindow: vi.fn(), windowFromEvent: vi.fn() }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [], subscribeWindowPanels: vi.fn() }))
vi.mock('../settingsFile', () => ({ getSetting: (key: string) => h.settings[key], getAllSettings: () => ({}) }))
vi.mock('../themeBootCache', () => ({ resolveActiveTheme: vi.fn() }))
vi.mock('../ipc/notifications', () => ({ showOsNotification: vi.fn() }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => h.actor, getActor: () => h.actor } }))
vi.mock('../actorOperations', () => ({ actorOperations: {} }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: vi.fn(), resolveInterruptPanel: vi.fn() }))
vi.mock('./boardService', () => ({ runBoardOperation: h.run }))
vi.mock('../maps/mapService', () => ({ runMapOperation: h.run }))
import { dispatchCateInvoke, type InvokeScope } from '../extensions/extensionHostHandlers'
import { cliPermissionForMethod } from '../../shared/cliPermissions'
const methods = ['create', 'list', 'show', 'open', 'add', 'edit', 'move', 'reorder', 'assign', 'comment', 'link', 'unlink', 'setBlocked', 'archive', 'restore', 'delete', 'next', 'relocate', 'invite', 'remove', 'join', 'rename', 'columnAdd', 'columnRename', 'columnRemove', 'columnReorder', 'settings', 'archiveBoard', 'deleteBoard']
const scope: InvokeScope = { extensionId: 'cooperate-cli', workspaceId: 'ws', panelId: 'terminal', caller: 'terminal', actorSessionKey: 'agent-session', grantedScopes: ['coding-agent'], forward: vi.fn() }
beforeEach(() => { h.run.mockClear(); h.actor = { id: 'agent:pi:one', kind: 'agent', displayName: 'Researcher', color: '#4DD964', createdAt: '' }; h.settings.cliEnabled = true; h.settings.cliAgentControlEnabled = true })
it.each(methods)('T-U-033 / T-U-5.1.25 cate.board.%s requires actor and Agents control, then enters shared operations', async (operation) => {
  const method = `cate.board.${operation}`
  expect(cliPermissionForMethod(method)?.key).toBe('cliAgentControlEnabled')
  h.actor = undefined
  expect(await dispatchCateInvoke(scope, method, {})).toMatchObject({ ok: false, code: 'no-actor' })
  expect(h.run).not.toHaveBeenCalled()
  h.actor = { id: 'agent:pi:one', kind: 'agent', displayName: 'Researcher', color: '#4DD964', createdAt: '' }
  h.settings.cliAgentControlEnabled = false
  expect(await dispatchCateInvoke(scope, method, {})).toMatchObject({ ok: false, code: 'disabled' })
  h.settings.cliAgentControlEnabled = true
  h.settings.cliEnabled = false
  expect(await dispatchCateInvoke(scope, method, {})).toMatchObject({ ok: false, code: 'disabled' })
  expect(h.run).not.toHaveBeenCalled()
  h.settings.cliEnabled = true
  const args = { board: 'Plan', title: 'Read' }
  expect(await dispatchCateInvoke(scope, method, args)).toStrictEqual({ ok: true })
  expect(h.run).toHaveBeenCalledExactlyOnceWith('ws', { actor: h.actor, sessionKey: 'agent-session' }, operation, args, { originPanelId: 'terminal' })
})

it.each(ACTIVE_TOOLS)('T-U-5B.1.35 active tool %s has a working host dispatch', async (_id, tool) => {
  expect(await dispatchCateInvoke(scope, `${tool.hostNamespace}.list`, {})).toMatchObject({ ok: true })
})
