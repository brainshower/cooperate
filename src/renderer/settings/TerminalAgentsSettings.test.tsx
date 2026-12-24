// @vitest-environment jsdom
// Test Plan: cooperate-rename §4.2.1
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { TerminalAgentsSettings } from './TerminalAgentsSettings'
import { SettingsWorkspaceContext } from './SettingsWorkspaceContext'
import { useSettingsStore } from '../stores/settingsStore'
import { useUIStore } from '../stores/uiStore'
import { CLI_PERMISSIONS } from '../../shared/cliPermissions'
import { i18n, t } from '../../shared/i18n'
import { BRAND } from '../../shared/brand'
import { SWAPPED_PINNED, swappedBrandModule } from '../../test/brandSwap'
import { setI18n } from 'react-i18next'
import settingsText from '../../shared/i18n/locales/en/settings.json'
const COMMAND = BRAND.pinned.cliCommand
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
beforeEach(() => {
  Object.assign(window, { electronAPI: { settingsSet: vi.fn(async () => {}) } })
  useSettingsStore.setState({ cliEnabled: true, cliTerminalInputEnabled: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
test('phase17 T-I-047 keeps every permission cell while the master switch disables the grid, and has no skill switch', () => {
  act(() => root.render(<TerminalAgentsSettings />))
  const cells = [...host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')]
  expect(host.querySelectorAll('tbody tr')).toHaveLength(CLI_PERMISSIONS.length)
  expect(cells.length).toBeGreaterThan(10)
  const choices = cells.map(cell => cell.getAttribute('aria-checked'))
  act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(cells.every(cell => cell.disabled)).toBe(true)
  expect(cells.map(cell => cell.getAttribute('aria-checked'))).toStrictEqual(choices)
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(1)
  expect(host.textContent).not.toContain('Reinstall')
  expect(host.textContent).not.toContain('Workspace Configuration')
})
test('phase17 T-I-047 labels the switch, stacks each area over its description and explains the off state', () => {
  expect(t('settings:intros.terminalAgents')).toContain(
    'These also apply to coding agents the agent starts for you. The agent itself always has full access.',
  )
  act(() => root.render(<TerminalAgentsSettings />))
  const toggle = host.querySelector('[role="switch"]')!
  expect(toggle.getAttribute('aria-label')).toBe('Let terminal agents control CoOperate')
  for (const row of host.querySelectorAll('tbody tr')) {
    const [name, description] = [...row.querySelector('td')!.children]
    expect(name.tagName).toBe('DIV')
    expect(name.textContent?.trim()).toBeTruthy()
    expect(description.tagName).toBe('P')
    expect(description.textContent?.trim()).toBeTruthy()
  }
  const workspaceRow = [...host.querySelectorAll('tbody tr')]
    .find(row => row.querySelector('td div')?.textContent === 'Workspace')!
  expect(workspaceRow.querySelector('td p')?.textContent)
    .toBe('Search and read documents in the workspace the agent runs in.')
  expect(host.textContent).not.toContain(`The ${COMMAND} command is off.`)
  act(() => (toggle as HTMLButtonElement).click())
  expect(host.textContent).toContain(`The ${COMMAND} command is off.`)
  expect(host.textContent)
    .toContain("The boxes keep their choices and can't be changed while the command is off.")
})
test('phase17 T-I-047 includes the workspace permissions link only with a workspace', () => {
  act(() => root.render(<SettingsWorkspaceContext.Provider value={{ id:'ws',name:'Project' }}><TerminalAgentsSettings /></SettingsWorkspaceContext.Provider>))
  expect(host.textContent).toContain('Workspace Configuration')
  expect(host.textContent).toContain('Project')
  const link = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Workspace Configuration (Project) → Terminal agents')!
  const notice = link.closest('.mt-7')!
  expect(notice.textContent).toBe('How this workspace is set up for these agents ' +
    `(status, the ${COMMAND} skill) is in Workspace Configuration (Project) → Terminal agents.`)
  expect(notice.querySelector('code')?.textContent).toBe(COMMAND)
  const openSettings = vi.fn(), original = useUIStore.getState().openSettings
  useUIStore.setState({ openSettings })
  try { act(() => link.click()) } finally { useUIStore.setState({ openSettings: original }) }
  expect(openSettings).toHaveBeenCalledWith({
    screen: 'workspace', workspaceId: 'ws', section: 'terminal-agents', anchor: undefined,
  })
})

test('phase17 permission cell tooltip shows the Browser Control commands on keyboard focus and removes them on blur', () => {
  vi.useFakeTimers()
  try {
    act(() => root.render(<TerminalAgentsSettings />))
    const cell = host.querySelector<HTMLButtonElement>('[data-cli-permission="cliBrowserControlEnabled"]')!
    expect(cell).not.toBeNull()
    act(() => cell.focus())
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    act(() => vi.advanceTimersByTime(250))
    const tooltip = document.body.querySelector('[role="tooltip"]')!
    expect(tooltip.textContent).toContain('Browser')
    expect(tooltip.textContent).toContain(`${COMMAND} browser`)
    expect(cell.getAttribute('aria-describedby')).toBe(tooltip.id)
    expect(cell.hasAttribute('title')).toBe(false)
    act(() => cell.blur())
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(cell.hasAttribute('aria-describedby')).toBe(false)
  } finally { vi.useRealTimers() }
})

test('phase17 T-I-047 explains the permission columns above the grid and dims only the grid while off', () => {
  act(() => root.render(<TerminalAgentsSettings />))
  const heading = host.querySelector('[data-anchor="permissions"] .settings-subheading')!
  const intro = heading.nextElementSibling!
  expect(intro.tagName).toBe('P')
  expect([...intro.querySelectorAll('b')].map((b) => b.textContent)).toStrictEqual(['Read', 'Navigate', 'Control'])
  expect(intro.querySelector('code')?.textContent).toBe(COMMAND)
  expect([...host.querySelectorAll('thead th')].map((th) => th.textContent)).toStrictEqual(['Area', 'Read', 'Navigate', 'Control'])
  expect(host.querySelector('table')!.classList.contains('opacity-[.45]')).toBe(false)
  act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
  expect(host.querySelector('table')!.classList.contains('opacity-[.45]')).toBe(true)
  expect(heading.closest('.opacity-\\[\\.45\\]')).toBeNull()
  expect(host.querySelector('.settings-notice strong')?.textContent).toBe(`The ${COMMAND} command is off.`)
})

// A registry swap needs a fresh i18n instance: the default variables are read
// from the registry when the instance is created (src/test/i18nSetup.ts made
// the shared one before this file ran). Re-importing the component after
// resetModules + doMock re-runs src/renderer/i18n.ts, which builds a new
// instance from the swapped registry and hands it to react-i18next; afterEach
// gives react-i18next the real instance back.
describe('with the registry swapped', () => {
  afterEach(() => { vi.doUnmock('../../shared/brand'); vi.resetModules(); setI18n(i18n) })
  async function swappedScreen() {
    vi.resetModules()
    vi.doMock('../../shared/brand', () => swappedBrandModule())
    const { TerminalAgentsSettings: Swapped } = await import('./TerminalAgentsSettings')
    const { useSettingsStore: swappedStore } = await import('../stores/settingsStore')
    const { SettingsWorkspaceContext: SwappedContext } = await import('./SettingsWorkspaceContext')
    swappedStore.setState({ cliEnabled: true })
    return { Swapped, swappedStore, SwappedContext }
  }
  const oldCommand = new RegExp(`(?<![\\w-])${COMMAND}(?![\\w-])`)

  it('T-U-20.1.30 the enable text, intro, off notice, workspace link and every permission line name the swapped command', async () => {
    const { Swapped, swappedStore, SwappedContext } = await swappedScreen()
    act(() => root.render(<SwappedContext.Provider value={{ id: 'ws', name: 'Project' }}><Swapped /></SwappedContext.Provider>))
    const code = [...host.querySelectorAll('code')].map((node) => node.textContent)
    expect(code.length).toBeGreaterThanOrEqual(3)
    expect(new Set(code)).toStrictEqual(new Set([SWAPPED_PINNED.cliCommand]))
    expect(host.textContent).toContain(`through the ${SWAPPED_PINNED.cliCommand} command`)
    expect(host.textContent).toContain(`(status, the ${SWAPPED_PINNED.cliCommand} skill)`)
    // One line per CLI permission: every cell whose text names the command.
    const cells = settingsText.terminalAgents.cells as Record<string, string>
    const named = Object.keys(cells).filter((key) => cells[key].includes('{{cliCommand}}'))
    expect(named.length).toBeGreaterThanOrEqual(12)
    for (const key of named) {
      const label = host.querySelector(`[data-cli-permission="${key}"]`)!.getAttribute('aria-label')!
      expect(label, key).toMatch(new RegExp(`^${SWAPPED_PINNED.cliCommand} `))
      expect(label, key).not.toMatch(oldCommand)
    }
    act(() => swappedStore.setState({ cliEnabled: false }))
    expect(host.querySelector('.settings-notice strong')?.textContent).toBe(`The ${SWAPPED_PINNED.cliCommand} command is off.`)
    expect(host.textContent).not.toMatch(oldCommand)
  })

  it('T-U-20.1.30 a string passing its own value still overrides the default variable', async () => {
    await swappedScreen()
    const { t: swappedT } = await import('../../shared/i18n')
    expect(swappedT('settings:terminalAgents.cells.cliNotifyEnabled')).toMatch(/^`zzcmd notify/)
    expect(swappedT('settings:terminalAgents.cells.cliNotifyEnabled', { cliCommand: 'other' })).toMatch(/^`other notify/)
    // The real instance is untouched by the swap.
    expect(t('settings:terminalAgents.cells.cliNotifyEnabled')).toMatch(new RegExp(`^\\\`${COMMAND} notify`))
  })
})
