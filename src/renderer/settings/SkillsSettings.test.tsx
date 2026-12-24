import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import { BRAND } from '../../shared/brand'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { SkillsSettings } from './SkillsSettings'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import type { CheckedSkill, SkillsSnapshot } from '../../shared/skills'
import { emptySkillsConfig } from '../../shared/skillsResolve'
import { swappedBrandModule } from '../../test/brandSwap'
// The skills catalog is hidden in the app (shared/skillsCatalogSwitch.ts); its
// code is kept, so the catalog cases below run with the switch on, and the
// T-U-20.1.43 cases with it off.
const catalogSwitch = vi.hoisted(() => ({ on: true }))
vi.mock('../../shared/skillsCatalogSwitch', () => ({ get SKILLS_CATALOG_ENABLED() { return catalogSwitch.on } }))
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
})
let dispose: (() => void) | undefined
let host: HTMLDivElement
const skill = (
  name: string,
  extra: Partial<CheckedSkill> = {},
): CheckedSkill => ({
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
const snapshot = (skills: CheckedSkill[]): SkillsSnapshot => ({
  config: emptySkillsConfig(),
  result: { ok: true, skills, missingFolders: [] },
  home: '/home',
  agents: ['claude-code'],
})
const buttons = (text: string) =>
  Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent === text,
  )!
let skillRoot: Root
async function showGlobal() { await act(async () => skillRoot.render(<SkillsSettings scope="global" />)) }
async function render() {
  host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  skillRoot = root
  dispose = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () => root.render(<SkillsSettings scope="workspace" workspaceId={useAppStore.getState().selectedWorkspaceId ?? "ws"} />))
}
afterEach(() => dispose?.())
beforeEach(() => {
  catalogSwitch.on = true
  useAppStore.setState({
    workspaces: [
      { id: 'ws', name: 'Project', rootPath: '/repo', panels: {} },
    ] as never,
    selectedWorkspaceId: 'ws',
  })
  Object.assign(window.electronAPI, {
    skillsScopeCheck: vi.fn(async () => ({
      ok: true,
      value: snapshot([skill('zebra'), skill('alpha')]),
    })),
    skillsScopeRead: vi.fn(),
    skillsScopeChange: vi.fn(async () => ({ ok: false, error: 'disk full' })),
    skillsScopeFile: vi.fn(async () => ({
      ok: true,
      value: { content: 'Skill body', locator: '/repo/skills/alpha/SKILL.md' },
    })),
    skillsScopeCatalog: vi.fn(),
    skillsListSources: vi.fn(async () => []),
    skillsGetToken: vi.fn(async () => ({ hasToken: false })),
    skillsGetIndex: vi.fn(async () => []),
    openFolderDialog: vi.fn(async () => null),
  })
})
test('T-I-061 redirects old Skills entry points to Settings', () => {
  useUIStore.getState().setShowSkillsDialog(true)
  expect(useUIStore.getState().showSettings).toBe(true)
  expect(useUIStore.getState().settingsTarget).toStrictEqual({ screen: 'workspace', workspaceId: 'ws', section: 'skills' })
  expect(useUIStore.getState().showSkillsDialog).toBe(false)
})
test('phase17 T-I-083 renders ordered blocks, names and folder controls', async () => {
  await render()
  expect(host.querySelector('[role="tablist"]')).toBeNull()
  expect(host.querySelector('select')).toBeNull()
  expect(
    Array.from(host.querySelectorAll('h4')).map(
      (h) => h.firstChild?.textContent,
    ),
  ).toStrictEqual(["This workspace's skills", 'Skill folders', 'From global'])
  expect(
    Array.from(host.querySelectorAll('[data-skill]')).map((r) =>
      r.getAttribute('data-skill'),
    ),
  ).toStrictEqual(['/repo/skills/alpha/SKILL.md', '/repo/skills/zebra/SKILL.md'])
  expect(
    Array.from(host.querySelectorAll('h4')).map((h) => h.textContent),
  ).toStrictEqual(["This workspace's skills", 'Skill folders · searched top to bottom', 'From global · switching one off applies to this workspace only'])
  expect(host.querySelector('.skills-header .skills-actions')?.textContent).toBe('RescanBrowse catalog…')
  expect(host.textContent).not.toContain('/repo/skills/alpha/SKILL.md')
  expect(host.textContent).not.toContain('Preview')
  expect(host.textContent).not.toContain('User skills only')
  expect(buttons('Catalog sources')).toBeUndefined()
})
test('phase17 T-I-083 a From global switch, the catalog and a remote workspace', async () => {
  // From global: switching a global skill off sends a workspace-scoped switch; main stores
  // it in skills.globalOff (skillsConfig.test.ts covers that write).
  const shared = skill('shared', {
    scope: 'global',
    filePath: '/home/.agents/skills/shared/SKILL.md',
    folder: '/home/.agents/skills',
  })
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([skill('alpha'), shared]),
  })
  await render()
  expect(host.textContent).toContain('switching one off applies to this workspace only')
  const sharedSwitch = host.querySelector<HTMLButtonElement>('[aria-label="Use shared"]')!
  await act(async () => sharedSwitch.click())
  expect(window.electronAPI.skillsScopeChange).toHaveBeenCalledWith(
    { scope: 'workspace', cwd: '/repo', workspaceId: 'ws' },
    { type: 'switch', filePath: '/home/.agents/skills/shared/SKILL.md', enabled: false },
  )

  // The catalog is titled for this workspace and doesn't name a folder.
  vi.mocked(window.electronAPI.skillsGetIndex).mockResolvedValue([{
    id: 'demo', name: 'demo', description: 'Demo', source: { repo: 'a/b', ref: 'main', path: 'demo' },
    format: 'skill-md', tags: [], provenance: 'user', sourceId: 'a/b',
  }] as never)
  vi.mocked(window.electronAPI.skillsScopeCatalog)
    .mockResolvedValue({ ok: true, value: snapshot([skill('alpha'), shared]) })
  await act(async () => buttons('Browse catalog…').click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.getAttribute('aria-label')).toBe('Add to Project')
  expect(dialog.textContent).not.toContain('.agents/skills')
  // Adding from the catalog targets this workspace; main puts a workspace-scoped add in the
  // workspace's own skills folder (skillsCatalog.test.ts covers that destination).
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')]
    .find((b) => b.textContent === 'Add')!.click())
  expect(window.electronAPI.skillsScopeCatalog).toHaveBeenCalledWith(
    { scope: 'workspace', cwd: '/repo', workspaceId: 'ws' },
    expect.objectContaining({ id: 'demo' }),
  )
  dispose?.()

  // Remote: the machine name, no global skills of this computer, and the unreachable note.
  useAppStore.setState({
    workspaces: [
      {
        id: 'remote',
        name: 'Server',
        rootPath: 'cooperate-runtime://server/repo',
        connection: { kind: 'server', host: 'buildbox' },
        panels: {},
      },
    ] as never,
    selectedWorkspaceId: 'remote',
  })
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: { ...snapshot([]), result: { ok: false, reason: 'unreachable', message: 'offline' } },
  })
  await render()
  expect(host.textContent).toContain(
    'from buildbox · switching one off applies to this workspace only',
  )
  expect(host.textContent).toContain('No global skills.')
  expect(host.textContent).not.toContain('shared')
  expect(host.textContent).toContain("Can't reach buildbox. The list below may be out of date.")
})
test('T-I-012 T-I-037 T-I-038 T-I-045 expands one row and reverts a failed switch without expanding', async () => {
  const description = 'A useful description. '.repeat(20)
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([skill('alpha', { description }), skill('zebra', { description })]),
  })
  await render()
  const descriptions = () => Array.from(host.querySelectorAll('.skill-description'))
  expect(descriptions().every((d) => d.textContent!.length < description.length)).toBe(true)
  await act(async () => buttons('alpha').click())
  expect(descriptions()[0].textContent).toContain(description)
  expect(buttons('Show less').getAttribute('aria-expanded')).toBe('true')
  await act(async () => buttons('Show less').click())
  expect(descriptions()[0].textContent).not.toContain(description)
  await act(async () => descriptions()[0].dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(descriptions()[0].textContent).toContain(description)
  await act(async () => buttons('zebra').click())
  expect(descriptions()[0].textContent).not.toContain(description)
  expect(descriptions()[1].textContent).toContain(description)
  expect(host.querySelectorAll('pre')).toHaveLength(0)
  expect(window.electronAPI.skillsScopeFile).not.toHaveBeenCalled()
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Use alpha"]')!.click(),
  )
  expect(
    host
      .querySelector('[aria-label="Use alpha"]')
      ?.getAttribute('aria-checked'),
  ).toBe('true')
  expect(host.textContent).toContain("Couldn't apply this change.")
  expect(descriptions()[1].textContent).toContain(description)
})
test('T-I-025 T-I-027 retains known rows after a failed rescan', async () => {
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValueOnce({
    ok: true,
    value: {
      ...snapshot([]),
      result: { ok: false, reason: 'failed', message: 'failure' },
    },
  })
  await act(async () => buttons('Rescan').click())
  expect(host.textContent).toContain('alpha')
  expect(host.textContent).toContain(
    "Couldn't check skills. The list below may be out of date.",
  )
  expect(window.electronAPI.skillsScopeCheck).toHaveBeenCalledTimes(2)
})
test('T-I-048 changes scope and opens a scoped catalog without retired controls', async () => {
  await render()
  await showGlobal()
  expect(host.querySelector('select')).toBeNull()
  expect(host.textContent).toContain('~/.agents/skills/')
  expect(host.querySelector('[aria-label="Available to"]')).toBeNull()
  await act(async () => buttons('Browse catalog…').click())
  expect(
    document.querySelector('[role="dialog"]')?.getAttribute('aria-label'),
  ).toBe('Add to Global')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
    'Install for',
  )
})
test('T-I-029 shows no-folder state without workspace skill controls', async () => {
  useAppStore.setState({ workspaces: [], selectedWorkspaceId: undefined })
  await render()
  expect(host.textContent).toContain(
    'This workspace has no folder open, so it has no skills of its own. Global skills still apply.',
  )
  expect(window.electronAPI.skillsScopeCheck).not.toHaveBeenCalled()
})
test('T-I-039 T-I-040 T-I-049 renders blocked diagnostics and manual-only state', async () => {
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([
      skill('manual', { manualOnly: true }),
      skill('broken', {
        loaded: false,
        problems: [
          {
            kind: 'no-description',
            severity: 'error',
            text: 'Missing a description.',
            action: 'edit',
          },
        ],
      }),
      skill('loser', {
        overriddenBy: { filePath: '/winner', scope: 'workspace' },
      }),
    ]),
  })
  await render()
  expect(host.textContent).toContain('Manual only')
  expect(host.textContent).toContain('Not loading')
  expect(host.textContent).toContain('Overridden by same-named skill')
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Use broken"]')
      ?.disabled,
  ).toBe(true)
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Use loser"]')?.disabled,
  ).toBe(true)
  expect(
    host.querySelector(
      '[data-skill="/repo/skills/broken/SKILL.md"] [aria-label="Available to"]',
    ),
  ).toBeNull()
})
test('T-I-026 discards an older check after a scope change', async () => {
  let release!: (v: unknown) => void
  vi.mocked(window.electronAPI.skillsScopeCheck).mockReturnValueOnce(
    new Promise((r) => {
        release = r
      }) as never,
  )
  await render()
  expect(host.textContent).toContain('Checking skills…')
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValueOnce({
    ok: true,
    value: snapshot([skill('global', { scope: 'global' })]),
  })
  await showGlobal()
  await act(async () =>
    release({ ok: true, value: snapshot([skill('stale')]) }),
  )
  expect(host.textContent).toContain('global')
  expect(host.textContent).not.toContain('stale')
})
test('T-I-065 T-I-066 T-I-067 checklist has grouped in-use agents, immediate choices and preserves off state', async () => {
  await render()
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Available to"]')!
      .click(),
  )
  expect(document.body.textContent).toContain(`Built into ${BRAND.name}`)
  expect(document.body.textContent).toContain(`Run in a ${BRAND.name} terminal`)
  const checks = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'),
  )
  expect(checks.map((c) => c.textContent)).toStrictEqual([
    `✓${BRAND.name} chat and voice`,
    '✓Claude Code',
  ])
  await act(async () => checks[1].click())
  expect(window.electronAPI.skillsScopeChange).toHaveBeenCalledWith(
    expect.anything(),
    {
      type: 'available',
      filePath: '/repo/skills/alpha/SKILL.md',
      targets: [BRAND.pinned.agentDirName],
    },
  )
  expect(host.textContent).toContain("Couldn't apply this change.")
})
test('T-I-080 remote folders use a typed absolute path and failed checks keep the machine context', async () => {
  useAppStore.setState({
    workspaces: [
      {
        id: 'remote',
        name: 'Server',
        rootPath: 'cooperate-runtime://server/repo',
        connection: { kind: 'server', host: 'buildbox' },
        panels: {},
      },
    ] as never,
    selectedWorkspaceId: 'remote',
  })
  await render()
  await act(async () => buttons('+ Add folder…').click())
  expect(host.querySelector('input')?.placeholder).toBe(
    '/absolute/path/on/buildbox',
  )
  await act(async () => buttons('Add').click())
  expect(window.electronAPI.openFolderDialog).not.toHaveBeenCalled()
  expect(window.electronAPI.skillsScopeChange).not.toHaveBeenCalled()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValueOnce({
    ok: true,
    value: {
      ...snapshot([]),
      result: { ok: false, reason: 'unreachable', message: 'offline' },
    },
  })
  await act(async () => buttons('Rescan').click())
  expect(host.textContent).toContain(
    "Can't reach buildbox. The list below may be out of date.",
  )
  expect(host.textContent).toContain('alpha')
})
test('does not let a late catalog add replace a different scope', async () => {
  const entry = {
    id: 'demo',
    name: 'demo',
    description: 'Demo',
    source: { repo: 'a/b', ref: 'main', path: 'demo' },
    format: 'skill-md',
    tags: [],
    provenance: 'user',
    sourceId: 'a/b',
  }
  vi.mocked(window.electronAPI.skillsGetIndex).mockResolvedValue([
    entry,
  ] as never)
  let release!: (v: unknown) => void
  vi.mocked(window.electronAPI.skillsScopeCatalog).mockReturnValue(
    new Promise((r) => {
        release = r
      }) as never,
  )
  await render()
  await act(async () => buttons('Browse catalog…').click())
  const catalogButton = (text: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((b) => b.textContent === text)!
  await act(async () => catalogButton('Add').click())
  await act(async () => catalogButton('Done').click())
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValueOnce({
    ok: true,
    value: snapshot([skill('new-global', { scope: 'global' })]),
  })
  await showGlobal()
  await act(async () =>
    release({ ok: true, value: snapshot([skill('stale')]) }),
  )
  expect(host.textContent).toContain('new-global')
  expect(host.textContent).not.toContain('stale')
})
test('manages Global catalog sources while the GitHub token lives in Connections', async () => {
  Object.assign(window.electronAPI, {
    skillsAddSource: vi.fn(async () => ({
      ok: false,
      error: 'Invalid repository',
    })),
    skillsRemoveSource: vi.fn(async () => ({ ok: true })),
    skillsSetToken: vi.fn(async () => ({ ok: true })),
  })
  await render()
  await showGlobal()
  const details = host.querySelector('.skills-sources-body')!
  const input = details.querySelector<HTMLInputElement>(
    'input[placeholder="owner/repo"]',
  )!
  const set = (el: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await act(async () => set(input, 'bad'))
  await act(async () => buttons('+ Add').click())
  expect(host.textContent).toContain('Use owner/repo, like anthropics/skills.')
  expect(host.textContent).not.toContain('Error:')
  expect(window.electronAPI.skillsAddSource).not.toHaveBeenCalled()
  const source = { id: 'id', repo: 'owner/repo' }
  vi.mocked(window.electronAPI.skillsAddSource).mockResolvedValueOnce({
    ok: true,
    source,
  })
  vi.mocked(window.electronAPI.skillsListSources).mockResolvedValue([source])
  await act(async () => set(input, 'owner/repo'))
  await act(async () => buttons('+ Add').click())
  expect(host.textContent).toContain('owner/repo')
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Remove owner/repo"]')!
      .click(),
  )
  expect(window.electronAPI.skillsRemoveSource).toHaveBeenCalledWith('id')
  expect(host.querySelector('input[type="password"]')).toBeNull()
})

test('phase17 Skills shows the token-specific GitHub rate-limit message', async () => {
  vi.mocked(window.electronAPI.skillsAddSource).mockResolvedValue({ ok: false, error: 'GitHub rate limit with token' })
  await render()
  await showGlobal()
  const input = host.querySelector<HTMLInputElement>('input[placeholder="owner/repo"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'owner/repo')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => buttons('+ Add').click())
  expect(host.textContent).toContain('GitHub is limiting requests. Try again in a few minutes.')
  expect(host.textContent).not.toContain('Add a GitHub token in Connections to raise the limit.')
})

test('identifies a catalog update by its canonical path even when its name contains punctuation', async () => {
  const current = snapshot([
    skill('pdf-tools', {
      filePath: `/repo/${BRAND.pinned.projectDirName}/${BRAND.pinned.agentDirName}/skills/pdf-tools/SKILL.md`,
      fromCatalog: true,
    }),
  ])
  current.config.workspaces['/repo'] = {
    folders: [],
    off: [],
    globalOff: [],
    availableTo: {},
    catalog: [
      {
        skillId: 'pdf',
        name: 'PDF Tools!',
        source: { repo: 'a/b', ref: 'main', path: 'pdf' },
      },
    ],
  }
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: current,
  })
  vi.mocked(window.electronAPI.skillsScopeCatalog).mockResolvedValue({
    ok: true,
    value: current,
  })
  await render()
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
  )
  await act(async () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('.skill-menu button'),
    )
      .find((b) => b.textContent === 'Update from source')!
      .click(),
  )
  expect(window.electronAPI.skillsScopeCatalog).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ id: 'pdf', name: 'PDF Tools!' }),
    true,
  )
})
test('T-I-065 T-I-066 T-I-067 T-I-077 locks the last choice and Pi direct access, and dims availability when off', async () => {
  const value = snapshot([
    skill('cate-only'),
    skill('off', { enabled: false }),
    skill('pi', { filePath: '/repo/.agents/skills/pi/SKILL.md' }),
  ])
  value.agents = ['pi-native', 'claude-code']
  value.config.workspaces['/repo'] = {
    folders: [],
    off: [],
    globalOff: [],
    catalog: [],
    availableTo: { 'skills/cate-only/SKILL.md': [BRAND.pinned.agentDirName] },
  }
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value,
  })
  await render()
  const row = (name: string) =>
    host.querySelector(
      `[data-skill="${name === 'pi' ? '/repo/.agents' : '/repo'}/skills/${name}/SKILL.md"]`,
    )!
  expect(
    row('off').querySelector<HTMLButtonElement>('[aria-label="Available to"]')!
      .disabled,
  ).toBe(true)
  await act(async () =>
    row('cate-only')
      .querySelector<HTMLButtonElement>('[aria-label="Available to"]')!
      .click(),
  )
  expect(
    document.querySelector<HTMLButtonElement>(
      '[role="menuitemcheckbox"][aria-checked="true"]',
    )!.disabled,
  ).toBe(true)
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  )
  await act(async () =>
    row('pi')
      .querySelector<HTMLButtonElement>('[aria-label="Available to"]')!
      .click(),
  )
  const locked = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'),
  ).find((b) => b.textContent === '✓Pi')!
  expect(locked.disabled).toBe(true)
  expect(locked.getAttribute('aria-checked')).toBe('true')
})
test('T-I-013 T-I-046 omits globally disabled rows and keeps From Global read-only menus', async () => {
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([
      skill('local'),
      skill('enabled-global', { scope: 'global' }),
      skill('off-global', { scope: 'global', globallyEnabled: false }),
    ]),
  })
  await render()
  expect(host.textContent).toContain('enabled-global')
  expect(host.textContent).not.toContain('off-global')
  const global = host.querySelector(
    '[data-skill="/repo/skills/enabled-global/SKILL.md"]',
  )!
  expect(global.querySelector('[aria-label="More"]')).toBeNull()
  expect(global.querySelector('[aria-label="Available to"]')).toBeNull()
})
test('T-I-032 T-I-033 cancel does nothing and missing user folders retain only a remove action', async () => {
  const value = snapshot([])
  value.config.workspaces['/repo'] = {
    folders: ['missing'],
    off: [],
    globalOff: [],
    catalog: [],
    availableTo: {},
  }
  if (value.result?.ok) value.result.missingFolders = ['/repo/missing']
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value,
  })
  await render()
  await act(async () => buttons('+ Add folder…').click())
  expect(window.electronAPI.openFolderDialog).toHaveBeenCalledOnce()
  // The picker opens in the workspace's own folder, not where the app was launched.
  expect(window.electronAPI.openFolderDialog).toHaveBeenCalledWith('/repo')
  expect(window.electronAPI.skillsScopeChange).not.toHaveBeenCalled()
  expect(host.textContent).toContain('Not found')
  const user = host
    .querySelector('[aria-label="Remove missing"]')!
    .closest('.skills-folder')!
  expect(user.querySelectorAll('button')).toHaveLength(1)
  expect(
    Array.from(host.querySelectorAll('.skills-folder'))
      .slice(0, 2)
      .every((r) => !r.querySelector('button')),
  ).toBe(true)
})
test('T-I-041 T-I-042 Global shows context menus and locked required rows without workspace chips', async () => {
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([
      skill('global', { scope: 'global', fromCatalog: true }),
      skill('required', { scope: 'required' }),
    ]),
  })
  await showGlobal()
  expect(host.textContent).not.toContain('Overrides global')
  expect(host.querySelectorAll('.line-through')).toHaveLength(0)
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Use required"]')!
      .disabled,
  ).toBe(true)
  await act(async () =>
    host
      .querySelector('[data-skill="/repo/skills/global/SKILL.md"]')!
      .querySelector<HTMLButtonElement>('[aria-label="More"]')!
      .click(),
  )
  expect(
    Array.from(document.querySelectorAll('.skill-menu button')).map(
      (b) => b.textContent,
    ),
  ).toStrictEqual([fileManagerLabel(t), 'Open in editor', 'Update from source'])
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  )
  await act(async () =>
    host
      .querySelector('[data-skill="/repo/skills/required/SKILL.md"]')!
      .querySelector<HTMLButtonElement>('[aria-label="More"]')!
      .click(),
  )
  expect(
    Array.from(document.querySelectorAll('.skill-menu button')).map(
      (b) => b.textContent,
    ),
  ).toStrictEqual([fileManagerLabel(t), 'Open in editor'])
})

