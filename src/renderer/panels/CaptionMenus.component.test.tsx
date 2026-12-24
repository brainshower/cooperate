// @vitest-environment jsdom
// Video Support — the two caption menus (Build Spec C-5, C-6; REQ-010 AC2,
// REQ-015 AC3).
// Test Plan: video-support §4.3.4, video-support §4.4.2, video-support §4.4.3
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CaptionStripMenu, CaptionsMenu, type CaptionsMenuProps, type CaptionStripMenuProps } from './CaptionMenus'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const menu = () => document.body.querySelector('[role="menu"]') as HTMLElement
/** The menu's rows in order: labels, the file name, items and dividers. */
const rows = () => [...menu().children].map(el => el.getAttribute('role') === 'separator' ? '—' : (el.textContent ?? '').trim())
const click = (selector: string) => act(() => { (menu().querySelector(selector) as HTMLElement).click() })

describe('strip menu (C-5, REQ-010)', () => {
  function open(props: Partial<CaptionStripMenuProps> = {}) {
    const handlers = { onSize: vi.fn(), onHighContrast: vi.fn(), onHide: vi.fn(), onClose: vi.fn() }
    act(() => { root.render(<CaptionStripMenu x={10} y={20} size="medium" highContrast={false} {...handlers} {...props} />) })
    return handlers
  }

  it('T-I-017 shows Text size, the four sizes with the current one checked, High contrast and Hide captions, in that order', () => {
    open()
    expect(menu().parentElement).toBe(document.body)
    expect(rows()).toStrictEqual(['Text size', 'Small', 'Medium', 'Large', 'Extra large', '—', 'High contrast', '—', 'Hide captions'])
    const checked = [...menu().querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map(el => el.textContent)
    expect(checked).toStrictEqual(['Medium'])
    expect(menu().querySelector('[role="menuitemcheckbox"]')!.getAttribute('aria-checked')).toBe('false')
  })

  it('T-I-017 choosing a size or High contrast applies it and closes; Hide captions hides', () => {
    const h = open({ highContrast: true })
    expect(menu().querySelector('[role="menuitemcheckbox"]')!.getAttribute('aria-checked')).toBe('true')
    click('[data-caption-size-item="large"]')
    expect(h.onSize).toHaveBeenCalledWith('large')
    expect(h.onClose).toHaveBeenCalledExactlyOnceWith()
    click('[data-caption-high-contrast]')
    expect(h.onHighContrast).toHaveBeenCalledWith(false)
    click('[data-caption-hide]')
    expect(h.onHide).toHaveBeenCalledExactlyOnceWith()
    expect(h.onClose).toHaveBeenCalledTimes(3)
  })
})

describe('captions menu (C-6, REQ-015 AC3)', () => {
  function open(props: Partial<CaptionsMenuProps> = {}) {
    const handlers = { onToggleCaptions: vi.fn(), onChooseTranscript: vi.fn(), onUseAutomatic: vi.fn(), onCapture: vi.fn(), onClose: vi.fn() }
    act(() => {
      root.render(<CaptionsMenu x={400} anchorRight={400} y={50} captionsOn usable transcriptName="Client review call.vtt" chosen={false} {...handlers} {...props} />)
    })
    return handlers
  }

  it('T-I-013 with a matched transcript: Show captions (checked), Transcript, the file name, Choose transcript…', () => {
    open()
    expect(rows()).toStrictEqual(['Show captions', '—', 'Transcript', 'Client review call.vtt', 'Choose transcript…', '—', 'Capture frame'])
    expect(menu().querySelector('[data-captions-toggle]')!.getAttribute('aria-checked')).toBe('true')
  })

  it('T-I-013 Use automatic match appears only after a choice', () => {
    const h = open({ chosen: true })
    expect(rows()).toStrictEqual(['Show captions', '—', 'Transcript', 'Client review call.vtt', 'Choose transcript…', 'Use automatic match', '—', 'Capture frame'])
    click('[data-automatic-transcript]')
    expect(h.onUseAutomatic).toHaveBeenCalledExactlyOnceWith()
  })

  it('T-I-013 with no transcript: Show captions disabled, "No transcript found", Choose transcript…', () => {
    const h = open({ usable: false, transcriptName: null, captionsOn: true })
    expect(rows()).toStrictEqual(['Show captions', '—', 'No transcript found', 'Choose transcript…', '—', 'Capture frame'])
    const toggle = menu().querySelector('[data-captions-toggle]') as HTMLButtonElement
    expect(toggle.disabled).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    click('[data-choose-transcript]')
    expect(h.onChooseTranscript).toHaveBeenCalledExactlyOnceWith()
    expect(h.onClose).toHaveBeenCalledExactlyOnceWith()
    click('[data-capture-frame]')
    expect(h.onCapture).toHaveBeenCalledExactlyOnceWith()
    expect(h.onClose).toHaveBeenCalledTimes(2)
  })

  it('T-I-016 Show captions toggles', () => {
    const h = open({ captionsOn: false })
    expect(menu().querySelector('[data-captions-toggle]')!.getAttribute('aria-checked')).toBe('false')
    click('[data-captions-toggle]')
    expect(h.onToggleCaptions).toHaveBeenCalledExactlyOnceWith()
  })
})
