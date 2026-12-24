// @vitest-environment jsdom
// The links between Global Settings and Workspace Configuration. Each renders its
// wording, opens the other screen at the right section, and comes back to the
// workspace the dialog was opened for, even when that isn't the current one.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('./GeneralSettings', () => ({ GeneralSettings: () => null }))
vi.mock('./ConnectionsSettings', () => ({ ConnectionsSettings: () => null }))
vi.mock('./AppearanceSettings', () => ({ AppearanceSettings: () => null }))
vi.mock('./VoiceSettings', () => ({ VoiceSettings: () => null }))
vi.mock('./BrowserSettings', () => ({ BrowserSettings: () => null }))
vi.mock('./ExtensionsSettings', () => ({ ExtensionsSettings: () => null }))
vi.mock('./ShortcutSettings', () => ({ ShortcutSettings: () => null, ShortcutResetButton: () => null }))
vi.mock('./TerminalSettings', () => ({ TerminalSettings: () => null }))
vi.mock('./AdvancedSettings', () => ({ AdvancedSettings: () => null }))
vi.mock('../nav/useHasRepo', () => ({ useHasRepo: () => false }))

import { SettingsDialog } from './SettingsDialog'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { emptySkillsConfig } from '../../shared/skillsResolve'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement
let root: Root
const appInitial = useAppStore.getState()
const workspace = (id: string, name: string) =>
  ({ id, name, color: '', rootPath: `/tmp/${id}`, panels: {}, worktrees: [] }) as never

beforeEach(() => {
  const api: Record<string, unknown> = {
    agentListModels: vi.fn(async () => []),
    authStatus: vi.fn(async () => []),
    searchKeyStatus: vi.fn(async (providerId: string) => ({ providerId, stored: false })),
    skillsScopeCheck: vi.fn(async () => ({ ok: true, value: {
      config: emptySkillsConfig(), home: '/home/test', agents: [],
      result: { ok: true, skills: [], missingFolders: [] },
    } })),
    workspaceConfigGet: vi.fn(async () => { throw new Error('not in this test') }),
  }
  Object.assign(window, { electronAPI: new Proxy(api, {
    get: (target, key) => key in target ? target[key as string]
      : String(key).startsWith('on') ? () => () => {} : vi.fn(async () => []),
  }) })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  useAppStore.setState({
    workspaces: [workspace('current', 'Current'), workspace('other', 'Other')],
    selectedWorkspaceId: 'current',
  } as never)
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount()); host.remove()
  useUIStore.setState({ showSettings: false, settingsTarget: null })
  useAppStore.setState(appInitial, true)
})

/** Render the dialog at the target the app's store holds, as the app does. */
const show = () => act(async () => {
  const target = useUIStore.getState().settingsTarget!
  root.render(<SettingsDialog isOpen onClose={vi.fn()} target={target} />)
  await new Promise(resolve => setTimeout(resolve, 0))
})
type Target = Parameters<ReturnType<typeof useUIStore.getState>['openSettings']>[0]
const open = async (target: Target) => {
  useUIStore.getState().openSettings(target)
  await show()
}
const link = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button.text-link')]
  .find(button => button.textContent === text)
const follow = async (text: string) => {
  const target = link(text)
  expect(target, `link "${text}"`).toBeTruthy()
  act(() => target!.click())
  await show()
  return useUIStore.getState().settingsTarget
}
const linkTexts = () => [...document.querySelectorAll('button.text-link')].map(b => b.textContent)

it('phase17 T-I-108 every cross-link shows its wording, opens its target and keeps the ' +
  'workspace the dialog was opened for; the Global-side ones are absent with no workspace', async () => {
  // Opened for a workspace that isn't current: every link comes back to it.
  await open({ screen: 'workspace', workspaceId: 'other', section: 'skills' })
  expect(await follow('Manage global skills in Global Settings → AI'))
    .toEqual({ screen: 'global', section: 'ai', anchor: 'global-skills' })
  expect(await follow('Workspace Configuration (Other)'))
    .toEqual({ screen: 'workspace', workspaceId: 'other', section: 'skills' })

  await open({ screen: 'workspace', workspaceId: 'other', section: 'terminal-agents' })
  expect(await follow('Global Settings → Terminal agents'))
    .toEqual({ screen: 'global', section: 'terminal-agents' })
  expect(document.body.textContent).toContain('How this workspace is set up for these agents '
    + '(status, the cooperate skill) is in Workspace Configuration (Other) → Terminal agents.')
  expect(await follow('Workspace Configuration (Other) → Terminal agents'))
    .toEqual({ screen: 'workspace', workspaceId: 'other', section: 'terminal-agents' })

  await open({ screen: 'global', section: 'canvas' })
  expect(await follow('Workspace Configuration (Other) → Appearance'))
    .toEqual({ screen: 'workspace', workspaceId: 'other', section: 'appearance' })

  // No workspace open: the Global-side workspace links are not there at all.
  act(() => root.unmount()); root = createRoot(host)
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: null } as never)
  for (const section of ['ai', 'terminal-agents', 'canvas'] as const) {
    await open({ screen: 'global', section })
    expect(document.querySelector(`[data-section-id="${section}"]`)).not.toBeNull()
    expect(linkTexts().filter(text => text?.includes('Workspace Configuration'))).toEqual([])
    expect(document.body.textContent).not.toContain('Workspace Configuration (')
  }
})
