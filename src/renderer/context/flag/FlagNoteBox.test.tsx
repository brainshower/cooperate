// Test Plan: optimization-capture §4.5
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { ContextEnvelope } from '../../../shared/contextCapture'
import { TransientNoticeHost } from '../../ui/TransientNotice'
import { showTransientNotice, useTransientNoticeStore } from '../../ui/transientNoticeStore'
import { FlagNoteBoxHost } from './FlagNoteBox'
import { flagBoxOwnsEscape, useFlagStore } from './flagStore'
import { useSettingsStore } from '../../stores/settingsStore'

const fake = vi.hoisted(() => ({
  save: vi.fn(),
  unavailable: vi.fn(),
  microphone: vi.fn(),
  voice: { kind: 'idle' },
}))
vi.mock('../../stores/appStore', () => ({ useAppStore: (select: (state: unknown) => unknown) => select({ selectedWorkspaceId: 'fixture' }) }))
vi.mock('../../settings/SideMark', () => ({ useServedSettings: () => null }))
vi.mock('../../../agent/renderer/AgentPanelChrome', () => ({ COMPOSER_POPOVER_SURFACE: 'fixture-surface' }))
vi.mock('../../voice/voiceRuntime', () => ({
  runVoiceAction: vi.fn(),
  usePendingDictation: () => false,
  voiceController: { getSnapshot: () => fake.voice, subscribe: () => () => {} },
}))
vi.mock('./flagAction', () => ({ flagUnavailableNotice: fake.unavailable }))

const envelope: ContextEnvelope = {
  capturedAt: '2026-12-11T12:00:00.000Z',
  path: [
    { kind: 'workspace', id: 'fixture', label: 'Fixture workspace' },
    { kind: 'file', id: 'fixture.ts', label: 'fixture.ts' },
  ],
  rendering: { windowId: 1, panel: { type: 'editor', id: 'fixture-panel' }, location: null },
}

let host: HTMLDivElement
let originalFocus: HTMLButtonElement
let root: Root
const dialog = () => document.querySelector<HTMLDivElement>('[data-flag-note-box]')!
const field = () => dialog().querySelector<HTMLTextAreaElement>('textarea')!
const saveButton = () => [...dialog().querySelectorAll('button')].find(button => button.textContent === 'Save flag')!

async function open(server?: boolean) {
  await act(async () => {
    useFlagStore.setState({ draft: { envelope, focus: originalFocus, workspaceId: 'fixture', server } })
    root.render(<FlagNoteBoxHost />)
  })
}

function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  act(() => { field().dispatchEvent(event) })
  return event.defaultPrevented
}

function fill(text: string) {
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setValue.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  fake.save.mockReset().mockResolvedValue('written')
  fake.unavailable.mockReset()
  fake.microphone.mockReset().mockResolvedValue({ deepgram: 'missing', groq: 'missing' })
  fake.voice = { kind: 'idle' }
  Object.assign(window, { electronAPI: { captureFlag: fake.save, voiceKeyStatus: fake.microphone, voiceMicAccess: async () => 'granted' } })
  host = document.createElement('div')
  originalFocus = document.createElement('button')
  document.body.append(host, originalFocus)
  originalFocus.focus()
  root = createRoot(host)
  useFlagStore.setState({ draft: null, focusRequest: 0, server: null })
  useTransientNoticeStore.setState({ notice: null })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  originalFocus.remove()
})

test('T-I-24.1.18 shows the accessible dialog, shared crumbs and initial focus', async () => {
  await open()
  const title = document.getElementById(dialog().getAttribute('aria-labelledby')!)
  expect(title?.textContent).toBe('Flag this moment')
  expect(dialog().getAttribute('role')).toBe('dialog')
  expect(dialog().querySelector('.cx-crumb[data-focus] .cx-crumb-label')?.textContent).toBe('fixture.ts')
  expect(dialog().textContent).toBe('Flag this momentwsFixture workspacefilefixture.tsCancelSave flag')
  expect(dialog().querySelector('[data-composer-dictation]')).toBeNull()
  expect(document.activeElement).toBe(field())
  expect(field().getAttribute('aria-label')).toBe('What happened?')
  expect(field().placeholder).toMatch(/^What did you expect/)
  expect(saveButton().disabled).toBe(false)
  expect(press('Enter', true)).toBe(false)
  expect(fake.save).not.toHaveBeenCalled()
})

