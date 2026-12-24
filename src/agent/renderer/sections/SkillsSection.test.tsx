import React from 'react'
import { act } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock(import('./navigation'), async original => ({ ...await original<typeof import('./navigation')>(), openFile: vi.fn(async () => {}) }))
import { openFile } from './navigation'
import { SkillsSection } from './SkillsSection'
import { PiAgentFrame } from '../PiAgentFrame'
import { overviewHasContent } from '../voice/VoiceRowOne'
import { reloadSlideOutPrefs, useSlideOutPrefs } from '../slideout/slideOutPrefs'
import { useSlideOutOpen } from '../slideout/slideOutPrefs'
import { WS, click, key, overview, render, seed, seedWorkspace, stubElectron, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
let api: ReturnType<typeof stubElectron>
const skill = { name: 'Research', path: '/skills/research/SKILL.md', lastAt: '2026-10-08T10:00:00.000Z' }
beforeEach(() => { api = stubElectron(); seedWorkspace(); localStorage.clear(); useSlideOutPrefs.setState({ collapsed: [] }); vi.mocked(openFile).mockClear() })
afterEach(() => view?.unmount())

test('renders skills with count and keyboard navigation, preserving collapse preference', async () => {
  seed(overview({ skills: [skill] }))
  view = render(<SkillsSection actorId="lead" workspaceId={WS} />)
  expect(view.host.querySelector('[data-section-count]')?.textContent).toBe('1')
  expect(view.host.querySelector('[data-skill-name]')?.textContent).toBe('Research')
  await act(async () => key(view!.host.querySelector('[data-skill-row]')!, 'Enter'))
  expect(openFile).toHaveBeenCalledWith(WS, skill.path, 'lead-panel', false, { markdownPreview: true })
  await act(async () => {
    api.showContextMenu.mockResolvedValueOnce('open-as-tab')
    click(view!.host.querySelector('[data-skill-more]'))
  })
  expect(openFile).toHaveBeenLastCalledWith(WS, skill.path, 'lead-panel', true, { markdownPreview: true })
  click(view.host.querySelector('.pi-section-head'))
  expect(view.host.querySelector('[data-skill-row]')).toBeNull()
  act(() => reloadSlideOutPrefs())
  expect(useSlideOutPrefs.getState().collapsed).toContain('skills')
})

test('treats a skills-only overview as content and shows it in the shared frame', () => {
  const data = overview({ skills: [skill] })
  seed(data)
  expect(overviewHasContent(data)).toBe(true)
  view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  click(view.host.querySelector('[data-slideout-button]'))
  expect(view.host.querySelector('[data-section="skills"]')).not.toBeNull()
  expect(view.host.textContent).not.toContain('Nothing to show')
})

test('hides empty, older and terminal overviews', () => {
  seed(overview())
  view = render(<SkillsSection actorId="lead" workspaceId={WS} />)
  expect(view.host.textContent).toBe('')
  act(() => seed(overview({ actor: { id: 'lead', name: 'Terminal', host: 'terminal', workspaceId: WS, color: '#3b82f6' }, skills: [skill] })))
  expect(view.host.textContent).toBe('')
})

test('asks for the agent\'s skills once its details are open, also when they are empty; a terminal has none to ask for', () => {
  const skills = vi.fn(async () => {})
  Object.assign(window.electronAPI, { agentOverviewSkills: skills })
  useSlideOutOpen.setState({ panels: {} })
  seed(overview())
  view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  expect(skills).not.toHaveBeenCalled()
  click(view.host.querySelector('[data-slideout-button]'))
  expect(view.host.querySelector('[data-section="skills"]')).toBeNull()
  expect(skills.mock.calls).toStrictEqual([[WS, 'lead']])
  view.unmount()
  skills.mockClear()
  act(() => seed(overview({ actor: { id: 'lead', name: 'Terminal', host: 'terminal', workspaceId: WS, color: '#3b82f6' } })))
  view = render(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  expect(skills).not.toHaveBeenCalled()
})
