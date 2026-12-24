import { MAP_COMMANDS } from '../../shared/mapCommands'
vi.mock('../../shared/toolManifest', async original => { const actual = await original<typeof import('../../shared/toolManifest')>(); return { ...actual, ACTIVE_TOOLS: [...actual.ACTIVE_TOOLS, ['map', { ...actual.TOOL_MANIFEST.map, enabled: true }]], TOOL_MANIFEST: { ...actual.TOOL_MANIFEST, map: { ...actual.TOOL_MANIFEST.map, enabled: true } }, toolForHostMethod: (method: string) => method.startsWith('cate.map.') ? { ...actual.TOOL_MANIFEST.map, enabled: true } : actual.toolForHostMethod(method) } })
import { beforeEach, expect, vi, test } from 'vitest'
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
vi.mock('./mapService', () => ({ runMapOperation: h.run }))
import { dispatchCateInvoke, type InvokeScope } from '../extensions/extensionHostHandlers'
import { cliPermissionForMethod } from '../../shared/cliPermissions'
const methods = Object.keys(MAP_COMMANDS)
const scope: InvokeScope = { extensionId: 'cooperate-cli', workspaceId: 'ws', panelId: 'terminal', caller: 'terminal', actorSessionKey: 'agent-session', grantedScopes: ['coding-agent'], forward: vi.fn() }
beforeEach(() => { h.run.mockClear(); h.actor = { id: 'agent:pi:one', kind: 'agent', displayName: 'Researcher', color: '#4DD964', createdAt: '' }; h.settings.cliEnabled = true; h.settings.cliAgentControlEnabled = true })
test.each(methods)('T-U-5B.2.86 cate.map.%s requires actor and Agents control, then enters shared operations', async (operation) => {
  const method = `cate.map.${operation}`
  expect(cliPermissionForMethod(method)?.key).toBe('cliAgentControlEnabled')
  h.actor = undefined
  await expect(dispatchCateInvoke(scope, method, {})).resolves.toMatchObject({ ok: false, code: 'no-actor' })
  expect(h.run).not.toHaveBeenCalled()
  h.actor = { id: 'agent:pi:one', kind: 'agent', displayName: 'Researcher', color: '#4DD964', createdAt: '' }
  h.settings.cliAgentControlEnabled = false
  await expect(dispatchCateInvoke(scope, method, {})).resolves.toMatchObject({ ok: false, code: 'disabled' })
  h.settings.cliAgentControlEnabled = true
  h.settings.cliEnabled = false
  await expect(dispatchCateInvoke(scope, method, {})).resolves.toMatchObject({ ok: false, code: 'disabled' })
  expect(h.run).not.toHaveBeenCalled()
  h.settings.cliEnabled = true
  const args = { board: 'Plan', title: 'Read' }
  await expect(dispatchCateInvoke(scope, method, args)).resolves.toStrictEqual({ ok: true })
  expect(h.run).toHaveBeenCalledExactlyOnceWith('ws', { actor: h.actor, sessionKey: 'agent-session' }, operation, args, { originPanelId: 'terminal' })
})
test('T-U-071 (REQ-020 c10) a voice conversation\'s agent enters map operations with the human\'s access; any other agent does not', async () => {
  const { voiceActors } = await import('../voice/voiceActors')
  const args = { map: 'map_123abc', ops: [{ op: 'add', parent: null, title: 'Bugs' }] }
  await dispatchCateInvoke(scope, 'cate.map.apply', args)
  expect(h.run).toHaveBeenLastCalledWith('ws', { actor: h.actor, sessionKey: 'agent-session' }, 'apply', args, { originPanelId: 'terminal' })
  voiceActors.add('agent:pi:one')
  try {
    await dispatchCateInvoke(scope, 'cate.map.apply', args)
    expect(h.run).toHaveBeenLastCalledWith('ws', { actor: h.actor, sessionKey: 'agent-session', humanAccess: true }, 'apply', args, { originPanelId: 'terminal' })
  } finally { voiceActors.delete('agent:pi:one') }
  await dispatchCateInvoke(scope, 'cate.map.apply', args)
  expect(h.run).toHaveBeenLastCalledWith('ws', { actor: h.actor, sessionKey: 'agent-session' }, 'apply', args, { originPanelId: 'terminal' })
})
