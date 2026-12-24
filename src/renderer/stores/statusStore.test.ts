// Test Plan: pi-agent-panel §4.1.25
import { beforeEach, expect, test } from 'vitest'
import { useStatusStore } from './statusStore'

beforeEach(() => useStatusStore.setState({ workspaces: {} }))

test('T-U-058 aggregates needs-input above failure, waiting and working and has no old statusColor', () => {
  const store = useStatusStore.getState()
  for (const [state, expected] of [['running', 'Running'], ['waitingOnSubAgents', 'Waiting on sub-agents'], ['failed', 'Failed'], ['waitingForInput', 'Needs Input']] as const) {
    store.setAgentState('phase9', state, state, 'Agent')
    expect(useStatusStore.getState().statusText('phase9')).toBe(expected)
  }
  expect(useStatusStore.getState()).not.toHaveProperty('statusColor')
})

test('T-U-058 keeps the highest priority when it is inserted first and lower states follow', () => {
  const store = useStatusStore.getState()
  for (const state of ['waitingForInput', 'failed', 'waitingOnSubAgents', 'running'] as const) {
    store.setAgentState('phase9', state, state, 'Agent')
    expect(useStatusStore.getState().statusText('phase9')).toBe('Needs Input')
  }
  store.setAgentState('phase9', 'waitingForInput', 'notRunning', 'Agent')
  expect(useStatusStore.getState().statusText('phase9')).toBe('Failed')
})
