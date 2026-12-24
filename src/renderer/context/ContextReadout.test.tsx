// jsdom: the readout's bands, explicit states and non-focusing controls
// (REQ-026, REQ-027; Build Spec C-2…C-7).
// Test Plans: context-service §4.1.26, context-service §4.1.27, video-support §4.7.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import type { CaptureRecord, ContextEnvelope, ContextLevel } from '../../shared/contextCapture'
import { useSettingsStore } from '../stores/settingsStore'
import { ContextReadout, ContextReadoutEmpty } from './ContextReadout'
import { tokenizeJson } from './readoutModel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const writeText = vi.fn(() => Promise.resolve())

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  useSettingsStore.setState({ customShortcuts: {} })
  writeText.mockClear()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

function envelope(levels: ContextLevel[], rendering: Partial<ContextEnvelope['rendering']> = {}): ContextEnvelope {
  return {
    capturedAt: '2026-09-21T10:00:00.123Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, ...levels],
    rendering: { windowId: 3, panel: { id: 'p-1', type: 'kanban' }, location: { type: 'canvas', canvasId: 'cv', canvasLabel: 'Canvas', canvasNodeId: 'n-1' }, ...rendering },
  }
}

function record(env: ContextEnvelope, extra: Partial<CaptureRecord> = {}): CaptureRecord {
  return { envelope: env, seq: 7, source: 'readout', assemblyMs: 3.4, windowId: 3, readoutFocused: false, ...extra }
}

const cardCapture = record(envelope([
  { kind: 'board', id: 'b-1', label: 'Plan' },
  { kind: 'column', id: 'doing', label: 'Doing' },
  {
    kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary',
    detail: { truncated: true, description: 'x'.repeat(1000), assignee: null, updated_at: '2026-09-21T09:30:00.000Z' },
    relations: { blocks: [{ id: 'k-1', label: 'First' }], waitsFor: [{ id: 'k-2', label: 'Second' }] },
  },
]))

function render(element: React.ReactElement): void { act(() => { root.render(element) }) }

