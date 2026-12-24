// @vitest-environment jsdom
// Test Plan: external-tools §4.2.4, external-tools §4.3.3, external-tools §4.3.4
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import type { ToolRecord } from '../../shared/externalTools/types'
import { ToolDetail } from './ToolDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-21a.2.10 a Figma write is forced Off and explains why it cannot be enabled', async () => {
  vi.stubGlobal('electronAPI', {
    externalTools: {
      health: async () => ({ status: 'connected' }),
      onChanged: () => () => {},
    },
  })
  const tool: ToolRecord = {
    id: 'figma', galleryId: 'figma', name: 'Figma', enabled: true, kind: 'web', signIn: 'none',
    actions: { use_figma: { setting: 'on' } },
    knownActions: [{ name: 'use_figma', inputSchema: { type: 'object' } }],
  }
  const node = document.createElement('div')
  const root = createRoot(node)
  document.body.append(node)
  try {
    await act(async () => { root.render(<ToolDetail tool={tool} onBack={() => {}} />) })

    const row = node.querySelector('[role="group"][aria-label="use_figma"]')!
    expect(node.textContent).toContain('Connected')
    expect(row.querySelector('[aria-pressed="true"]')?.textContent).toBe('Off')
    expect([...row.querySelectorAll('button')].find(button => button.textContent === 'On')?.disabled).toBe(true)
    expect(row.querySelector('[title]')?.getAttribute('title')).toBe("Figma's desktop server only reads.")
  } finally {
    act(() => root.unmount())
    node.remove()
    vi.unstubAllGlobals()
  }
})

const sample: ToolRecord = {
  id: 'sample', name: 'Sample', kind: 'web', url: 'https://example.invalid/mcp', enabled: true,
  addedBy: 'gallery', signIn: 'browser', actions: {},
  knownActions: [{ name: 'read_sample', description: 'Read the sample', inputSchema: { type: 'object' } }],
}

async function withDetail(tool: ToolRecord, check: (node: HTMLDivElement) => Promise<void> | void) {
  vi.stubGlobal('electronAPI', { externalTools: {
    health: async () => ({ status: 'connected', account: 'fixture@example.invalid', actionCount: 1 }),
    workspaceOffCount: async () => 2,
    onChanged: () => () => {},
    remove: vi.fn(async () => {}),
  } })
  const node = document.createElement('div')
  const root = createRoot(node)
  document.body.append(node)
  try {
    await act(async () => { root.render(<ToolDetail tool={tool} onBack={() => {}} />) })
    await check(node)
  } finally {
    act(() => root.unmount())
    node.remove()
    vi.unstubAllGlobals()
  }
}

test('T-I-21a.3.04 shows action groups, account, workspace count and connection details', async () => {
  await withDetail(sample, node => {
    for (const label of ['Connected as fixture@example.invalid · 1 action', 'Reads', 'Read the sample', 'Good to know', 'Connection',
      'Runs', 'Added by', 'Sign-in', 'Workspaces', 'All (off in 2)', 'Sign out', 'Remove Sample']) {
      expect(node.textContent).toContain(label)
    }
  })
})

test('T-I-21a.3.06 asks for confirmation before removing a tool and Cancel preserves it', async () => {
  await withDetail(sample, node => {
    const remove = [...node.querySelectorAll('button')].find(button => button.textContent === 'Remove Sample')!
    act(() => remove.click())
    const dialog = document.querySelector('[data-confirm-dialog]')!
    expect(dialog.textContent).toContain('Remove Sample?')
    expect(dialog.textContent).toContain("The agent can't use it anywhere, and its keys and sign-in are deleted.")
    const cancel = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!
    act(() => cancel.click())
    expect(window.electronAPI.externalTools.remove).not.toHaveBeenCalled()
  })
})

test('T-I-21a.3.07 explains that actions are unknown until connection or Test', async () => {
  await withDetail({ ...sample, knownActions: undefined }, node => {
    expect(node.textContent).toContain('Actions are known after Sample connects once or is tested.')
    expect([...node.querySelectorAll('button')].filter(button => button.textContent === 'Test')).toHaveLength(2)
  })
})

test('T-I-21a.3.08 moved actions keep a selection or take the new group default', async () => {
  const moved: ToolRecord = {
    ...sample,
    knownActions: [
      { name: 'get_one', inputSchema: { type: 'object' } },
      { name: 'get_two', inputSchema: { type: 'object' } },
    ],
    actions: {
      get_one: { group: 'sends', movedByUser: true },
      get_two: { group: 'sends', movedByUser: true, setting: 'on' },
    },
  }
  await withDetail(moved, node => {
    const implicit = node.querySelector('[aria-label="get_one"]')!
    const explicit = node.querySelector('[aria-label="get_two"]')!
    expect(implicit.textContent).toContain('Moved by you')
    expect(explicit.textContent).toContain('Moved by you')
    expect(implicit.querySelector('[aria-pressed="true"]')?.textContent).toBe('Ask first')
    expect(explicit.querySelector('[aria-pressed="true"]')?.textContent).toBe('On')
  })
})
