// jsdom: T-I-014 / T-I-015 (REQ-035 AC1, AC5–6) — the new-chat composer's
// paste handler over a synthetic paste event carrying the HTML flavor, and the
// unattached-token chip on a draft restored with a token and no payload.
// Test Plan: context-service §4.2.4
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildContextHtml, buildContextToken, encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'

const h = vi.hoisted(() => ({ send: vi.fn(() => 'chat-1') }))
vi.mock('../../renderer/stores/providerReadinessStore', () => ({ useCodingReadiness: () => ({ kind: 'ok' }), useProvidersLoaded: () => true }))
vi.mock('../../renderer/chat/useComposerModels', () => ({ useComposerModels: () => ({ models: [], refreshModels: vi.fn() }) }))
vi.mock('../../renderer/chat/useComposerWorktrees', () => ({ useComposerWorktrees: () => ({ worktrees: [], onCreateWorktree: vi.fn(), onCheckoutPr: vi.fn() }) }))
vi.mock('./OrchestrationPreflight', () => ({ useOrchestrationPreflight: () => ({ status: null }), OrchestrationPreflight: () => null }))
vi.mock('./agentSend', () => ({ sendDirectAgentMessage: h.send }))

import { CateAgentComposer } from './AgentComposer'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function card(id: string, label: string): ContextEnvelope {
  return {
    capturedAt: '2026-09-22T10:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id, label, detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
  }
}
const a = card('k-1', 'Alpha')
const tokenA = buildContextToken(a)

let host: HTMLDivElement
let root: Root

function render(): void {
  act(() => { root.render(<CateAgentComposer wsId="ws" rootPath="/repo" />) })
}
const textarea = (): HTMLTextAreaElement => host.querySelector('textarea')!
const chips = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-testid="context-chip"]')]

/** A paste event the way the browser delivers one: `clipboardData` on the
 *  native event; React reads it into the synthetic ClipboardEvent. */
function paste(target: HTMLElement, data: { html?: string; text?: string; items?: DataTransferItem[] }): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      items: data.items ?? [],
      types: [...(data.html ? ['text/html'] : []), ...(data.text ? ['text/plain'] : [])],
      getData: (type: string) => (type === 'text/html' ? data.html ?? '' : type === 'text/plain' ? data.text ?? '' : ''),
    },
  })
  act(() => { target.dispatchEvent(event) })
  return event
}

/** Type into the textarea the way React sees it (value + input event). */
function type(value: string): void {
  const element = textarea()
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  h.send.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear() })