const bodyButton = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === text,
  )!
const setInput = (el: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
test('T-I-051 Retry checks again, keeps rows, and removes a failed-check note on success', async () => {
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockRejectedValueOnce(
    new Error('offline'),
  )
  await act(async () => buttons('Rescan').click())
  expect(host.querySelectorAll('[data-skill]')).toHaveLength(2)
  await act(async () => buttons('Retry').click())
  expect(window.electronAPI.skillsScopeCheck).toHaveBeenCalledTimes(3)
  expect(host.querySelector('.skill-note')).toBeNull()
})
test('T-I-043 failed reveal has one sentence without Retry; failed open keeps Settings open', async () => {
  await render()
  useUIStore.getState().openSettings({ screen: 'workspace', workspaceId: 'ws', section: 'skills' })
  vi.mocked(window.electronAPI.skillsScopeFile).mockResolvedValue({
    ok: false,
    error: 'The file could not be opened.',
  })
  for (const action of [fileManagerLabel(t), 'Open in editor']) {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
    )
    await act(async () => bodyButton(action).click())
    const note = host.querySelector('.skill-note')!
    expect(note.textContent).not.toContain('Error:')
    expect(note.textContent).toContain('The file could not be opened.')
    if (action === fileManagerLabel(t))
      expect(note.querySelector('button')).toBeNull()
    expect(useUIStore.getState().showSettings).toBe(true)
  }
})
test('T-I-052 failed availability and update restore controls and Retry clears the note', async () => {
  const current = snapshot([
    skill('alpha', {
      fromCatalog: true,
      filePath: `/repo/${BRAND.pinned.projectDirName}/${BRAND.pinned.agentDirName}/skills/alpha/SKILL.md`,
    }),
  ])
  current.config.workspaces['/repo'] = {
    folders: [],
    off: [],
    globalOff: [],
    availableTo: {},
    catalog: [
      {
        skillId: 'alpha',
        name: 'alpha',
        source: { repo: 'a/b', ref: 'main', path: 'alpha' },
      },
    ],
  }
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: current,
  })
  await render()
  await act(async () => buttons('All agents').click())
  await act(async () => bodyButton('✓Claude Code').click())
  expect(bodyButton('✓Claude Code').getAttribute('aria-checked')).toBe('true')
  expect(buttons('All agents')).toBeTruthy()
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  )
  vi.mocked(window.electronAPI.skillsScopeChange).mockResolvedValue({
    ok: true,
    value: current,
  })
  await act(async () => buttons('Retry').click())
  expect(host.querySelector('.skill-note')).toBeNull()
  vi.mocked(window.electronAPI.skillsScopeCatalog)
    .mockResolvedValueOnce({ ok: false, error: 'Could not update the files.' })
    .mockResolvedValue({ ok: true, value: current })
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
  )
  await act(async () => bodyButton('Update from source').click())
  expect(
    host
      .querySelector('[aria-label="Use alpha"]')
      ?.getAttribute('aria-checked'),
  ).toBe('true')
  expect(host.textContent).toContain('Could not update the files.')
  await act(async () => buttons('Retry').click())
  expect(host.querySelector('.skill-note')).toBeNull()
  expect(window.electronAPI.skillsScopeCatalog).toHaveBeenCalledTimes(2)
})
const catalogEntry = {
  id: 'a/b:demo',
  name: 'demo',
  description: 'Catalog description',
  source: { repo: 'a/b', ref: 'main', path: 'demo' },
  format: 'skill-md' as const,
  tags: [],
  provenance: 'user' as const,
  sourceId: 'a/b',
}
test('T-I-053 T-I-054 catalog header, preview, add, already-added, refresh and Done', async () => {
  vi.mocked(window.electronAPI.skillsGetIndex).mockResolvedValue([catalogEntry])
  Object.assign(window.electronAPI, {
    skillsRefresh: vi.fn(async () => [catalogEntry]),
    skillsGetPreview: vi.fn(async () => 'Preview body'),
  })
  const added = snapshot([])
  added.config.workspaces['/repo'] = {
    folders: [],
    off: [],
    globalOff: [],
    availableTo: {},
    catalog: [
      { skillId: catalogEntry.id, name: 'demo', source: catalogEntry.source },
    ],
  }
  vi.mocked(window.electronAPI.skillsScopeCatalog).mockResolvedValue({
    ok: true,
    value: added,
  })
  await render()
  await act(async () => buttons('Browse catalog…').click())
  expect(
    document.querySelector('[role="dialog"]')?.getAttribute('aria-label'),
  ).toBe('Add to Project')
  expect(document.querySelector('[aria-label="Search catalog"]')).not.toBeNull()
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'Catalog description',
  )
  await act(async () => bodyButton('demo').click())
  expect(document.querySelector('.skill-preview')?.textContent).toBe(
    'Preview body',
  )
  await act(async () => bodyButton('Add').click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    '✓ Added',
  )
  await act(async () => bodyButton('Refresh').click())
  expect(window.electronAPI.skillsRefresh).toHaveBeenCalledOnce()
  await act(async () => bodyButton('Done').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => buttons('Browse catalog…').click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    '✓ Added',
  )
  expect(bodyButton('Add')).toBeUndefined()
})
test('T-I-055 catalog loading, no match, failed add text and Retry', async () => {
  let release!: (value: (typeof catalogEntry)[]) => void
  vi.mocked(window.electronAPI.skillsGetIndex).mockReturnValueOnce(
    new Promise((r) => {
        release = r
      }),
  )
  vi.mocked(window.electronAPI.skillsScopeCatalog)
    .mockResolvedValueOnce({
      ok: false,
      error: 'The folder already exists; Cate left it alone.',
    })
    .mockResolvedValue({ ok: true, value: snapshot([]) })
  await render()
  await act(async () => buttons('Browse catalog…').click())
  expect(document.body.textContent).toContain('Loading catalog…')
  await act(async () => release([catalogEntry]))
  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Search catalog"]',
  )!
  await act(async () => setInput(input, 'xyz'))
  expect(document.body.textContent).toContain('No skills match “xyz”.')
  await act(async () => setInput(input, ''))
  await act(async () => bodyButton('Add').click())
  const note = document.querySelector('.skills-catalog .skill-note')!
  expect(note.textContent).toBe(
    'The folder already exists; Cate left it alone.Retry',
  )
  await act(async () => bodyButton('Retry').click())
  expect(document.querySelector('.skills-catalog .skill-note')).toBeNull()
})
test.each(['empty', 'failed'])(
  'T-I-055 %s catalog does not claim an empty search has no matches',
  async (mode) => {
    if (mode === 'failed')
      vi.mocked(window.electronAPI.skillsGetIndex).mockRejectedValueOnce(
        new Error('offline'),
      )
    await render()
    await act(async () => buttons('Browse catalog…').click())
    expect(document.body.textContent).not.toContain('No skills match “”.')
    if(mode==='empty') expect(document.body.textContent).toContain('No skills in the catalog.')
    if (mode === 'failed')
      expect(document.body.textContent).toContain("Couldn't load the catalog.")
  },
)
test('copy failures stay red without blocking the skill; notes render inline code', async () => {
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({
    ok: true,
    value: snapshot([
      skill('copy', {
        problems: [
          {
            kind: 'copy-failed',
            severity: 'warning',
            text: "Couldn't copy this skill to Claude Code.",
            action: 'retry',
          },
        ],
      }),
      skill('header', {
        problems: [
          {
            kind: 'header-not-closed',
            severity: 'error',
            text: "The header block isn't closed — add `---` after line 3.",
            action: 'edit',
          },
        ],
      }),
    ]),
  })
  await render()
  const copy = host.querySelector('[data-skill="/repo/skills/copy/SKILL.md"]')!
  expect(copy.querySelector('.skill-note.warning')).toBeNull()
  expect(
    copy.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled,
  ).toBe(false)
  expect(copy.textContent).not.toContain('Not loading')
  expect(host.querySelector('.skill-note code')?.textContent).toBe('---')
  expect(host.textContent).not.toContain('`---`')
})
test('remote path row and menu omit local Reveal', async () => {
  useAppStore.setState({
    workspaces: [
      {
        id: 'ws',
        name: 'Remote',
        rootPath: 'cooperate-runtime://remote/repo',
        connection: { kind: 'server', host: 'buildbox' },
        panels: {},
      },
    ] as never,
  })
  await render()
  await act(async () => buttons('+ Add folder…').click())
  expect(host.querySelector('.skills-folder-add input')).not.toBeNull()
  expect(buttons('Add').classList.contains('skills-emphasis')).toBe(true)
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
  )
  expect(document.querySelector('.skill-menu')?.textContent).toContain(
    'Open in editor',
  )
  expect(document.querySelector('.skill-menu')?.textContent).not.toContain(
    fileManagerLabel(t),
  )
})
test('folder failure is under its header and short descriptions need no expansion', async () => {
  vi.mocked(window.electronAPI.openFolderDialog).mockResolvedValue('/extra')
  vi.mocked(window.electronAPI.skillsScopeFile).mockRejectedValue(
    new Error('The file could not be read.'),
  )
  await render()
  await act(async () => buttons('+ Add folder…').click())
  const block = [...host.querySelectorAll('.skills-block')].find(block => block.textContent?.includes('Skill folders'))!
  expect(
    block
      .querySelector('.skills-header + .skills-intro')
      ?.nextElementSibling?.classList.contains('settings-notice-error'),
  ).toBe(true)
  await act(async () => buttons('alpha').click())
  expect(host.querySelector('.skill-description')?.textContent).toBe('Useful skill')
  expect(host.querySelector('.skill-preview')).toBeNull()
  expect(buttons('Show more')).toBeUndefined()
  expect(window.electronAPI.skillsScopeFile).not.toHaveBeenCalled()
})
test('initial checking state shows the quiet block instead of the no-skills message', async () => {
  vi.mocked(window.electronAPI.skillsScopeCheck).mockReturnValue(
    new Promise(() => {}),
  )
  await render()
  expect(host.textContent).toContain('Checking skills…')
  expect(host.textContent).not.toContain('No skills in these folders.')
})
test('menu consumes Escape and supports keyboard focus', async () => {
  await render()
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
  )
  const settingsEscape = vi.fn()
  document.addEventListener('keydown', settingsEscape)
  try {
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    )
    expect(document.activeElement?.textContent).toBe(fileManagerLabel(t))
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    )
    expect(document.activeElement?.textContent).toBe('Open in editor')
    settingsEscape.mockClear()
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    )
    expect(settingsEscape).not.toHaveBeenCalled()
    expect(document.querySelector('.skill-menu')).toBeNull()
  } finally {
    document.removeEventListener('keydown', settingsEscape)
  }
})
test('T-U-20.1.06 Skill folders shows the agent skills path from the brand registry', async () => {
  vi.resetModules()
  vi.doMock('../../shared/brand', () => swappedBrandModule())
  try {
    // The folder list is the part of Settings → Skills that names the agent's folder.
    const { SkillFolders } = await import('./SkillFolders')
    host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    dispose = () => { act(() => root.unmount()); host.remove() }
    await act(async () => root.render(
      <SkillFolders global={false} remote={false} machine="This Mac" root="/repo" home="/home" folders={[]} missing={[]} onChange={() => {}} />,
    ))
    expect(host.textContent).toContain('.zzfolder/zzagent/skills/')
    expect(host.textContent).not.toContain('cate-agent')
    expect(host.textContent).not.toContain('.cooperate/')
  } finally {
    vi.doUnmock('../../shared/brand')
    vi.resetModules()
  }
})
test('T-U-20.1.06 Skill folders shows the configured agent skills path with the real registry', async () => {
  await render()
  expect(host.textContent).toContain(`${BRAND.pinned.projectDirName}/${BRAND.pinned.agentDirName}/skills/`)
})

