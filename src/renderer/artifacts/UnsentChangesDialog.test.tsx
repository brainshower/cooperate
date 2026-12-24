// @vitest-environment jsdom
// Artifacts REQ-030 (T-U-061, Build Spec C-20): the unsent-changes dialog, and
// the asking that closing, reloading and quitting go through.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '../../shared/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { UnsentChangesDialog, UnsentChangesHost, UNSENT_LABEL_LIMIT } from './UnsentChangesDialog'
import { confirmCloseUnsentArtifacts, confirmUnsentChanges, confirmUnsentChangesAtQuit, setUnsentViewer, settleAllUnsentChanges, useUnsentChanges, type UnsentViewer } from './unsentChanges'

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const dialog = () => document.querySelector<HTMLElement>('[data-artifact-unsent-dialog]')
const buttons = () => [...dialog()!.querySelectorAll('button')]
const button = (text: string) => buttons().find(item => item.textContent === text)!
const press = async (text: string) => { await act(async () => { button(text).click() }) }
const escape = () => act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

const unsentState = vi.fn()
const quitDone = vi.fn()
let askQuit: ((request?: { others: string[] }) => void) | null = null
let settleHere: ((action: 'send' | 'discard') => Promise<string | null>) | null = null
const settleOthers = vi.fn(async (_action: 'send' | 'discard'): Promise<string | null> => null)
beforeEach(() => {
  useUnsentChanges.setState({ viewers: {}, prompt: null })
  unsentState.mockClear(); quitDone.mockClear(); askQuit = null; settleHere = null; settleOthers.mockReset(); settleOthers.mockResolvedValue(null)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    artifactUnsentState: unsentState, artifactUnsentQuitDone: quitDone, artifactUnsentSettleOthers: settleOthers,
    onArtifactUnsentQuit: (callback: typeof askQuit) => { askQuit = callback; return () => { askQuit = null } },
    onArtifactUnsentSettle: (callback: typeof settleHere) => { settleHere = callback; return () => { settleHere = null } },
  }
})
afterEach(() => { act(() => root.unmount()); root = createRoot(host) })