test('T-I-24.1.18 preserves a draft when clicking outside and Escape restores focus without sending it', async () => {
  await open()
  fill('Synthetic draft')
  act(() => originalFocus.click())
  expect(field().value).toBe('Synthetic draft')
  expect(press('Escape')).toBe(true)
  expect(useFlagStore.getState().draft).toBeNull()
  expect(document.activeElement).toBe(originalFocus)
  expect(fake.save).not.toHaveBeenCalled()
})

test('T-I-24.1.18 sends only one Save and restores focus after an empty note succeeds', async () => {
  const reply = Promise.withResolvers<'written'>()
  fake.save.mockReturnValue(reply.promise)
  await open()
  expect(press('Enter')).toBe(true)
  act(() => saveButton().click())
  expect(fake.save).toHaveBeenCalledExactlyOnceWith('', envelope, 'fixture')
  await act(async () => reply.resolve('written'))
  expect(document.querySelector('[data-flag-note-box]')).toBeNull()
  expect(document.activeElement).toBe(originalFocus)
  expect(useTransientNoticeStore.getState().notice).toMatchObject({ icon: 'check', state: 'success', text: 'Flag saved to the journal' })
})

test('T-I-24.1.27 and T-I-24.1.28 keep the note when a server folder pauses and route the notice to the server', async () => {
  fake.save.mockResolvedValue('unavailable')
  await open(true)
  fill('Synthetic joined note')
  await act(async () => saveButton().click())
  expect(fake.save).toHaveBeenCalledExactlyOnceWith('Synthetic joined note', envelope, 'fixture')
  expect(field().value).toBe('Synthetic joined note')
  expect(dialog().querySelector('[role=alert]')).toBeNull()
  expect(fake.unavailable).toHaveBeenCalledExactlyOnceWith(true)
})

test('T-I-24.1.18 leaves rejected saves in the dialog and clears the alert on a successful retry', async () => {
  fake.save.mockRejectedValueOnce(new Error('Synthetic disk failure'))
  await open()
  fill('Synthetic retry note')
  await act(async () => saveButton().click())
  expect(dialog().querySelector('[role=alert]')?.textContent).toBeTruthy()
  expect(field().value).toBe('Synthetic retry note')
  expect(useTransientNoticeStore.getState().notice).toBeNull()
  await act(async () => saveButton().click())
  expect(useFlagStore.getState().draft).toBeNull()
  expect(useTransientNoticeStore.getState().notice?.icon).toBe('check')
})

test('T-I-24.1.18 shows the failed line for a failed outcome and keeps the note, never the folder notice', async () => {
  fake.save.mockResolvedValue('failed')
  await open()
  fill('Synthetic failed note')
  await act(async () => saveButton().click())
  expect(dialog().querySelector('[role=alert]')?.textContent).toBe("Couldn't save the flag. Your note is still here.")
  expect(field().value).toBe('Synthetic failed note')
  expect(fake.unavailable).not.toHaveBeenCalled()
})

test('T-I-24.1.27 keeps focus in the note after an unavailable save', async () => {
  fake.save.mockResolvedValue('unavailable')
  await open()
  fill('Synthetic paused note')
  act(() => field().focus())
  await act(async () => saveButton().click())
  expect(fake.unavailable).toHaveBeenCalledOnce()
  expect(document.querySelector('[data-flag-note-box]')).not.toBeNull()
  expect(dialog().contains(document.activeElement)).toBe(true)
})

