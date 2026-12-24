// T-U-23.3.41: a joined chat's header follows the chat's own turn (GAP-054).
// On a joined screen the turn runs on the server, so this computer's agent
// overviews don't list the chat; the header must not then read "Idle" mid-turn.
import React from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { AgentHeader } from './AgentHeader'
import { WS, overview, render, seed, stubElectron, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => { stubElectron(); useInterruptStore.setState({ pending: [], resolvedIds: [] }) })
afterEach(() => { view?.unmount(); view = undefined })

const chipWord = (props: Partial<React.ComponentProps<typeof AgentHeader>>) => {
  view = render(<div data-cate-agent-host="panel"><AgentHeader workspaceId={WS} actorId="cate-agent:joined:cate-direct:chat-1" {...props} /></div>)
  const word = view.host.querySelector<HTMLElement>('[data-status-chip] > span')?.textContent
  view.unmount(); view = undefined
  return word
}

describe('AgentHeader for a chat with no overview (GAP-054)', () => {
  it('shows Working while the chat runs a turn, Idle once it ends', () => {
    expect(chipWord({ chatRunning: true })).toBe('Working')
    expect(chipWord({ chatRunning: false })).toBe('Idle')
    expect(chipWord({})).toBe('Idle')
  })

  it('keeps the overview as the source when there is one', () => {
    const data = overview({ status: 'waiting-on-sub-agents' })
    seed(data)
    expect(chipWord({ actorId: data.actor.id, overview: data, chatRunning: true })).toBe('Waiting on sub-agents')
    const idle = overview({ status: 'idle' })
    seed(idle)
    expect(chipWord({ actorId: idle.actor.id, overview: idle, chatRunning: true })).toBe('Idle')
  })
})
