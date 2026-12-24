// The server app's own window under control (Always-On Server Phase B, REQ-020
// AC2, AC4; Spec §7.4). Test Plan §4.5.2:
// always-on-server
//
// T-U-23.2.19 (main enforces control for the server window): a change the window
// sends as the agent's goes whoever is in control, but only from a window main
// forwarded an agent command to a moment ago; a person's change from the window
// goes only while the server's windows are in control.

import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_DRAWING_MS, agentCommandForwarded, drawingAgentWork, resetAgentDrawingForTests, windowChangeOrigin } from './agentDrawing'

afterEach(() => resetAgentDrawingForTests())

describe('T-U-23.2.19 the server window\'s changes under control', () => {
  it('a person\'s change from the server window goes only while it is in control', () => {
    expect(windowChangeOrigin('view-1', 'person', 7, true)).toBe('window:view-1')
    expect(windowChangeOrigin('view-1', 'person', 7, false)).toBeNull()
    expect(windowChangeOrigin('view-1', undefined, 7, false)).toBeNull()
  })

  it('the agent\'s work the window drew goes while a laptop is in control (AC4)', () => {
    const done = agentCommandForwarded(7, 1_000)
    expect(windowChangeOrigin('view-1', 'agent', 7, false, 1_500)).toBe('agent:window:view-1')
    done()
    // Still the agent's for a few seconds after the command was answered (the window sends within 800 ms).
    expect(drawingAgentWork(7, Date.now() + AGENT_DRAWING_MS - 100)).toBe(true)
    expect(drawingAgentWork(7, Date.now() + AGENT_DRAWING_MS + 100)).toBe(false)
  })

  it('a change claimed as the agent\'s from a window main forwarded nothing to is a person\'s', () => {
    agentCommandForwarded(7, 1_000)()
    expect(windowChangeOrigin('view-2', 'agent', 8, false)).toBeNull()
    expect(windowChangeOrigin('view-2', 'agent', 8, true)).toBe('window:view-2')
  })

  it('a command still being drawn counts however long it takes', () => {
    agentCommandForwarded(7, 0)
    expect(drawingAgentWork(7, 60_000)).toBe(true)
  })

  it('the window\'s own layout when it became a view goes once, whoever is in control; later changes are a person\'s', () => {
    expect(windowChangeOrigin('view-3', 'first', 7, false, Date.now(), '/a')).toBe('window:view-3')
    expect(windowChangeOrigin('view-3', 'first', 7, false, Date.now(), '/a')).toBeNull()
    // The same window's first layout of another folder still goes.
    expect(windowChangeOrigin('view-3', 'first', 7, false, Date.now(), '/b')).toBe('window:view-3')
  })
})