describe('CateAgentComposer paste (REQ-035)', () => {
  it('attaches an external PDF and sends its original path', async () => {
    Object.assign(window, { electronAPI: { ...window.electronAPI, getPathForFile: () => '/Users/me/Desktop/report.pdf' } })
    render()
    const pdf = new File(['pdf'], 'report.pdf', { type: 'application/pdf' })
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files: [pdf], types: ['Files'], getData: () => '' } })
    await act(async () => { textarea().dispatchEvent(event); await Promise.resolve() })
    expect(host.querySelector('[data-testid="file-attachments"]')?.textContent).toContain('report.pdf')
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click() })
    expect(h.send).toHaveBeenCalledWith('ws', '/repo', expect.stringContaining('/Users/me/Desktop/report.pdf'), undefined, expect.objectContaining({ files: ['/Users/me/Desktop/report.pdf'] }), undefined, undefined, undefined)
  })
  it('T-I-014 pastes a reference as a chip and adds its token only when sending', () => {
    render()
    type('Look at this')
    const event = paste(textarea(), { html: `<meta charset="utf-8">${buildContextHtml(a)}`, text: tokenA })
    expect(event.defaultPrevented).toBe(true)
    expect(chips()).toHaveLength(1)
    expect(chips()[0].dataset.attached).toBe('true')
    expect(chips()[0].querySelector('.ctx-kind')?.textContent).toBe('card')
    expect(chips()[0].querySelector('.ctx-label')?.textContent).toBe('Alpha')
    expect(chips()[0].querySelector('[aria-label="Remove context"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="composer-chips"]')).not.toBeNull()
    expect(textarea().value).toBe('Look at this')

    // Sending carries the typed text and the capture as an attachment.
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click() })
    expect(h.send).toHaveBeenCalledTimes(1)
    const [, , text, , options] = h.send.mock.calls[0] as unknown as [string, string, string, string | undefined, { contextAttachments?: ContextEnvelope[] }]
    expect(text).toBe(`Look at this ${tokenA}`)
    expect(options.contextAttachments).toStrictEqual([a])
    expect(encodePromptedText(text, options.contextAttachments!)).toContain('<cate-context ref="card:k-1"')
    expect(textarea().value).toBe('')
    expect(chips()).toHaveLength(0)
  })

  it('T-I-014 leaves mixed text on the native paste path', () => {
    render()
    const event = paste(textarea(), { html: `Look at ${buildContextHtml(a)}`, text: `Look at ${tokenA}` })
    expect(event.defaultPrevented).toBe(false)
    expect(chips()).toHaveLength(0)
  })

  it('sends a reference and its image from a single paste', async () => {
    render()
    const file = { type: 'image/png', name: 'shot.png', arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer } as File
    const item = { kind: 'file', type: 'image/png', getAsFile: () => file } as unknown as DataTransferItem
    const html = `${buildContextHtml(a)}<span data-cate-frame-path="/repo/shot.png"></span>`
    await act(async () => {
      expect(paste(textarea(), { html, text: tokenA, items: [item] }).defaultPrevented).toBe(true)
    })
    expect(host.querySelector('[data-testid="composer-chips"] img')).not.toBeNull()
    expect(textarea().value).toBe('')
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click() })
    expect(h.send).toHaveBeenCalledWith('ws', '/repo', tokenA, undefined, expect.objectContaining({
      contextAttachments: [a],
      images: [expect.objectContaining({ path: '/repo/shot.png', fileName: 'shot.png' })],
    }), undefined, undefined, undefined)
  })

  it('T-I-014 HTML without data-cate-context, or with an undecodable payload, behaves as today: no chip, nothing prevented, images untouched', async () => {
    render()
    const plain = paste(textarea(), { html: '<b>rich</b> text', text: 'rich text' })
    expect(plain.defaultPrevented).toBe(false)
    type('rich text')
    expect(chips()).toHaveLength(0)
    const broken = paste(textarea(), { html: `<span data-cate-context="%%%">${tokenA}</span>`, text: tokenA })
    expect(broken.defaultPrevented).toBe(false)
    type(`rich text ${tokenA}`)
    // The token arrived as text but decoding failed → unattached chip.
    expect(chips()).toHaveLength(1)
    expect(chips()[0].dataset.attached).toBe('false')
    // Typed text the pattern matches but that is not a token form shows no chip.
    type('rich text @context[nonsense]')
    expect(chips()).toHaveLength(0)
    // Images pasted alongside still attach and still prevent the default.
    const file = { type: 'image/png', name: 'shot.png', arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer } as File
    const item = { kind: 'file', type: 'image/png', getAsFile: () => file } as unknown as DataTransferItem
    await act(async () => { paste(textarea(), { items: [item], html: '' }) })
    expect(host.querySelector('[data-testid="composer-chips"] img')).not.toBeNull()
  })

  it('T-I-015 a draft restored with a token and no attachment shows the dashed "not attached · sends as text" chip; Send stays enabled', () => {
    localStorage.setItem('cate.mainAgentDraft.ws', `Check ${tokenA}`)
    render()
    expect(textarea().value).toBe(`Check ${tokenA}`)
    const chip = chips()
    expect(chip).toHaveLength(1)
    expect(chip[0].dataset.attached).toBe('false')
    expect(chip[0].querySelector('.ctx-kind')?.textContent).toBe('not attached')
    expect(chip[0].querySelector('.ctx-label')?.textContent).toBe('Alpha · sends as text')
    expect(chip[0].querySelector('[aria-label="Remove context"]')).toBeNull()
    const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
    expect(send.disabled).toBe(false)
    act(() => { send.click() })
    const [, , text, , options] = h.send.mock.calls[0] as unknown as [string, string, string, string | undefined, { contextAttachments?: ContextEnvelope[] }]
    expect(text).toBe(`Check ${tokenA}`)
    expect(options.contextAttachments).toBeUndefined()
  })

  it('deduplicates repeat pastes and lets the chip alone be removed or sent', () => {
    render()
    const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
    paste(textarea(), { html: buildContextHtml(a), text: tokenA })
    paste(textarea(), { html: buildContextHtml(a), text: tokenA })
    expect(chips()).toHaveLength(1)
    expect(send.disabled).toBe(false)
    act(() => { chips()[0].querySelector<HTMLButtonElement>('[aria-label="Remove context"]')!.click() })
    expect(chips()).toHaveLength(0)
    expect(send.disabled).toBe(true)

    paste(textarea(), { html: buildContextHtml(a), text: tokenA })
    paste(textarea(), { html: buildContextHtml(a), text: tokenA })
    expect(textarea().value).toBe('')
    act(() => { send.click() })
    expect(h.send).toHaveBeenCalledWith('ws', '/repo', tokenA, undefined, expect.objectContaining({
      contextAttachments: [a],
    }), undefined, undefined, undefined)
  })
})
