// Test Plan: phase-3-attribution §4.2, phase-3-attribution §4.3, phase-3-attribution §4.5
import { readFileSync } from 'node:fs'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { NEUTRAL_ACTOR_COLOR } from '../../../shared/colors'
import {
  cursorActorColor,
  cursorLabelText,
  emitAgentCursor,
  releaseAgentCursor,
  subscribeAgentCursor,
  type AgentCursorEvent,
  type AgentCursorKind,
} from './agentCursor'

describe('Phase 3.2 actor identity cursor contract', () => {
  it('T-U-3.2.01 declares an optional redacted actor triple', () => {
    expectTypeOf<AgentCursorEvent['actor']>().toEqualTypeOf<{
      id: string
      displayName: string
      kind: 'agent' | 'human'
      color: string
    } | undefined>()
  })

  it('T-U-3.2.02 keeps label required and string-valued', () => {
    expectTypeOf<AgentCursorEvent>().toMatchTypeOf<{ label: string }>()
    expectTypeOf<Pick<AgentCursorEvent, 'label'>>().toEqualTypeOf<{ label: string }>()
    const source = readFileSync(new URL('./agentCursor.ts', import.meta.url), 'utf8')
    expect(source.indexOf('label: string')).toBeGreaterThan(source.indexOf('toY?: number'))
    expect(source.indexOf('actor?: ActorAttribution')).toBeGreaterThan(source.indexOf('label: string'))
  })

  it('T-U-3.2.03 keeps exactly the nine Phase 1 cursor kinds', () => {
    expectTypeOf<AgentCursorKind>().toEqualTypeOf<
      | 'move' | 'click' | 'dblclick' | 'hover' | 'drag'
      | 'scroll' | 'type' | 'press' | 'done'
    >()
  })

  it('T-U-3.2.04 preserves Phase 1 cursor label normalization and truncation', () => {
    expect(cursorLabelText('  click\n\tprivate   target  ')).toBe('click private target')
    expect(cursorLabelText('abcdefghijklmnopqrstuvwxyz', 10)).toBe('abcdefghi…')
  })

  it('T-U-3.2.10 release emits an actor-less done event exactly', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeAgentCursor('browser-release', listener)
    releaseAgentCursor('browser-release')
    expect(listener).toHaveBeenCalledWith({ kind: 'done', label: '' })
    expect(listener.mock.calls[0][0]).not.toHaveProperty('actor')
    unsubscribe()
  })

  it('AUX-3.2.02 delivers an actor-less event unchanged to subscribers', () => {
    const listener = vi.fn()
    const event: AgentCursorEvent = { kind: 'click', x: 5, y: 7, label: 'click @s1e1' }
    const unsubscribe = subscribeAgentCursor('browser-legacy', listener)
    emitAgentCursor('browser-legacy', event)
    expect(listener).toHaveBeenCalledWith(event)
    expect(listener.mock.calls[0][0]).not.toHaveProperty('actor')
    unsubscribe()
  })

  it('AUX-3.2.03 resolves an actor-less event to the shared neutral colour', () => {
    expect(cursorActorColor({ kind: 'move', label: '' })).toBe(NEUTRAL_ACTOR_COLOR)
  })
})

describe('Phase 3.3 cursor subscriber isolation', () => {
  it('T-U-3.3.22 lets a healthy subscriber receive an event after a sibling throws', () => {
    const received: AgentCursorEvent[] = []
    const unsubscribeBroken = subscribeAgentCursor('browser-isolation', () => { throw new Error('broken overlay') })
    const unsubscribeHealthy = subscribeAgentCursor('browser-isolation', (event) => received.push(event))
    const event: AgentCursorEvent = { kind: 'move', x: 12, y: 18, label: '' }
    expect(() => emitAgentCursor('browser-isolation', event)).not.toThrow()
    expect(received).toStrictEqual([event])
    unsubscribeBroken()
    unsubscribeHealthy()
  })
})

describe('Phase 3.5 detached-window cursor contract', () => {
  it('T-U-3.5.02 keeps the cursor channel process-local with no IPC surface', () => {
    const source = readFileSync(new URL('./agentCursor.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from\s+['"][^'"]*(?:electron|ipc)[^'"]*['"]|\bipcRenderer\b|\belectronAPI\b/)
    expect(source).not.toMatch(/\b(?:send|receive|invoke)AgentCursor\b/)
  })
})