// Phase 20 (CoOperate Rename), REQ-023. Test Plan: cooperate-rename
test('T-U-20.1.43 the shipped switch hides the catalog', async () => {
  const actual = await vi.importActual<typeof import('../../shared/skillsCatalogSwitch')>('../../shared/skillsCatalogSwitch')
  expect(actual.SKILLS_CATALOG_ENABLED).toBe(false)
})

test('T-U-20.1.43 with the catalog hidden: no Browse catalog… button on either screen, no Catalog sources section', async () => {
  catalogSwitch.on = false
  await render()
  expect(host.querySelector('.skills-header .skills-actions')?.textContent).toBe('Rescan')
  expect(host.textContent).not.toContain('Browse catalog')
  await showGlobal()
  expect(host.querySelector('.skills-header .skills-actions')?.textContent).toBe('Rescan')
  expect(host.textContent).not.toContain('Browse catalog')
  expect(host.textContent).not.toContain('Catalog sources')
  expect(window.electronAPI.skillsListSources).not.toHaveBeenCalled()
})

test('T-U-20.1.43 the empty global list reads without the catalog', async () => {
  catalogSwitch.on = false
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({ ok: true, value: snapshot([]) })
  await showGlobal()
  expect(host.textContent).toContain('No global skills yet. Add a folder…')
  expect(host.textContent).not.toMatch(/catalog/i)
})

