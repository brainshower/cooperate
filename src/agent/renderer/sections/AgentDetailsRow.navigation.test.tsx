import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('./navigation', async original => ({ ...await original<typeof import('./navigation')>(), performAction: vi.fn() }))
import { performAction } from './navigation'
import { SubAgentRow } from './AgentDetailsRow'
import { overview, subAgent, render, stubElectron, seedWorkspace, type Rendered } from '../test-support/overviewFixtures'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); vi.clearAllMocks() })
test('shows failed navigation inline for an open agent and allows retry', async () => {
  stubElectron(); seedWorkspace()
  vi.mocked(performAction).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  view = render(<SubAgentRow agent={subAgent({ id: 'agent' })} parent={overview()} workspaceId="ws" pause={{ workspace: false, actors: [], teams: [] }} ancestors={[]} expanded onToggle={() => {}} />)
  const button = view.host.querySelector<HTMLButtonElement>('[data-go-to-button]')!
  await act(async () => button.click())
  expect(view.host.querySelector('[role="alert"]')?.textContent).toMatch(/could not|can't/i)
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(performAction).toHaveBeenCalledTimes(2)
  expect(view.host.querySelector('[role="alert"]')).toBeNull()
})
test('suppresses repeated clicks while the open action is pending', async () => {
  stubElectron(); seedWorkspace()
  let finish!: (value: boolean) => void
  vi.mocked(performAction).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  view = render(<SubAgentRow agent={subAgent({ id: 'agent' })} parent={overview()} workspaceId="ws" pause={{ workspace: false, actors: [], teams: [] }} ancestors={[]} expanded onToggle={() => {}} />)
  const button = view.host.querySelector<HTMLButtonElement>('[data-go-to-button]')!
  await act(async () => { button.click(); button.click() })
  expect(performAction).toHaveBeenCalledOnce()
  expect(button.disabled).toBe(true)
  await act(async () => finish(true))
  expect(button.disabled).toBe(false)
})