describe('ContextReadout bands (REQ-026)', () => {
  it('T-I-008 four bands; focus crumb marked; truncation badge; relations row with label and id; JSON equals stringify; footer shows seq and ms', () => {
    render(<ContextReadout record={cardCapture} lifetime="floating" onPin={() => {}} onClose={() => {}} />)
    expect(host.querySelector('[data-testid="context-readout-header"]')).not.toBeNull()
    expect(host.querySelector('[data-band="summary"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="context-rendering"]')).not.toBeNull()
    expect(host.querySelector('[data-band="payload"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="context-readout-footer"]')).not.toBeNull()

    const crumbs = [...host.querySelectorAll<HTMLElement>('.cx-crumb')]
    expect(crumbs.map((crumb) => crumb.dataset.crumb)).toStrictEqual(['ws', 'board', 'column', 'card'])
    expect(crumbs.map((crumb) => crumb.hasAttribute('data-focus'))).toStrictEqual([false, false, false, true])
    expect(crumbs[3].textContent).toContain('Wire PTT turn boundary')

    const rows = host.querySelector('[data-testid="context-summary-rows"]')!.textContent!
    expect(rows).toContain('Focus')
    expect(rows).toContain('card · k-73')
    expect(rows).toContain('Description')
    expect(host.querySelector('[data-testid="context-truncated-badge"]')?.textContent).toBe('truncated')
    expect(rows).toContain('Relations')
    expect(rows).toContain('blocks · First (k-1) · waits for · Second (k-2)')
    expect(host.querySelectorAll('[data-testid="context-summary-rows"] button')).toHaveLength(0)

    const json = host.querySelector('[data-testid="context-readout-json"]')!.textContent
    expect(json).toBe(JSON.stringify(cardCapture.envelope, null, 2))
    expect(JSON.parse(json!)).toStrictEqual(cardCapture.envelope)
    expect(host.querySelector('[data-testid="context-readout-footer"]')!.textContent).toMatch(/capture #7 · assembled in 3\.4 ms/)
    expect(host.querySelector('[data-testid="context-readout-stamp"]')!.textContent).toMatch(/captured \d\d:\d\d:\d\d\.\d{3}/)
    const rendering = host.querySelector('[data-testid="context-rendering"]')!.textContent!
    expect(rendering).toContain('kanban · p-1')
    expect(rendering).toContain('canvas "Canvas" · n-1')
    expect(rendering).toContain('3')
  })

  it('T-I-008 the pinned lifetime shows the meta row with both key chips instead of the header, and no Esc keycap', () => {
    render(<ContextReadout record={cardCapture} lifetime="pinned" />)
    expect(host.querySelector('[data-testid="context-readout-header"]')).toBeNull()
    const meta = host.querySelector('[data-testid="context-readout-meta"]')!
    expect(meta.querySelectorAll('[data-testid="context-key-chip"]')).toHaveLength(2)
    expect(meta.textContent).toContain('updates on every capture')
    expect(host.querySelector('[data-testid="context-readout-footer"]')!.textContent).not.toContain('Esc')
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Copy JSON')
  })

  it('T-I-009 explicit statements: nothing selected, no panel focused, no capture yet, readout focused', () => {
    render(<ContextReadout record={record(envelope([{ kind: 'board', id: 'b-1', label: 'Plan', detail: { truncated: false } }]))} lifetime="floating" />)
    let statement = host.querySelector<HTMLElement>('[data-testid="context-statement"]')!
    expect(statement.dataset.statement).toBe('nothing-selected')
    expect(statement.textContent).toBe('Nothing selected in this board. The capture stops at the board.')

    render(<ContextReadout record={record(envelope([], { panel: null, location: null }))} lifetime="floating" />)
    statement = host.querySelector<HTMLElement>('[data-testid="context-statement"]')!
    expect(statement.dataset.statement).toBe('no-panel')
    expect(statement.textContent).toBe('No panel focused. The capture carries the workspace only.')
    const crumbs = [...host.querySelectorAll<HTMLElement>('.cx-crumb')]
    expect(crumbs).toHaveLength(1)
    expect(crumbs[0].dataset.crumb).toBe('ws')
    expect(crumbs[0].hasAttribute('data-focus')).toBe(true)
    expect(host.querySelector('[data-testid="context-rendering"]')!.textContent).toContain('none')

    render(<ContextReadoutEmpty />)
    statement = host.querySelector<HTMLElement>('[data-testid="context-statement"]')!
    expect(statement.dataset.statement).toBe('no-capture')
    expect(statement.textContent).toContain('No capture yet')
    expect(statement.querySelectorAll('kbd').length + statement.querySelectorAll('.cx-unbound').length).toBe(2)

    render(<ContextReadout record={record(envelope([], { panel: { id: 'r-1', type: 'contextReadout' } }), { readoutFocused: true })} lifetime="pinned" />)
    statement = host.querySelector<HTMLElement>('[data-testid="context-statement"]')!
    expect(statement.dataset.statement).toBe('readout-focused')
    expect(statement.hasAttribute('data-warning')).toBe(true)
    expect(statement.textContent).toContain('The debug readout is focused — nothing captured.')
    expect(statement.textContent).toContain('Click the surface you meant, then press')
    expect(host.querySelector('.cx-crumbs')).toBeNull()
    expect(host.querySelector('[data-testid="context-rendering"]')).not.toBeNull()
    expect(host.querySelector('.cx-dot')!.hasAttribute('data-warn')).toBe(true)
  })
})

describe('ContextReadout controls (REQ-027)', () => {
  it('T-I-010 exactly three controls, each suppressing focus on mousedown; Copy JSON writes the JSON and reads Copied (Check glyph + text) for 1.2 s', () => {
    vi.useFakeTimers()
    const onPin = vi.fn()
    const onClose = vi.fn()
    render(<ContextReadout record={cardCapture} lifetime="floating" onPin={onPin} onClose={onClose} />)
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toStrictEqual(['Pin to canvas', 'Close', 'Copy JSON'])
    for (const button of buttons) {
      expect(button.tabIndex).toBe(-1)
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(down)
      expect(down.defaultPrevented, button.getAttribute('aria-label')!).toBe(true)
    }
    expect(document.activeElement).toBe(document.body)

    const copy = host.querySelector<HTMLButtonElement>('[data-testid="context-readout-copy"]')!
    act(() => { copy.click() })
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(cardCapture.envelope, null, 2))
    // One check mark — the Check glyph — then the word "Copied".
    expect(copy.textContent).toBe('Copied')
    expect(copy.querySelector('svg')).not.toBeNull()
    expect(copy.hasAttribute('data-copied')).toBe(true)
    act(() => { vi.advanceTimersByTime(1150) })
    expect(copy.textContent).toBe('Copied')
    act(() => { vi.advanceTimersByTime(100) })
    expect(copy.textContent).toBe('Copy JSON')
    expect(copy.hasAttribute('data-copied')).toBe(false)

    act(() => { buttons[0].click() })
    act(() => { buttons[1].click() })
    expect(onPin).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    // Breadcrumbs and relations are not interactive.
    expect(host.querySelectorAll('.cx-crumb button, .cx-crumb a, .cx-kv button')).toHaveLength(0)
  })
})

