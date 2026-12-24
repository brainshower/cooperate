// Workspace Configuration reads its text from `workspaceConfig:` (and shared words from
// `common:`); Global Settings keeps `settings:`. The Skills controls are shared by both
// screens, so this records every key each screen asks for while rendering.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { resolveWorkspaceConfig } from '../../shared/workspaceConfig'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import type { CheckedSkill, SkillsSnapshot } from '../../shared/skills'

const read = vi.hoisted(() => new Set<string>())
vi.mock(import('../i18n'), async (original) => {
  const real = await original<typeof import('../i18n')>()
  // One recording wrapper per real `t`, so components see a stable function.
  const wrapped = new WeakMap<object, unknown>()
  return {
    ...real,
    useT: () => {
      const t = real.useT()
      if (!wrapped.has(t))
        wrapped.set(t, (key: string, ...rest: unknown[]) => {
          read.add(key)
          return (t as unknown as (...args: unknown[]) => string)(key, ...rest)
        })
      return wrapped.get(t) as typeof t
    },
  }
})
vi.mock('../stores/workspaceConfigStore', () => ({
  useWorkspaceConfig: () => resolveWorkspaceConfig({ version: 1 }),
  useWorkspaceConfigStore: (select: (s: unknown) => unknown) =>
    select({ change: vi.fn(), failures: {} }),
}))
import { WorkspaceSettings } from './WorkspaceSettings'
import { SkillsSettings } from './SkillsSettings'
import { useAppStore } from '../stores/appStore'
// The skills catalog is hidden in the app; its kept code (and text) is tested with the switch on.
vi.mock(import('../../shared/skillsCatalogSwitch'), () => ({ SKILLS_CATALOG_ENABLED: true }))

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
})

const skill = (name: string, extra: Partial<CheckedSkill> = {}): CheckedSkill => ({
  name,
  description: 'Useful skill',
  filePath: `/repo/skills/${name}/SKILL.md`,
  folder: '/repo/skills',
  scope: 'workspace',
  enabled: true,
  loaded: true,
  manualOnly: false,
  fromCatalog: false,
  problems: [],
  ...extra,
})
const snapshot = (): SkillsSnapshot => {
  const config = emptySkillsConfig()
  config.global.folders = ['/home/me/team']
  config.workspaces['/repo'] = {
    folders: ['skills', 'missing'],
    off: [],
    globalOff: [],
    availableTo: {},
    catalog: [],
  }
  return {
    config,
    result: {
      ok: true,
      skills: [
        skill('alpha', { manualOnly: true, fromCatalog: true }),
        skill('beta', {
          loaded: false,
          problems: [
            { kind: 'no-description', severity: 'error', text: 'No description.', action: 'edit' },
          ],
        }),
        skill('gamma', { scope: 'global', filePath: '/home/me/.agents/skills/gamma/SKILL.md' }),
      ],
      missingFolders: ['/repo/missing', '/home/me/team'],
    },
    home: '/home/me',
    agents: ['claude-code'],
  }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  read.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useAppStore.setState({
    workspaces: [{ id: 'ws', name: 'Project', rootPath: '/repo', panels: {} }] as never,
    selectedWorkspaceId: 'ws',
  })
  Object.assign(window, {
    electronAPI: {
      ...window.electronAPI,
      skillsScopeCheck: vi.fn(async () => ({ ok: true, value: snapshot() })),
      skillsListSources: vi.fn(async () => []),
      onSkillsConfigChanged: vi.fn(() => () => {}),
      onWorkspaceConfigChanged: vi.fn(() => () => {}),
      readCanvasBackgroundImage: vi.fn(async () => null),
      openFolderDialog: vi.fn(async () => null),
    },
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function openRowMenus(): Promise<void> {
  for (const button of host.querySelectorAll<HTMLButtonElement>('button[aria-label="More"]')) {
    await act(async () => button.click())
  }
}

test('the Workspace Appearance and Skills sections read only workspaceConfig: and common: text', async () => {
  await act(async () =>
    root.render(<WorkspaceSettings workspaceId="ws" section="appearance" hasRepo={false} />)
  )
  await act(async () =>
    root.render(<WorkspaceSettings workspaceId="ws" section="skills" hasRepo={false} />)
  )
  await openRowMenus()
  expect(host.textContent).toContain('Skill folders')
  expect(host.textContent).toContain('From global')
  expect(read).toContain('workspaceConfig:skills.folders.title')
  expect(read).toContain('workspaceConfig:skills.availableTo.label')
  expect(read).toContain('workspaceConfig:appearance.grid.dots')
  expect([...read].filter((key) => !/^(workspaceConfig|common):/.test(key))).toEqual([])
})

test('the Global Skills section still reads its text from settings:', async () => {
  await act(async () => root.render(<SkillsSettings scope="global" />))
  await openRowMenus()
  expect(host.textContent).toContain('Skill folders')
  expect(read).toContain('settings:ai.skills.folders.title')
  expect([...read].filter((key) => key.startsWith('workspaceConfig:'))).toEqual([])
})

// The catalog modal opened from each screen, with one listed skill opened for its preview
// and one failed add, so the loading, empty-search, added, Add and Retry texts all render.
async function openCatalog(): Promise<void> {
  const entry = (id: string) => ({
    id, name: id, description: 'From the catalog', source: { repo: 'o/r', ref: 'main', path: id },
  })
  Object.assign(window.electronAPI, {
    skillsGetIndex: vi.fn(async () => [entry('one'), entry('two')]),
    skillsGetPreview: vi.fn(() => new Promise<string>(() => {})),
    skillsScopeCatalog: vi.fn(async () => ({ ok: false, error: 'offline' })),
  })
  const browse = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Browse catalog…')!
  await act(async () => browse.click())
  const catalog = document.querySelector<HTMLElement>('.skills-catalog')!
  await act(async () => catalog.querySelector<HTMLElement>('.skill-row')!.click())
  const add = [...catalog.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Add')!
  await act(async () => add.click())
  const search = catalog.querySelector<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zzz')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(catalog.textContent).toContain('No skills match “zzz”.')
}

test('the catalog opened from Workspace Skills reads only workspaceConfig: and common: text', async () => {
  await act(async () =>
    root.render(<WorkspaceSettings workspaceId="ws" section="skills" hasRepo={false} />)
  )
  read.clear()
  await openCatalog()
  expect(read).toContain('workspaceConfig:skills.catalog.searchLabel')
  expect(read).toContain('workspaceConfig:skills.catalog.previewLoading')
  expect(read).toContain('common:actions.add')
  expect(read).toContain('common:actions.retry')
  expect([...read].filter((key) => !/^(workspaceConfig|common):/.test(key))).toEqual([])
})

test('the catalog opened from Global Skills keeps its settings: text', async () => {
  await act(async () => root.render(<SkillsSettings scope="global" />))
  read.clear()
  await openCatalog()
  expect(read).toContain('settings:ai.skills.catalog.searchLabel')
  expect(read).toContain('settings:common.loading')
  expect(read).toContain('settings:common.retry')
  expect([...read].filter((key) => key.startsWith('workspaceConfig:'))).toEqual([])
})
