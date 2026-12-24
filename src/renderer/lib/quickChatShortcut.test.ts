// Quick chat shortcut — which window the key opens a quick chat on, and the request it leaves for that window's title bar
// Test Plan: agent-ui-redesign §4.7.5
import { afterEach, describe, expect, it } from 'vitest'
import type { PanelType } from '../../shared/types'
import { quickChatTarget, requestQuickChat, useQuickChatRequest, type QuickChatTargetReads } from './quickChatShortcut'

const panels: Record<string, PanelType> = { doc: 'editor', board: 'kanban', canvas: 'canvas' }
function reads(active: string | null, focusedLeaf: string | null = null): QuickChatTargetReads {
  return { activePanelId: () => active, panelType: id => panels[id], focusedLeaf: () => focusedLeaf }
}

afterEach(() => { useQuickChatRequest.setState({ seq: 0, panelId: null }) })

describe(quickChatTarget, () => {
  // Requirement: REQ-037: The quick chat shortcut shall act on the window the user is clicked into: a docked window, or on the canvas the focused window; with no window focused it shall do nothing.
  it.each([
    ['a docked window is the target', reads('doc'), 'doc'],
    ['on the canvas, the focused node\'s active window is the target', reads('canvas', 'board'), 'board'],
    ['a canvas with no focused window has no target', reads('canvas'), null],
    ['no active window has no target', reads(null), null],
    ['an active window that no longer exists has no target', reads('gone'), null],
  ])('T-U-26.2.26 %s', (_, from, expected) => {
    expect(quickChatTarget(from)).toBe(expected)
  })
})

describe(requestQuickChat, () => {
  // Requirement: REQ-037: Each press of the quick chat shortcut shall ask the target window for a new quick chat, and a press with no target shall ask nothing.
  it('T-U-26.2.29 each press with a target leaves a new request for that window; a press with none leaves none', () => {
    expect(requestQuickChat(reads('doc'))).toBe(true)
    expect(useQuickChatRequest.getState()).toStrictEqual(expect.objectContaining({ seq: 1, panelId: 'doc' }))
    expect(requestQuickChat(reads('doc'))).toBe(true)
    expect(useQuickChatRequest.getState()).toStrictEqual(expect.objectContaining({ seq: 2, panelId: 'doc' }))
    expect(requestQuickChat(reads('canvas'))).toBe(false)
    expect(useQuickChatRequest.getState()).toStrictEqual(expect.objectContaining({ seq: 2, panelId: 'doc' }))
  })
})
