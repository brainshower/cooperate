// Catalog source and skill folder entry errors on the Global Skills screen.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import { SkillCatalogSources } from './SkillCatalogSources'
import { SkillFolders } from './SkillFolders'
import { useUIStore } from '../stores/uiStore'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
const addSource = vi.fn()
const listSources = vi.fn()

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  addSource.mockReset()
  listSources.mockReset().mockResolvedValue([{ id: 'anthropic', repo: 'anthropics/skills' }])
  Object.assign(window.electronAPI, {
    skillsAddSource: addSource,
    skillsListSources: listSources,
    skillsRemoveSource: vi.fn(async () => ({ ok: true })),
    openFolderDialog: vi.fn(async () => null),
  })
  useUIStore.setState({ showSettings: false, settingsTarget: null })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const button = (text: string): HTMLButtonElement =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent === text)!
const alertText = (): string | undefined => host.querySelector('[role="alert"]')?.textContent ?? undefined

async function enterSource(repo: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[placeholder="owner/repo"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, repo)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('+ Add').click())
}

async function showSources(): Promise<void> {
  await act(async () => root.render(<SkillCatalogSources />))
}

test('phase17 T-I-035 shows each catalog source and skill folder entry error', async () => {
  await showSources()

  await enterSource('not a repo')
  expect(alertText()).toBe('Use owner/repo, like anthropics/skills. ')
  expect(addSource).not.toHaveBeenCalled()

  await enterSource('Anthropics/Skills')
  expect(alertText()).toBe('This source is already in the list. ')
  expect(addSource).not.toHaveBeenCalled()

  addSource.mockResolvedValueOnce({
    ok: false,
    error: 'GitHub 404 for https://api.github.com/repos/owner/missing',
  })
  await enterSource('owner/missing')
  expect(alertText()).toBe("Couldn't find this repo on GitHub. ")
  expect(button('Open Connections')).toBeUndefined()

  addSource.mockResolvedValueOnce({ ok: false, error: 'GitHub rate limit' })
  await enterSource('owner/busy')
  expect(alertText()).toBe(
    'GitHub is limiting requests. Add a GitHub token in Connections to raise the limit. ' +
      'Open Connections'
  )
  await act(async () => button('Open Connections').click())
  expect(useUIStore.getState().showSettings).toBe(true)
  expect(useUIStore.getState().settingsTarget).toStrictEqual({
    screen: 'global',
    section: 'connections',
    anchor: 'github',
  })

  const onChange = vi.fn()
  vi.mocked(window.electronAPI.openFolderDialog).mockResolvedValueOnce('/home/me/team-skills/')
  await act(async () =>
    root.render(
      <SkillFolders
        global
        remote={false}
        machine="this Mac"
        root=""
        home="/home/me"
        folders={['/home/me/team-skills']}
        missing={[]}
        onChange={onChange}
      />
    )
  )
  await act(async () => button('+ Add folder…').click())
  expect(alertText()).toBe('This folder is already in the list.')
  expect(onChange).not.toHaveBeenCalled()
})

test('phase17 T-I-035 a GitHub 403 that is not a rate limit says GitHub refused access, not a rate limit', async () => {
  await showSources()
  addSource.mockResolvedValueOnce({
    ok: false,
    error: 'GitHub 403 for https://api.github.com/repos/owner/blocked',
  })
  await enterSource('owner/blocked')
  expect(alertText()).toBe('GitHub refused access to this repo. Check that it exists and that your GitHub token can read it. ')
  expect(alertText()).not.toContain('limiting requests')
  expect(button('Open Connections')).toBeUndefined()

  // With a token saved, nothing in Connections would help, so no button.
  addSource.mockResolvedValueOnce({ ok: false, error: 'GitHub rate limit with token' })
  await enterSource('owner/busy-with-token')
  expect(alertText()).toBe('GitHub is limiting requests. Try again in a few minutes. ')
  expect(button('Open Connections')).toBeUndefined()
})
