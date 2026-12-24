// Test Plan: voice-interface §4.3.6
import { act } from 'react'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useCateAgentReady: () => 'ok' }))
import { useCodingStore } from '../codingStore'
import { IncludeChip } from './IncludeChip'
import { draftInComposer, installVoiceConversations } from './voiceConversations'
import { useVoiceModeStore, type VoiceTurn } from './voiceStore'
import { VoiceView } from './VoiceView'
import { captureRecord, click, envelope, panelOf, render, ROOT, seedVoice, settle, stubVoiceElectron, voiceChat, WS, type Rendered } from './test-support/voiceFixtures'

let views: Rendered[] = []
let uninstall: () => void
beforeEach(() => { stubVoiceElectron(); seedVoice([voiceChat('c1')], { watched: 'c1' }); uninstall = installVoiceConversations() })
afterEach(() => { uninstall(); views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }
const turn = (patch: Partial<VoiceTurn> = {}): VoiceTurn => ({ id: 't1', sessionId: 's1', wsId: WS, rootPath: ROOT, mode: 'continue', acts: 'continue', chatId: 'c1',
  capture: captureRecord(envelope('card', 'Draft release notes')), include: false, startedAt: 1, ...patch })

test('T-U-081 the chip toggles included and not included', () => {
  const onToggle = vi.fn()
  const host = show(<IncludeChip capture={envelope('card', 'Draft release notes')} included={false} onToggle={onToggle} />)
  const chip = host.querySelector<HTMLElement>('[data-voice-include]')!
  expect(chip.getAttribute('data-included')).toBe('false')
  expect(chip.getAttribute('aria-checked')).toBe('false')
  expect(chip.querySelector('.voice-include-box')!.textContent).toBe('+')
  expect(chip.querySelector('.voice-include-kind')!.textContent).toBe('card')
  expect(chip.querySelector('.voice-include-label')!.textContent).toBe('Draft release notes')
  click(chip)
  expect(onToggle).toHaveBeenLastCalledWith(true)
  const on = show(<IncludeChip capture={envelope('card', 'Draft release notes')} included onToggle={onToggle} />).querySelector<HTMLElement>('[data-voice-include]')!
  expect(on.getAttribute('data-included')).toBe('true')
  expect(on.querySelector('.voice-include-box')!.textContent).toBe('✓')
  click(on)
  expect(onToggle).toHaveBeenLastCalledWith(false)
})

test('T-U-081 clicking calls preventDefault on mousedown and never focuses', () => {
  const input = document.createElement('textarea'); document.body.append(input); input.focus(); input.value = 'selected text'; input.setSelectionRange(0, 8)
  const host = show(<IncludeChip capture={envelope('card')} included={false} onToggle={() => {}} />)
  const chip = host.querySelector<HTMLElement>('[data-voice-include]')!
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  act(() => { chip.dispatchEvent(down) })
  expect(down.defaultPrevented).toBe(true)
  click(chip)
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 8])
  // It is not a focus stop either.
  expect(chip.hasAttribute('tabindex')).toBe(false)
  expect(chip.tagName).toBe('SPAN')
  input.remove()
})

test('T-U-081 nothing selected → no chip and no pill', () => {
  for (const capture of [null, undefined, envelope('workspace')]) {
    const host = show(<IncludeChip capture={capture} included={false} onToggle={() => {}} />)
    expect(host.innerHTML).toBe('')
  }
})

test('T-U-081 send immediately off → the chip waits in the composer, still clickable, until sent', async () => {
  draftInComposer(voiceChat('c1'), 'Also add a features child.', turn())
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(10)
  const composer = host.querySelector('[data-voice-composer]')!
  expect(composer.querySelector('textarea')!.value).toBe('Also add a features child.')
  const chip = composer.querySelector<HTMLElement>('[data-voice-composer-offer] [data-voice-include]')!
  expect(chip.getAttribute('data-included')).toBe('false')
  click(chip)
  expect(useVoiceModeStore.getState().offers.c1.include).toBe(true)
  expect(composer.querySelector('[data-voice-include]')!.getAttribute('data-included')).toBe('true')
  // The words are not in the thread and nothing was prompted.
  expect(useCodingStore.getState().panels[panelOf('c1')]?.messages ?? []).toEqual([])
  expect(window.electronAPI.agentPrompt).not.toHaveBeenCalled()
})

test('T-U-081 send immediately off with ⌘⌃S → the pill waits in the composer as an attached capture', async () => {
  draftInComposer(voiceChat('c1'), 'Add a bugs child under this node.', turn({ mode: 'new', acts: 'new', include: true, capture: captureRecord(envelope('node')) }))
  const host = show(<VoiceView wsId={WS} rootPath={ROOT} />)
  await settle(10)
  const composer = host.querySelector('[data-voice-composer]')!
  expect(composer.querySelector('textarea')!.value).toBe('@context[node:n1 "Beta feedback triage"] Add a bugs child under this node.')
  const chip = composer.querySelector('[data-testid="context-chip"]')!
  expect(chip.getAttribute('data-attached')).toBe('true')
  expect(chip.textContent).toContain('Beta feedback triage')
  expect(composer.querySelector('[data-voice-include]')).toBeNull()
})