describe(tokenizeJson, () => {
  it('reproduces the input exactly and classes keys, strings and literals', () => {
    const json = JSON.stringify({ a: 'x"y', n: -1.5e3, t: true, z: null, arr: [1, 'two'] }, null, 2)
    const tokens = tokenizeJson(json)
    expect(tokens.map((token) => token.text).join('')).toBe(json)
    expect(tokens.filter((token) => token.cls === 'key').map((token) => token.text)).toStrictEqual(['"a"', '"n"', '"t"', '"z"', '"arr"'])
    expect(tokens.filter((token) => token.cls === 'string').map((token) => token.text)).toStrictEqual(['"x\\"y"', '"two"'])
    expect(tokens.filter((token) => token.cls === 'literal').map((token) => token.text)).toStrictEqual(['-1500', 'true', 'null', '1'])
  })
})

// Video Support Test Plan §4.7 (REQ-029 AC5, Build Spec C-17).
test('T-I-029 a moment shows its time, the transcript file and line, and what was being said', () => {
  const moment = record(envelope([
    { kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' },
    { kind: 'moment', id: null, label: '0:03', detail: { truncated: false, text: 'Dana: Yellow means the export button broke', media: 'video', time: 3.2, timeLabel: '0:03', playing: false, transcript: { path: 'rec/colors.vtt', format: 'vtt', line: 16, cueIndex: 3, cueStart: 3, chosen: false } } },
  ], { panel: { id: 'p-1', type: 'document' } }))
  render(<ContextReadout record={moment} lifetime="floating" onPin={() => {}} onClose={() => {}} />)
  const rows = host.querySelector('[data-testid="context-summary-rows"]')!.textContent!
  expect(rows).toContain('Moment')
  expect(rows).toContain('0:03 · colors.vtt, line 16 · “Dana: Yellow means the export button broke”')
  act(() => root.unmount())
  root = createRoot(host)
  const silent = record(envelope([
    { kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' },
    { kind: 'moment', id: null, label: '0:01', detail: { truncated: false, media: 'video', time: 1, timeLabel: '0:01', playing: true, transcript: null, transcriptStatus: 'none' } },
  ], { panel: { id: 'p-1', type: 'document' } }))
  render(<ContextReadout record={silent} lifetime="floating" onPin={() => {}} onClose={() => {}} />)
  expect(host.querySelector('[data-testid="context-summary-rows"]')!.textContent).toContain('0:01 · No transcript')
})
