// Workspace Configuration opened for a workspace that isn't the current one: every action
// that opens a panel must switch to that workspace first, or the panel opens out of sight.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import { emptySkillsConfig } from '../../shared/skillsResolve'

const fixture = vi.hoisted(() => {
  const order: string[] = []
  const state = {
    workspaces: [
      { id: 'current', name: 'Current', rootPath: '/current', panels: {} },
      { id: 'other', name: 'Other', rootPath: '/other', panels: {} },
    ],
    selectedWorkspaceId: 'current',
    selectWorkspace: async (id: string) => {
      order.push(`select:${id}`)
      state.selectedWorkspaceId = id
    },
    renamePanelByUser: () => {},
  }
  return { order, state }
})
vi.mock('../stores/appStore', () => ({
  useAppStore: Object.assign(
    (select: (state: unknown) => unknown) => select(fixture.state),
    { getState: () => fixture.state },
  ),
}))
vi.mock('../stores/workspaceConfigStore', () => ({
  useWorkspaceConfig: () => resolveWorkspaceConfig({ version: 1 }),
  useWorkspaceConfigStore: (select: (state: unknown) => unknown) =>
    select({ change: vi.fn(), failures: {} }),
}))
vi.mock(import('../lib/fs/fileRouting'), () => ({
  openFileAsPanel: (workspaceId: string, file: string) => {
    fixture.order.push(`open:${workspaceId}:${file}`)
    return 'panel'
  },
}))
import { WorkspaceSettings } from './WorkspaceSettings'
import { SkillsSettings } from './SkillsSettings'
import { useUIStore } from '../stores/uiStore'

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} disconnect() {} },
})
let host: HTMLDivElement, root: Root
beforeEach(() => {
  fixture.order.length = 0
  fixture.state.selectedWorkspaceId = 'current'
  useUIStore.setState({
    closeSettings: () => { fixture.order.push('close') },
  } as never)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  Object.assign(window, {
    electronAPI: {
      fsProbe: vi.fn(async () => ({ status: 'ok', isFile: true })),
      workspaceAboutGet: vi.fn(async () => ({ text: '', also: ['/other/AGENTS.md'] })),
      workspaceAboutSet: vi.fn(async () => ({ ok: true })),
      workspaceAboutOpen: vi.fn(async (_id: string, file?: string) =>
        file ?? '/other/.cooperate/agent/AGENTS.md'),
      onWorkspaceAboutChanged: () => () => {},
      onSkillsConfigChanged: () => () => {},
      onWorkspaceConfigChanged: () => () => {},
      skillsScopeCheck: vi.fn(async () => ({
        ok: true,
        value: {
          config: emptySkillsConfig(),
          result: {
            ok: true,
            missingFolders: [],
            skills: [{
              name: 'alpha', description: 'Useful skill', filePath: '/other/skills/alpha/SKILL.md',
              folder: '/other/skills', scope: 'workspace', enabled: true, loaded: true,
              manualOnly: false, fromCatalog: false, problems: [],
            }],
          },
          home: '/home',
          agents: [],
        },
      })),
      skillsScopeFile: vi.fn(async () => ({
        ok: true, value: { content: 'Skill body', locator: '/other/skills/alpha/SKILL.md' },
      })),
      skillsScopeCatalog: vi.fn(),
      skillsScopeChange: vi.fn(),
      skillsListSources: vi.fn(async () => []),
      skillsGetIndex: vi.fn(async () => []),
    },
  })
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!

test.each([
  ['About → Open in editor', 'about', 'Open in editor', '/other/.cooperate/agent/AGENTS.md'],
  ['Also in effect → Open', 'about', 'Open', '/other/AGENTS.md'],
  ['Voice → Open log', 'voice', 'Open log', '/other/.cooperate/voice/turns.jsonl'],
] as const)('phase17 T-I-065 %s switches to the non-current workspace before opening the panel', async (
  _name, section, label, file,
) => {
  await act(async () => root.render(<WorkspaceSettings workspaceId="other" section={section} />))
  await act(async () => button(label).click())
  expect(fixture.order).toEqual(['select:other', 'close', `open:other:${file}`])
  expect(fixture.state.selectedWorkspaceId).toBe('other')
})

test('phase17 T-I-065 Skills → Open in editor switches to the non-current workspace before opening', async () => {
  await act(async () => root.render(<SkillsSettings scope="workspace" workspaceId="other" />))
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click())
  await act(async () => button('Open in editor').click())
  expect(fixture.order).toEqual(['close', 'select:other', 'open:other:/other/skills/alpha/SKILL.md'])
  expect(fixture.state.selectedWorkspaceId).toBe('other')
})
