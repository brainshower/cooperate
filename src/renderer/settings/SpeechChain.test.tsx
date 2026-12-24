// The speech services chain editor (Voice Models Build Spec C-01, C-02). Test Plan:
// voice-models §4.2,
// T-I-005 to T-I-008: order, renumbering and the add button; the grouped picker with
// duplicates disabled; an entry that can't be used; keyboard reach and labels.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'
import type { SpeechChainEntry, SpeechKeyStatus } from '../../shared/voice'
import { useUIStore } from '../stores/uiStore'
import { SpeechChain } from './SpeechChain'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const BOX = 'custom-openai-speech-box'
const LAB = 'custom-openai-lab'
const small: SpeechChainEntry = { service: 'speech-server', endpointId: BOX, model: 'speech-model-small' }
const large: SpeechChainEntry = { service: 'speech-server', endpointId: BOX, model: 'speech-model-large' }
const everything: SpeechKeyStatus = {
  deepgram: 'stored',
  groq: 'stored',
  endpoints: [
    { id: BOX, name: 'Speech box', speechModels: ['speech-model-small', 'speech-model-large'], hasKey: true },
    { id: LAB, name: 'Chat lab', speechModels: [], hasKey: false },
  ],
}

let host: HTMLDivElement
let root: Root
let saved: SpeechChainEntry[][]
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  saved = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** The editor with its chain held as Voice settings hold it: every change saved and shown. */
function Editor({ start, status }: { start: SpeechChainEntry[]; status: SpeechKeyStatus }) {
  const [chain, setChain] = useState(start)
  return (
    <div data-voice-settings>
      <SpeechChain
        chain={chain}
        status={status}
        onChange={(next) => {
          saved.push(next)
          setChain(next)
        }}
      />
    </div>
  )
}
const render = (start: SpeechChainEntry[], status: SpeechKeyStatus = everything) =>
  act(async () => root.render(<Editor start={start} status={status} />))
const slotLabels = () =>
  [...host.querySelectorAll('[data-speech-slot] > span:first-child')].map((el) => el.textContent)
const shown = () =>
  [...host.querySelectorAll('[data-speech-slot] [data-select-shown]')].map((el) => el.textContent)
const named = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const click = (element: HTMLElement | null) => act(async () => element!.click())
const pick = (select: HTMLSelectElement, value: string) =>
  act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
const picker = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
const addButton = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Add fallback')

test('T-I-005 adds, moves and removes fallbacks; slots renumber and the Primary has no actions', async () => {
  await render([{ service: 'deepgram' }])
  expect(slotLabels()).toStrictEqual(['Primary'])
  // The Primary row has no move or remove buttons, only the empty actions column.
  expect(host.querySelectorAll('[data-speech-slot="0"] button')).toHaveLength(0)
  expect(host.querySelector('[data-speech-slot="0"] .speech-chain-actions')).not.toBeNull()

  // Add fallback takes the first service not in the chain, in list order.
  await click(addButton()!)
  await click(addButton()!)
  expect(slotLabels()).toStrictEqual(['Primary', 'Fallback 1', 'Fallback 2'])
  expect(shown()).toStrictEqual(['Deepgram · Nova-3', 'Groq · Whisper Turbo', 'Speech box · speech-model-small'])
  expect(saved.at(-1)).toStrictEqual([{ service: 'deepgram' }, { service: 'groq' }, small])

  // The last slot can't move down; Fallback 1 moved up becomes the Primary.
  expect(named('Move Fallback 2 down')!.disabled).toBe(true)
  expect(named('Move Fallback 1 down')!.disabled).toBe(false)
  await click(named('Move Fallback 1 up'))
  expect(shown()).toStrictEqual(['Groq · Whisper Turbo', 'Deepgram · Nova-3', 'Speech box · speech-model-small'])
  await click(named('Move Fallback 1 down'))
  expect(saved.at(-1)).toStrictEqual([{ service: 'groq' }, small, { service: 'deepgram' }])

  // Removing Fallback 1 renumbers the slot after it.
  await click(named('Remove Fallback 1'))
  expect(slotLabels()).toStrictEqual(['Primary', 'Fallback 1'])
  expect(shown()).toStrictEqual(['Groq · Whisper Turbo', 'Deepgram · Nova-3'])
  expect(named('Remove Primary')).toBeNull()
})

test('T-I-005 Add fallback is hidden once every available service is in the chain', async () => {
  await render([{ service: 'deepgram' }, { service: 'groq' }, small])
  expect(addButton()).toBeDefined()
  await click(addButton()!)
  expect(saved.at(-1)).toStrictEqual([{ service: 'deepgram' }, { service: 'groq' }, small, large])
  expect(addButton()).toBeUndefined()
})

test('T-I-006 the picker groups services and endpoints, one model per option, and disables what another slot uses', async () => {
  await render([small, { service: 'groq' }])
  const primary = picker('Primary speech service')
  const groups = [...primary.querySelectorAll('optgroup')]
  // Deepgram, Groq, then each endpoint with speech models (one without any is not listed).
  expect(groups.map((group) => group.label)).toStrictEqual(['Deepgram', 'Groq', 'Speech box'])
  expect(groups.map((group) => [...group.querySelectorAll('option')].map((o) => o.text))).toStrictEqual([
    ['Nova-3'],
    ['Whisper Turbo'],
    ['speech-model-small', 'speech-model-large'],
  ])
  for (const option of primary.options) expect(option.text).not.toContain(' · ')
  // Groq is Fallback 1, so the Primary can't pick it; the Primary's own entry stays enabled.
  const disabled = [...primary.options].filter((o) => o.disabled).map((o) => o.text)
  expect(disabled).toStrictEqual(['Whisper Turbo'])
  expect([...picker('Fallback 1').options].filter((o) => o.disabled).map((o) => o.text)).toStrictEqual(['speech-model-small'])
  // The closed select shows the single entry "Service · model".
  expect(shown()).toStrictEqual(['Speech box · speech-model-small', 'Groq · Whisper Turbo'])

  await pick(primary, `endpoint:${BOX}:speech-model-large`)
  expect(saved.at(-1)).toStrictEqual([large, { service: 'groq' }])
  expect(shown()[0]).toBe('Speech box · speech-model-large')
})