describe('the dialog', () => {
  const handlers = () => ({ onCancel: vi.fn(), onDiscard: vi.fn(), onSend: vi.fn(async (): Promise<string | null> => null) })
  const show = (labels: string[], on = handlers()) => { act(() => root.render(<UnsentChangesDialog labels={labels} {...on} />)); return on }

  it('T-U-061: asks "Send your changes to the agent?" with Cancel, Discard, Send in that order, Cancel focused', () => {
    show(['Launch checklist'])
    const box = document.querySelector('[role="dialog"]')!
    expect(box.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(box.getAttribute('aria-labelledby')!)!.textContent).toBe('Send your changes to the agent?')
    expect(buttons().map(item => item.textContent)).toStrictEqual(['Cancel', 'Discard', 'Send'])
    expect(document.activeElement).toBe(button('Cancel'))
    expect(dialog()!.querySelector('[data-artifact-unsent-text]')!.textContent).toBe("“Launch checklist” has changes you haven't sent.")
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')).toBeNull()
    expect(dialog()!.textContent).not.toMatch(/\bPi\b/)
  })

  it('T-U-061: Cancel, Escape and Discard each do only their own thing', async () => {
    const on = show(['Launch checklist'])
    await press('Cancel')
    expect(on.onCancel).toHaveBeenCalledTimes(1)
    escape()
    expect(on.onCancel).toHaveBeenCalledTimes(2)
    await press('Discard')
    expect(on.onDiscard).toHaveBeenCalledTimes(1)
    expect(on.onSend).not.toHaveBeenCalled()
  })

  it('T-U-061: a click outside the dialog does not answer it', () => {
    const on = show(['Launch checklist'])
    act(() => { (document.querySelector('[role="dialog"]')!.parentElement as HTMLElement).click() })
    expect(on.onCancel).not.toHaveBeenCalled()
    expect(on.onDiscard).not.toHaveBeenCalled()
  })

  it('T-U-061: Send sends once; while it sends, Discard and Send wait and Cancel stays', async () => {
    let finish: (value: string | null) => void = () => {}
    const on = handlers()
    on.onSend.mockImplementation(() => new Promise<string | null>(resolve => { finish = resolve }))
    show(['Launch checklist'], on)
    await press('Send')
    expect(button('Send').disabled).toBe(true)
    expect(button('Discard').disabled).toBe(true)
    expect(button('Cancel').disabled).toBe(false)
    await press('Send')
    expect(on.onSend).toHaveBeenCalledTimes(1)
    await act(async () => { finish(null) })
    expect(button('Send').disabled).toBe(false)
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')).toBeNull()
  })

  it('T-U-061: a Send failure keeps the dialog and shows the error; sending again clears it', async () => {
    const on = handlers()
    on.onSend.mockResolvedValueOnce("The agent's chat couldn't be reached. Try again.")
    show(['Launch checklist'], on)
    await press('Send')
    const error = dialog()!.querySelector('[data-artifact-unsent-error]')!
    expect(error.textContent).toBe("The agent's chat couldn't be reached. Try again.")
    expect(error.getAttribute('role')).toBe('alert')
    expect(error.className).toContain('text-status-failed')
    expect(buttons().map(item => item.textContent)).toStrictEqual(['Cancel', 'Discard', 'Send'])
    expect(button('Send').disabled).toBe(false)
    await press('Send')
    expect(on.onSend).toHaveBeenCalledTimes(2)
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')).toBeNull()
  })

  it('T-U-061: a Send that throws is shown as a failure too', async () => {
    const on = handlers()
    on.onSend.mockRejectedValueOnce(new Error('It broke'))
    show(['Launch checklist'], on)
    await press('Send')
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')!.textContent).toBe('It broke')
  })

  it('T-U-061: the quit form lists the artifacts by label, one per line', () => {
    show(['Launch checklist', 'Budget', 'Vendor comparison'])
    expect([...dialog()!.querySelectorAll('[data-artifact-unsent-label]')].map(item => item.textContent)).toStrictEqual(['Launch checklist', 'Budget', 'Vendor comparison'])
    expect(dialog()!.querySelector('[data-artifact-unsent-more]')).toBeNull()
  })

  it('T-U-061: the quit form lists up to five labels, then "and N more"', () => {
    expect(UNSENT_LABEL_LIMIT).toBe(5)
    const labels = Array.from({ length: 8 }, (_, index) => `Artifact ${index + 1}`)
    show(labels.slice(0, 5))
    expect(dialog()!.querySelectorAll('[data-artifact-unsent-label]')).toHaveLength(5)
    expect(dialog()!.querySelector('[data-artifact-unsent-more]')).toBeNull()
    show(labels.slice(0, 6))
    expect([...dialog()!.querySelectorAll('[data-artifact-unsent-label]')].map(item => item.textContent)).toStrictEqual(labels.slice(0, 5))
    expect(dialog()!.querySelector('[data-artifact-unsent-more]')!.textContent).toBe('and 1 more')
    show(labels)
    expect(dialog()!.querySelectorAll('[data-artifact-unsent-label]')).toHaveLength(5)
    expect(dialog()!.querySelector('[data-artifact-unsent-more]')!.textContent).toBe('and 3 more')
  })
})

