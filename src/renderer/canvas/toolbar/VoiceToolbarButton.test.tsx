// Toolbar and Sidebar REQ-001 (AC2, 3), REQ-002, REQ-003 — Test Plan §4.1.1–§4.1.3.
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../voice/tones', () => ({ playTone: vi.fn(), observeVoiceSounds: vi.fn() }))
vi.mock('../../stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { useUIStore } from '../../stores/uiStore'
import { voiceController } from '../../voice/voiceRuntime'
import { useVoiceModeStore, type VoiceTurn } from '../../../agent/renderer/voice/voiceStore'
import { render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Rendered } from '../../../agent/renderer/voice/test-support/voiceFixtures'
import { VoiceToolbarButton } from './VoiceToolbarButton'

let views: Rendered[] = []
let state: Record<string, unknown>
beforeEach(() => {
  vi.useRealTimers()
  stubVoiceElectron()
  seedVoice([voiceChat('c1')], { watched: 'c1' })
  state = { kind: 'idle' }
  vi.spyOn(voiceController, 'getSnapshot').mockImplementation(() => state as never)
  useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: null })
})
afterEach(() => { views.forEach(view => view.unmount()); views = []; vi.restoreAllMocks(); useVoiceModeStore.setState({ recording: null }) })

const show = (element: React.ReactElement = <VoiceToolbarButton />) => { const view = render(element); views.push(view); return view.host }
const button = (host: Element) => host.querySelector<HTMLButtonElement>('[data-toolbar-voice]')!
const classes = (host: Element) => button(host).className.split(/\s+/)
const turn = (acts: 'new' | 'continue'): VoiceTurn => ({ id: 't', sessionId: 's', wsId: WS, rootPath: ROOT, mode: acts, acts, chatId: acts === 'continue' ? 'c1' : null, capture: null, include: acts === 'new', startedAt: 1 })
async function record(next: Record<string, unknown>, recording: VoiceTurn | null) {
  state = next
  act(() => { useVoiceModeStore.setState({ recording }) })
  act(() => { for (const listener of (voiceController as unknown as { listeners: Set<() => void> }).listeners) listener() })
  await settle()
}
async function hoverTooltip(host: Element): Promise<string | null> {
  act(() => { button(host).dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await settle(300)
  const text = document.querySelector('[data-tooltip]')?.textContent ?? null
  act(() => { button(host).dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
  return text
}
const recording = (mode: 'new' | 'continue') => ({ kind: 'recording', mode, sessionId: 's', startedAt: 1, level: 0, seconds: 0 })

describe('VoiceToolbarButton', () => {
  it('T-U-003 the tooltip reads "Voice" when closed and "Voice. Click to collapse." when open; it is a focusable button', async () => {
    const host = show()
    const el = button(host)
    expect(el.tagName).toBe('BUTTON')
    expect(el.type).toBe('button')
    expect(el.disabled).toBe(false)
    expect(el.tabIndex).toBe(0)
    expect(el.getAttribute('aria-label')).toBe('Voice')
    expect(await hoverTooltip(host)).toBe('Voice')
    act(() => { useUIStore.setState({ activeRightSidebarView: 'cateAgent' }) })
    expect(await hoverTooltip(host)).toBe('Voice. Click to collapse.')
    // The accessible name stays "Voice"; the pressed state says it is open.
    expect(el.getAttribute('aria-label')).toBe('Voice')
    expect(el.getAttribute('aria-pressed')).toBe('true')
  })

  it('T-U-004 closed with the sidebar hidden: a click un-hides it and opens Voice; focus stays on the button', () => {
    useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: null })
    const host = show()
    button(host).focus()
    act(() => { button(host).click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    expect(document.activeElement).toBe(button(host))
  })

  it('T-U-004 hidden with Voice still the active view counts as closed: a click shows it', () => {
    useUIStore.setState({ rightSidebarHidden: true, activeRightSidebarView: 'cateAgent' })
    const host = show()
    expect(button(host).getAttribute('aria-pressed')).toBe('false')
    act(() => { button(host).click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
  })

  it('T-U-005 open: a click closes Voice, leaves the hidden flag alone, and neither starts nor stops a recording', () => {
    useUIStore.setState({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    const press = vi.spyOn(voiceController, 'press')
    const stop = vi.spyOn(voiceController, 'stop')
    const cancel = vi.spyOn(voiceController, 'cancel')
    const host = show()
    act(() => { button(host).click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: null })
    act(() => { button(host).click() })
    expect(useUIStore.getState()).toMatchObject({ rightSidebarHidden: false, activeRightSidebarView: 'cateAgent' })
    expect(press).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('T-U-006 idle, open, recording new and recording continue each show their colours', async () => {
    const host = show()
    // Idle: like its neighbours.
    expect(classes(host)).toStrictEqual(expect.arrayContaining(['bg-transparent', 'text-secondary']))
    expect(button(host).hasAttribute('data-voice-mode')).toBe(false)
    // Open: the active background and primary text, like the selected tool.
    act(() => { useUIStore.setState({ activeRightSidebarView: 'cateAgent' }) })
    expect(classes(host)).toStrictEqual(expect.arrayContaining(['bg-hover-strong', 'text-primary']))
    // Recording new while open: the recording colour wins, the background stays.
    await record(recording('new'), turn('new'))
    expect(classes(host)).toStrictEqual(expect.arrayContaining(['bg-hover-strong', 'text-voice-new']))
    expect(classes(host)).not.toContain('text-primary')
    expect(classes(host).some(name => name === 'hover:text-primary')).toBe(false)
    expect(button(host).getAttribute('data-voice-mode')).toBe('new')
    // Recording continue while closed.
    act(() => { useUIStore.setState({ activeRightSidebarView: null }) })
    await record(recording('continue'), turn('continue'))
    expect(classes(host)).toStrictEqual(expect.arrayContaining(['bg-transparent', 'text-voice-continue']))
    expect(button(host).getAttribute('data-voice-mode')).toBe('continue')
  })

  it('T-U-007 when the recording ends the mode attribute and colour go; a dictation never sets them', async () => {
    const host = show()
    await record(recording('new'), turn('new'))
    expect(button(host).getAttribute('data-voice-mode')).toBe('new')
    await record({ kind: 'finalizing', mode: 'new', sessionId: 's' }, null)
    expect(button(host).hasAttribute('data-voice-mode')).toBe(false)
    expect(button(host).className).not.toMatch(/text-voice-/)
    await record({ kind: 'recording', mode: 'dictate', sessionId: 's', startedAt: 1, level: 0, seconds: 0 }, null)
    expect(button(host).hasAttribute('data-voice-mode')).toBe(false)
    await record({ kind: 'idle' }, null)
    expect(classes(host)).toContain('text-secondary')
  })

  it('T-U-013 the rail size is 32 px with a 16 px glyph; the bar size 36 px with 18', () => {
    const bar = show()
    expect(classes(bar)).toStrictEqual(expect.arrayContaining(['w-9', 'h-9']))
    expect(button(bar).querySelector('svg')!.getAttribute('width')).toBe('18')
    const rail = show(<VoiceToolbarButton size="rail" placement="left" />)
    expect(classes(rail)).toStrictEqual(expect.arrayContaining(['w-8', 'h-8']))
    expect(button(rail).querySelector('svg')!.getAttribute('width')).toBe('16')
  })
})