test('T-I-006 services with no key are not listed', async () => {
  await render([small], { deepgram: 'missing', groq: 'stored', endpoints: everything.endpoints })
  const groups = [...picker('Primary speech service').querySelectorAll('optgroup')].map((g) => g.label)
  expect(groups).toStrictEqual(['Groq', 'Speech box'])
})

test.each([
  {
    problem: 'model-gone',
    entry: { service: 'speech-server', endpointId: BOX, model: 'speech-model-retired' },
    note: 'No longer on Speech box. Skipped until you pick another.',
    label: 'Speech box · speech-model-retired',
  },
  {
    problem: 'endpoint-removed',
    entry: { service: 'speech-server', endpointId: 'custom-openai-gone', model: 'speech-model-small' },
    note: 'Its model server was removed. Skipped until you pick another.',
    label: 'Removed server · speech-model-small',
  },
  {
    problem: 'key-missing',
    entry: { service: 'groq' },
    note: 'No Groq key. Add one in Connections.',
    label: 'Groq · Whisper Turbo',
  },
] as const)('T-I-007 an unusable Fallback 1 ($problem) keeps its place, says why and is tagged Skipped', async ({ problem, entry, note, label }) => {
  const status: SpeechKeyStatus = { ...everything, groq: 'missing' }
  await render([{ service: 'deepgram' }, entry, small], status)
  const slot = host.querySelector<HTMLElement>('[data-speech-slot="1"]')!
  expect(slot.dataset.unusable).toBe(problem)
  expect(slot.querySelector('[data-speech-problem]')!.textContent).toBe(note)
  expect(slot.querySelector('.speech-chain-tag')!.textContent).toBe('Skipped')
  // In the picker's column: the picker, then the tag, then the note (Build Spec C-01, DGAP-001).
  const column = slot.querySelector('select')!.closest('.speech-chain-slot > div')!
  expect([...column.querySelectorAll('select, .speech-chain-tag, [data-speech-problem]')].map((el) =>
    el.tagName === 'SELECT' ? 'picker' : el.classList.contains('speech-chain-tag') ? 'tag' : 'note')).toStrictEqual(['picker', 'tag', 'note'])
  expect(slot.querySelector('[data-speech-problem] .speech-chain-note-keep')?.textContent ?? note.slice(-1)).toMatch(/\.$/)
  // The slot still names its own entry: nothing else is swapped in.
  expect(shown()).toStrictEqual(['Deepgram · Nova-3', label, 'Speech box · speech-model-small'])
  const select = picker('Fallback 1')
  expect(select.options[select.selectedIndex].disabled).toBe(true)
  expect(saved).toStrictEqual([])
  // The usable slots say what they can do.
  expect(host.querySelector('[data-speech-slot="0"] .speech-chain-tag')!.textContent).toBe('Can show words as you speak')
})

test('T-I-007 a missing key links to Connections → Voice', async () => {
  const openSettings = vi.fn()
  const previous = useUIStore.getState().openSettings
  useUIStore.setState({ openSettings })
  try {
    await render([{ service: 'deepgram' }, { service: 'groq' }], { ...everything, groq: 'missing' })
    const link = [...host.querySelectorAll('[data-speech-problem] button')].find((b) => b.textContent === 'Add one in Connections')
    await click(link as HTMLElement)
    expect(openSettings).toHaveBeenCalledWith({ screen: 'global', section: 'connections', anchor: 'voice' })
  } finally {
    useUIStore.setState({ openSettings: previous })
  }
})

test('T-I-007 Groq is tagged as text only after you stop', async () => {
  await render([{ service: 'groq' }, small])
  const tags = [...host.querySelectorAll('.speech-chain-tag')].map((el) => el.textContent)
  expect(tags).toStrictEqual(['Text only after you stop', 'Can show words as you speak'])
})

test('T-I-008 every chain control is a native control in the Tab order, named for its slot', async () => {
  await render([{ service: 'deepgram' }, { service: 'groq' }, small])
  const controls = [...host.querySelectorAll<HTMLElement>('select, button')]
  // Native selects and buttons, none taken out of the Tab order.
  expect(controls.every((el) => el.tabIndex === 0)).toBe(true)
  expect(controls.map((el) => el.getAttribute('aria-label') ?? el.textContent)).toStrictEqual([
    'Primary speech service',
    'Fallback 1',
    'Move Fallback 1 up',
    'Move Fallback 1 down',
    'Remove Fallback 1',
    'Fallback 2',
    'Move Fallback 2 up',
    'Move Fallback 2 down',
    'Remove Fallback 2',
    'Add fallback',
  ])
  // The overlay showing "Service · model" is hidden from assistive technology.
  for (const overlay of host.querySelectorAll('[data-select-shown]'))
    expect(overlay.getAttribute('aria-hidden')).toBe('true')
})
