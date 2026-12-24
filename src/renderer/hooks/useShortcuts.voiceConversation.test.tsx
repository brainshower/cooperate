// Voice conversations — keyboard dispatch through the voice bridge (REQ-001)
// Test Plan: hotkey-review §4.1.1
import { expect, test, vi } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { setVoiceModeBridge } from '../voice/voiceRuntime'
import { useShortcuts } from './useShortcuts'

// Requirement: REQ-001 AC1. Only Control Command V and its shifted variant shall begin new and continued conversations.
test('T-I-27A.1.03 voice conversation keys replace Control Command S and X', () => {
  const initial = location.href
  history.replaceState(null, '', '?platform=darwin')
  vi.stubGlobal('electronAPI', {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
  })
  const modes: string[] = []
  setVoiceModeBridge({
    async begin(mode) { modes.push(mode); return null },
    async completed() {}, async failed() {}, async cancelled() {},
  })
  try {
    renderHook(() => useShortcuts())
    const press = (key: string, shiftKey = false) => fireEvent.keyDown(document.body, { key, ctrlKey: true, metaKey: true, shiftKey })
    press('s')
    press('x')
    expect(modes).toStrictEqual([])
    press('v')
    press('V', true)
    expect(modes).toStrictEqual(['new', 'continue'])
  } finally {
    setVoiceModeBridge(null)
    history.replaceState(null, '', initial)
    vi.unstubAllGlobals()
  }
})
