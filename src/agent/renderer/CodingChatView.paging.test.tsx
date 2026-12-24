import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { CodingChatView } from './CodingChatView'
import { useCodingStore } from './codingStore'
import { useActivePanelStore } from '../../renderer/lib/activePanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
vi.mock('../../renderer/lib/perf/perfClient', async importOriginal => ({ ...await importOriginal<typeof import('../../renderer/lib/perf/perfClient')>(), useRenderCount: () => {} }))
// jsdom has no layout; message rendering is covered separately.
vi.mock('./ChatMessageRow', async () => ({ MessageRow: () => <div>Message</div>, ThreadPanelContext: (await import('react')).createContext(undefined) }))

let host: HTMLDivElement
let root: Root
let serial = 0
let agentKey: string
const panelId = 'paging-panel'
const noop = () => {}

function render() {
  act(() => root.render(<CodingChatView
    agentKey={agentKey} workspaceId="ws" rootPath="/repo" hostPanelId={panelId}
    sessionReady={false} readyTick={0} onSessionFile={noop} commands={[]} onSlashOpen={noop}
    modelPickerOpen={false} onModelPickerOpenChange={noop}
    composerExtras={{ availableModels: [], refreshModels: noop, openProviderSettings: noop,
      worktrees: [], selectedWorktreeId: null, onPickWorktree: noop,
      onCreateWorktree: async () => null, onCheckoutPr: async () => null }}
  />))
}
function transcript() { return host.querySelector<HTMLDivElement>('[data-pi-transcript]')! }
function press(target: HTMLElement, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
  act(() => target.dispatchEvent(event))
  return event
}

beforeEach(() => {
  agentKey = `paging-chat-${++serial}`
  useActivePanelStore.setState({ activePanelId: panelId })
  useCodingStore.setState({ panels: {} })
  useCodingStore.getState().init(agentKey)
  useCodingStore.getState().loadMessages(agentKey, [{ type: 'user', id: 'one', text: 'Conversation' }])
  useCodingStore.getState().setDraft(agentKey, 'A draft to keep')
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-pi-transcript]') ? 1800 : 20
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

test('pages once from the composer and transcript while preserving the draft, caret and focus', () => {
  render()
  const composer = host.querySelector('textarea')!
  composer.focus()
  composer.setSelectionRange(3, 3)
  expect(press(composer, 'PageUp').defaultPrevented).toBe(true)
  expect(transcript().scrollTop).toBe(660)
  expect(document.activeElement).toBe(composer)
  expect(composer.value).toBe('A draft to keep')
  expect(composer.selectionStart).toBe(3)
  expect(composer.selectionEnd).toBe(3)
  expect(press(transcript(), 'PageUp').defaultPrevented).toBe(true)
  expect(transcript().scrollTop).toBe(120)
  press(composer, 'PageDown')
  expect(transcript().scrollTop).toBe(660)
  act(() => useActivePanelStore.setState({ activePanelId: 'other' }))
  act(() => useActivePanelStore.setState({ activePanelId: panelId }))
  expect(transcript().scrollTop).toBe(660)
})

test('leaves modified keys, inactive panels and empty conversations alone', () => {
  render()
  const composer = host.querySelector('textarea')!
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    expect(press(composer, 'PageUp', { [modifier]: true }).defaultPrevented).toBe(false)
  }
  expect(transcript().scrollTop).toBe(1200)
  act(() => useActivePanelStore.setState({ activePanelId: 'other' }))
  expect(press(composer, 'PageUp').defaultPrevented).toBe(false)
  expect(transcript().scrollTop).toBe(1200)
  act(() => useCodingStore.getState().loadMessages(agentKey, []))
  expect(host.querySelector('[data-pi-transcript]')).toBeNull()
  expect(press(host.querySelector('textarea')!, 'PageDown').defaultPrevented).toBe(false)
})

test('keeps the focused composer and caret when the first message appears', () => {
  useCodingStore.getState().loadMessages(agentKey, [])
  render()
  const composer = host.querySelector('textarea')!
  composer.focus()
  composer.setSelectionRange(3, 7)

  act(() => useCodingStore.getState().loadMessages(agentKey, [{ type: 'user', id: 'one', text: 'First message' }]))

  expect(transcript()).toBeTruthy()
  expect(host.querySelector('textarea')).toBe(composer)
  expect(document.activeElement).toBe(composer)
  expect(composer.value).toBe('A draft to keep')
  expect([composer.selectionStart, composer.selectionEnd]).toStrictEqual([3, 7])
})
