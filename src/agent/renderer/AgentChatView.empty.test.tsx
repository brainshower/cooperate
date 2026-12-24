import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { useProviderReadinessStore } from '../../renderer/stores/providerReadinessStore'
import { useUIStore } from '../../renderer/stores/uiStore'
import { CateAgentChatView } from './AgentChatView'

vi.mock(import('./AgentComposer'), () => ({ CateAgentComposer: () => <div>Composer</div> }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('phase17 T-I-104 offers Connections for a new chat with no AI provider', async () => {
  useProviderReadinessStore.setState({ loaded: true, statuses: [], ensureStarted: vi.fn() })
  const open = vi.spyOn(useUIStore.getState(), 'openSettings')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId={null} />))
    expect(host.textContent).toContain('Connect an AI model to start chatting.')
    const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Set up in Connections')!
    act(() => button.click())
    expect(open).toHaveBeenCalledWith({ screen: 'global', section: 'connections', anchor: 'ai-models' })
    act(() => useProviderReadinessStore.setState({ statuses: [{ id: 'anthropic', connected: true, method: 'oauth' }] }))
    expect(host.textContent).not.toContain('Connect an AI model to start chatting.')
  } finally { act(() => root.unmount()); open.mockRestore() }
})

test('shows Set up in Connections as the notice\'s only action, a primary small button', async () => {
  useProviderReadinessStore.setState({ loaded: true, statuses: [], ensureStarted: vi.fn() })
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<CateAgentChatView wsId="ws" rootPath="/repo" chatId={null} />))
    const notice = host.querySelector('[role="status"]')!
    const buttons = [...notice.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toStrictEqual(['Set up in Connections'])
    const classes = buttons[0].className.split(/\s+/)
    // Primary fill and the small size (28px tall, 10px side padding, 12.5px text).
    for (const name of ['bg-primary-fill', 'text-inverse', '!h-7', '!px-2.5', '!text-[12.5px]']) {
      expect(classes).toContain(name)
    }
    expect(classes).not.toContain('underline')
    expect(classes).not.toContain('text-accent')
  } finally { act(() => root.unmount()) }
})