describe('asking before a viewer closes, reloads or the app quits', () => {
  const viewer = (panelId: string, label: string, failure: string | null = null): UnsentViewer & { send: ReturnType<typeof vi.fn>; discard: ReturnType<typeof vi.fn> } =>
    ({ panelId, label, send: vi.fn(async () => failure), discard: vi.fn() })
  const mount = () => act(() => root.render(<UnsentChangesHost />))
  const panel = (id: string, type = 'artifact') => ({ id, type, title: id }) as unknown as PanelState

  it('T-U-061: with no unsent changes nothing is asked', async () => {
    mount()
    expect(await confirmUnsentChanges(['viewer-1'])).toBe(true)
    expect(await confirmCloseUnsentArtifacts([panel('viewer-1'), panel('editor-1', 'editor'), undefined])).toBe(true)
    expect(await confirmUnsentChangesAtQuit()).toBe(true)
    expect(dialog()).toBeNull()
  })

  it('T-U-061: Send sends the viewer\'s changes and then lets the close go on', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist')
    act(() => setUnsentViewer('viewer-1', one))
    let answer: boolean | undefined
    void confirmCloseUnsentArtifacts([panel('viewer-1')]).then(value => { answer = value })
    await flush()
    expect(dialog()!.textContent).toContain("“Launch checklist” has changes you haven't sent.")
    await press('Send'); await flush()
    expect(one.send).toHaveBeenCalledTimes(1)
    expect(one.discard).not.toHaveBeenCalled()
    expect(answer).toBe(true)
    expect(dialog()).toBeNull()
  })

  it('T-U-061: Discard lets the close go on without sending', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist')
    act(() => setUnsentViewer('viewer-1', one))
    let answer: boolean | undefined
    void confirmUnsentChanges(['viewer-1']).then(value => { answer = value })
    await flush()
    await press('Discard'); await flush()
    expect(one.discard).toHaveBeenCalledTimes(1)
    expect(one.send).not.toHaveBeenCalled()
    expect(answer).toBe(true)
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('T-U-061: Cancel and Escape keep everything: the close does not go on and the changes stay unsent', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist')
    act(() => setUnsentViewer('viewer-1', one))
    for (const cancel of [() => press('Cancel'), async () => { escape() }]) {
      let answer: boolean | undefined
      void confirmUnsentChanges(['viewer-1']).then(value => { answer = value })
      await flush()
      await cancel(); await flush()
      expect(answer).toBe(false)
      expect(dialog()).toBeNull()
      expect(one.send).not.toHaveBeenCalled()
      expect(one.discard).not.toHaveBeenCalled()
      expect(useUnsentChanges.getState().viewers['viewer-1']).toBe(one)
    }
  })

  it('T-U-061: a Send failure keeps the dialog with the error and the close waiting; Discard then still works', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist', "The changes couldn't be saved in the artifact's folder.")
    act(() => setUnsentViewer('viewer-1', one))
    let answer: boolean | undefined
    void confirmUnsentChanges(['viewer-1']).then(value => { answer = value })
    await flush()
    await press('Send'); await flush()
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')!.textContent).toBe("The changes couldn't be saved in the artifact's folder.")
    expect(answer).toBeUndefined()
    await press('Discard'); await flush()
    expect(answer).toBe(true)
  })

  it('T-U-061: several viewers closing together ask one after the other, and a Cancel stops the rest', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist'), two = viewer('viewer-2', 'Budget')
    act(() => { setUnsentViewer('viewer-1', one); setUnsentViewer('viewer-2', two) })
    let answer: boolean | undefined
    void confirmCloseUnsentArtifacts([panel('viewer-1'), panel('terminal-1', 'terminal'), panel('viewer-2')]).then(value => { answer = value })
    await flush()
    expect(dialog()!.textContent).toContain('Launch checklist')
    expect(dialog()!.textContent).not.toContain('Budget')
    await press('Discard'); await flush(); await flush()
    expect(dialog()!.textContent).toContain('Budget')
    await press('Cancel'); await flush()
    expect(answer).toBe(false)
    expect(two.discard).not.toHaveBeenCalled()
  })

  it('T-U-061: quitting asks once for every viewer, by label, and Send sends them all', async () => {
    mount()
    const all = [viewer('viewer-1', 'Launch checklist'), viewer('viewer-2', 'Budget'), viewer('viewer-3', 'Vendor comparison')]
    act(() => { for (const item of all) setUnsentViewer(item.panelId, item) })
    expect(unsentState).toHaveBeenLastCalledWith(['Launch checklist', 'Budget', 'Vendor comparison'])
    act(() => askQuit!())
    await flush()
    expect(document.querySelectorAll('[data-artifact-unsent-dialog]')).toHaveLength(1)
    expect([...dialog()!.querySelectorAll('[data-artifact-unsent-label]')].map(item => item.textContent)).toStrictEqual(['Launch checklist', 'Budget', 'Vendor comparison'])
    await press('Send'); await flush()
    for (const item of all) expect(item.send).toHaveBeenCalledTimes(1)
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(true)
    expect(unsentState).toHaveBeenLastCalledWith([])
  })

  it('T-U-061: at quit, Discard goes on without sending and Cancel keeps the app and the changes', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist'), two = viewer('viewer-2', 'Budget')
    act(() => { setUnsentViewer('viewer-1', one); setUnsentViewer('viewer-2', two) })
    act(() => askQuit!()); await flush()
    await press('Cancel'); await flush()
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(false)
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-1', 'viewer-2'])
    act(() => askQuit!()); await flush()
    await press('Discard'); await flush()
    expect(quitDone).toHaveBeenLastCalledWith(true)
    expect(one.discard).toHaveBeenCalledTimes(1)
    expect(two.discard).toHaveBeenCalledTimes(1)
    expect(one.send).not.toHaveBeenCalled()
  })

  it('T-U-061: at quit, a send that fails part-way keeps the dialog, with only what is still unsent listed', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist'), two = viewer('viewer-2', 'Budget', "The agent's chat couldn't be reached. Try again."), three = viewer('viewer-3', 'Vendor comparison')
    act(() => { for (const item of [one, two, three]) setUnsentViewer(item.panelId, item) })
    act(() => askQuit!()); await flush()
    await press('Send'); await flush()
    expect(quitDone).not.toHaveBeenCalled()
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')!.textContent).toBe("The agent's chat couldn't be reached. Try again.")
    expect([...dialog()!.querySelectorAll('[data-artifact-unsent-label]')].map(item => item.textContent)).toStrictEqual(['Budget', 'Vendor comparison'])
    expect(three.send).not.toHaveBeenCalled()
    await press('Cancel'); await flush()
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('T-U-061: with changes in two windows, quitting shows one dialog naming both windows\' artifacts, and Send sends both', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist')
    act(() => { setUnsentViewer('viewer-1', one) })
    act(() => askQuit!({ others: ['Budget', 'Vendor comparison'] })); await flush()
    expect(document.querySelectorAll('[data-artifact-unsent-dialog]')).toHaveLength(1)
    expect([...dialog()!.querySelectorAll('[data-artifact-unsent-label]')].map(item => item.textContent)).toStrictEqual(['Launch checklist', 'Budget', 'Vendor comparison'])
    await press('Send'); await flush()
    expect(one.send).toHaveBeenCalledTimes(1)
    expect(settleOthers).toHaveBeenCalledExactlyOnceWith('send')
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('T-U-061: at quit, a send that fails in the other window keeps the one dialog with the reason; Discard then discards everywhere', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist')
    act(() => { setUnsentViewer('viewer-1', one) })
    settleOthers.mockResolvedValueOnce("The agent's chat couldn't be reached. Try again.")
    act(() => askQuit!({ others: ['Budget'] })); await flush()
    await press('Send'); await flush()
    expect(quitDone).not.toHaveBeenCalled()
    expect(dialog()!.querySelector('[data-artifact-unsent-error]')!.textContent).toBe("The agent's chat couldn't be reached. Try again.")
    await press('Discard'); await flush()
    expect(settleOthers).toHaveBeenLastCalledWith('discard')
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(true)
    expect(one.discard).not.toHaveBeenCalled() // already sent
  })

  it('T-U-061: a window whose only changes are elsewhere still asks, and Cancel answers for all', async () => {
    mount()
    act(() => askQuit!({ others: ['Budget'] })); await flush()
    expect(dialog()!.textContent).toContain('Budget')
    await press('Cancel'); await flush()
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(false)
    expect(settleOthers).not.toHaveBeenCalled()
  })

  it('T-U-061: another window\'s answer settles this window\'s changes without a dialog', async () => {
    mount()
    const one = viewer('viewer-1', 'Launch checklist'), two = viewer('viewer-2', 'Budget')
    act(() => { setUnsentViewer('viewer-1', one); setUnsentViewer('viewer-2', two) })
    expect(await act(async () => settleHere!('send'))).toBeNull()
    expect(one.send).toHaveBeenCalledTimes(1); expect(two.send).toHaveBeenCalledTimes(1)
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
    expect(dialog()).toBeNull()
    const three = viewer('viewer-3', 'Vendor comparison', "The changes couldn't be saved in the artifact's folder.")
    act(() => { setUnsentViewer('viewer-3', three) })
    expect(await settleAllUnsentChanges('send')).toBe("The changes couldn't be saved in the artifact's folder.")
    expect(Object.keys(useUnsentChanges.getState().viewers)).toStrictEqual(['viewer-3'])
    expect(await settleAllUnsentChanges('discard')).toBeNull()
    expect(three.discard).toHaveBeenCalledTimes(1)
    expect(useUnsentChanges.getState().viewers).toStrictEqual({})
  })

  it('T-U-061: a window with nothing unsent answers a quit at once, and says so when it starts', async () => {
    mount()
    expect(unsentState).toHaveBeenCalledWith([])
    act(() => askQuit!()); await flush()
    expect(quitDone).toHaveBeenCalledExactlyOnceWith(true)
    expect(dialog()).toBeNull()
  })
})
