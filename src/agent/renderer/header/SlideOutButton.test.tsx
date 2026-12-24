// In this chat button — attention indicator and agent-window toolbar
// Test Plan: agent-ui-redesign §4.4.1
import { render, screen, within } from '@testing-library/react'
import { beforeEach, expect, test } from 'vitest'
import { CateAgentPanelChrome } from '../AgentPanelChrome'
import { WS, overview, stubElectron, subAgent } from '../test-support/overviewFixtures'
import { SlideOutButton } from './SlideOutButton'

beforeEach(() => { stubElectron() })

// Requirement: REQ-015: When no sub-agent needs input or has failed with its window open, the agent-window toolbar shall show no dot.
test('T-U-26.1.109 keeps the toolbar clear for ordinary sub-agents', () => {
  render(<SlideOutButton open={false} onToggle={() => {}} badgeMode="attention" subAgents={[
    subAgent({ id: 'active', status: 'working' }),
    subAgent({ id: 'finished', status: 'closed', outcome: 'done' }),
    subAgent({ id: 'failed', status: 'failed', windowOpen: false }),
  ]} />)

  const button = screen.getByRole('button', { name: 'In this chat' })
  expect(button).toHaveTextContent(/^$/)
  expect(within(button).queryByTestId('slideout-badge')).not.toBeInTheDocument()
  expect(button).not.toHaveAccessibleDescription()
})

// Requirement: REQ-015: When a sub-agent fails with its window open and no sub-agent needs input, the toolbar shall show an unnumbered red dot and describe the failure.
test('T-U-26.1.110 shows an unnumbered red dot for a failure with an open window', () => {
  render(<SlideOutButton open={false} onToggle={() => {}} badgeMode="attention" subAgents={[
    subAgent({ id: 'failed', status: 'failed', windowOpen: true }),
  ]} />)

  const button = screen.getByRole('button', { name: 'In this chat' })
  const dot = within(button).getByTestId('slideout-badge')
  expect(dot).toHaveStyle({ background: 'var(--status-failed)' })
  expect(dot).toBeEmptyDOMElement()
  expect(button).toHaveAccessibleDescription('A sub-agent failed')
})

// Requirement: REQ-015: While a sub-agent needs input, the toolbar shall show and describe the unnumbered orange dot, clearing it once neither alert condition applies.
test('T-U-26.1.111 prioritizes the orange dot and clears it when attention is no longer needed', () => {
  const failed = subAgent({ id: 'failed', status: 'failed', windowOpen: true })
  const needsInput = subAgent({ id: 'question', status: 'needs-input' })
  const toggle = () => {}
  const { rerender } = render(<SlideOutButton open={false} onToggle={toggle} badgeMode="attention" subAgents={[failed, needsInput]} />)
  const button = screen.getByRole('button', { name: 'In this chat' })
  const dot = within(button).getByTestId('slideout-badge')
  expect(dot).toHaveStyle({ background: 'var(--status-needs-input)' })
  expect(dot).toBeEmptyDOMElement()
  expect(button).toHaveAccessibleDescription('A sub-agent needs your input')

  rerender(<SlideOutButton open={false} onToggle={toggle} badgeMode="attention" subAgents={[
    { ...failed, windowOpen: false },
    { ...needsInput, status: 'working' },
  ]} />)
  expect(within(button).queryByTestId('slideout-badge')).not.toBeInTheDocument()
  expect(button).not.toHaveAccessibleDescription()
})

// Requirement: REQ-015: The agent-window toolbar shall mark sub-agents that need input with an unnumbered orange dot.
test('T-I-26.1.30 uses the attention-only indicator in the agent-window toolbar', () => {
  const worker = subAgent({ id: 'worker', status: 'working' })
  const data = overview({ subAgents: [worker] })
  const { rerender } = render(<CateAgentPanelChrome workspaceId={WS} overview={data} />)
  const button = screen.getByRole('button', { name: 'In this chat' })
  expect(button).toHaveTextContent(/^$/)
  expect(within(button).queryByTestId('slideout-badge')).not.toBeInTheDocument()

  rerender(<CateAgentPanelChrome workspaceId={WS} overview={{ ...data, subAgents: [{ ...worker, status: 'needs-input' }] }} />)
  const dot = within(button).getByTestId('slideout-badge')
  expect(dot).toHaveAttribute('data-slideout-badge', 'needs-input')
  expect(dot).toBeEmptyDOMElement()
})