test('T-U-20.1.43 a skill once added from the catalog offers no "update from source" action', async () => {
  catalogSwitch.on = false
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({ ok: true, value: snapshot([skill('global', { scope: 'global', fromCatalog: true })]) })
  await showGlobal()
  await act(async () =>
    host.querySelector('[data-skill="/repo/skills/global/SKILL.md"]')!.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click(),
  )
  expect(Array.from(document.querySelectorAll('.skill-menu button')).map((b) => b.textContent)).toStrictEqual([fileManagerLabel(t), 'Open in editor'])
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
})

test('T-U-120 lists two skills from the same extension in one locked block in both settings tabs and opens their text read-only',async()=>{
  const skills=['follow-ups','outreach'].map(name=>skill(name,{scope:'extension',extension:{id:'crm',name:'CRM',version:4}}))
  await render()
  vi.mocked(window.electronAPI.skillsScopeCheck).mockResolvedValue({ok:true,value:snapshot(skills)})
  vi.mocked(window.electronAPI.skillsScopeFile).mockResolvedValue({ok:true,value:{content:'Change records only through actions.',locator:skills[0].filePath}})
  for (const tab of ['global','workspace'] as const) {
    if(tab==='global') await showGlobal()
    else await act(async()=>skillRoot.render(<SkillsSettings scope="workspace" workspaceId="ws" />))
    expect(host.textContent?.match(/From the CRM extension/g)).toHaveLength(1)
    for(const s of skills) {
      const row=host.querySelector<HTMLElement>(`[data-skill="${s.filePath}"]`)!
      expect(row).toBeTruthy();expect(row.querySelector('.skill-hover-button')).toBeNull()
      expect(row.querySelector<HTMLInputElement>('button[role="switch"]')?.getAttribute('aria-disabled') ?? row.querySelector('button[disabled]')).toBeTruthy()
    }
    await act(async()=>host.querySelector<HTMLElement>(`[data-skill="${skills[0].filePath}"]`)!.click())
    expect(host.querySelector('pre')?.textContent).toContain('only through actions')
    expect(host.querySelector('textarea')).toBeNull()
  }
})