test('T-I-24.1.18 shows the microphone when voice is set up, and its controls run close, text box, microphone, Cancel, Save flag with no trap', async () => {
  useSettingsStore.setState({ voiceSpeechChain: [{ service: 'deepgram' }] })
  fake.microphone.mockResolvedValue({ deepgram: 'set', groq: 'missing' })
  await open()
  await act(async () => {})
  const mic = dialog().querySelector<HTMLButtonElement>('[data-composer-dictation]')
  expect(mic?.getAttribute('aria-label')).toBe('Dictate')
  const order = [...dialog().querySelectorAll<HTMLElement>('button, textarea')].filter(element => element.tabIndex >= 0)
  expect(order.map(element => element.getAttribute('aria-label') ?? element.textContent)).toStrictEqual(['Cancel', 'What happened?', 'Dictate', 'Cancel', 'Save flag'])
  expect(order[0]).toBe(dialog().querySelector('h3')!.parentElement!.querySelector('button'))
  // The box doesn't hold Tab: the browser moves focus on, and out after Save flag.
  for (const element of order) {
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => { element.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
  }
})

test('T-I-24.1.18 while recording, Escape and Enter belong to the dictation; while transcribing, Enter saves what the box holds', async () => {
  await open()
  fill('Synthetic dictated note')
  fake.voice = { kind: 'recording' }
  expect(press('Escape')).toBe(false)
  expect(press('Enter')).toBe(false)
  expect(document.querySelector('[data-flag-note-box]')).not.toBeNull()
  expect(field().value).toBe('Synthetic dictated note')
  expect(fake.save).not.toHaveBeenCalled()
  fake.voice = { kind: 'transcribing' }
  expect(press('Enter')).toBe(true)
  await act(async () => {})
  expect(fake.save).toHaveBeenCalledExactlyOnceWith('Synthetic dictated note', envelope, 'fixture')
})

test('T-I-24.1.18 an Escape the box handles is its own: the readout and Settings see it as the box\'s and stay open', async () => {
  await open()
  const seen: KeyboardEvent[] = []
  const listener = (event: KeyboardEvent) => { seen.push(event) }
  window.addEventListener('keydown', listener, true)
  try {
    expect(press('Escape')).toBe(true)
  } finally { window.removeEventListener('keydown', listener, true) }
  expect(seen).toHaveLength(1)
  // SettingsDialog and ContextReadoutHost skip an Escape for which this holds.
  expect(flagBoxOwnsEscape(seen[0].target)).toBe(true)
  expect(flagBoxOwnsEscape(document.body)).toBe(false)
})

describe('T-I-24.1.28 the notice layer over the flag note box', () => {
  const sheet = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  const zIndex = (element: Element) => Number(getComputedStyle(element).zIndex)
  /** Stands in for the browser's hit test, which jsdom lacks: of the fixed layers that cover the
   *  point, the one with the highest z-index gets it (the notice's link, inside its host). */
  function hitTest(layers: Element[]) {
    return () => {
      const top = [...layers].sort((a, b) => zIndex(b) - zIndex(a))[0]
      return top?.querySelector('.tn-link') ?? top
    }
  }
  let styles: HTMLStyleElement
  let notices: Root
  let noticeHost: HTMLDivElement

  beforeEach(() => {
    styles = document.createElement('style')
    styles.textContent = sheet('./flagNoteBox.css') + '\n' + sheet('../../ui/transientNotice.css')
    document.head.append(styles)
    noticeHost = document.createElement('div')
    document.body.append(noticeHost)
    notices = createRoot(noticeHost)
    act(() => notices.render(<TransientNoticeHost />))
  })
  afterEach(() => {
    act(() => notices.unmount())
    noticeHost.remove()
    styles.remove()
  })

  it('puts a notice with a link above the box, and a notice without one under it', async () => {
    await open(true)
    const box = dialog()
    act(() => showTransientNotice({
      state: 'warning', lead: "Couldn't flag this moment", what: "The journal folder isn't available.",
      text: "Couldn't flag this moment. The journal folder isn't available.",
      link: { label: 'Open settings', target: { screen: 'global', section: 'advanced', anchor: 'optimization-capture-server-folder' } },
    }))
    const linked = document.querySelector('[data-testid="transient-notice-host"]')!
    expect(zIndex(box)).toBe(100000)
    expect(zIndex(linked)).toBe(100005)
    expect(zIndex(linked)).toBeGreaterThan(zIndex(box))
    // The box clamped to the title strip lies under the notice: the link is what the pointer meets.
    const elementFromPoint = vi.fn(hitTest([box, linked]))
    Object.assign(document, { elementFromPoint })
    expect(document.elementFromPoint(0, 0)).toBe(linked.querySelector('.tn-link'))

    act(() => showTransientNotice({ state: 'success', lead: 'Context copied', text: 'Context copied' }))
    const plain = document.querySelector('[data-testid="transient-notice-host"]')!
    expect(plain.hasAttribute('data-link')).toBe(false)
    expect(zIndex(plain)).toBe(60)
    expect(zIndex(plain)).toBeLessThan(zIndex(box))
  })

  it('fails when the linked host keeps the shipped layer of 60', async () => {
    styles.textContent += '\n.tn-host[data-link] { z-index: 60; }'
    await open(true)
    const box = dialog()
    act(() => showTransientNotice({
      state: 'warning', lead: "Couldn't flag this moment", what: "The journal folder isn't available.",
      text: "Couldn't flag this moment. The journal folder isn't available.",
      link: { label: 'Open settings', target: { screen: 'global', section: 'advanced', anchor: 'optimization-capture-folder' } },
    }))
    const linked = document.querySelector('[data-testid="transient-notice-host"]')!
    expect(zIndex(linked)).toBeLessThan(zIndex(box))
    Object.assign(document, { elementFromPoint: hitTest([box, linked]) })
    expect(document.elementFromPoint(0, 0)).toBe(box)
  })
})
