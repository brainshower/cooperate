// @vitest-environment jsdom
// Download…'s notice (Remote Works Like Local REQ-041, Build Spec C-52; T-U-23.4.35):
// "Downloading {file}…" with Cancel, held until it ends; "Downloaded {file}." only in
// its place; a failure names the server and holds 6 s.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileDownloadState } from '../../shared/types'
import { TransientNoticeHost } from '../ui/TransientNotice'
import { showTransientNotice, useTransientNoticeStore } from '../ui/transientNoticeStore'
import { downloadToThisComputer, showDownloadState } from './download'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const cancel = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  useTransientNoticeStore.setState({ notice: null })
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { fileDownloadCancel: cancel }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => { root.render(<TransientNoticeHost />) })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  cancel.mockReset()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

const pill = (): HTMLElement | null => document.querySelector('[data-testid="transient-notice"]')
const advance = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }
const state = (id: string, phase: FileDownloadState['phase'], extra: Partial<FileDownloadState> = {}): FileDownloadState =>
  ({ id, phase, file: 'recording.mov', server: 'studio', ...extra })

describe('Download…’s notice (REQ-041)', () => {
  it('"Downloading {file}…" shows a spinning progress icon and a Cancel button, and holds until the download ends', () => {
    act(() => showDownloadState(state('a', 'progress')))
    expect(pill()?.dataset.state).toBe('progress')
    expect(pill()?.textContent).toContain('Downloading recording.mov…')
    expect(pill()?.style.pointerEvents).toBe('auto')
    const button = pill()!.querySelector<HTMLButtonElement>('[data-notice-action]')!
    expect(button.textContent).toBe('Cancel')
    advance(60_000)
    expect(pill()?.dataset.phase).toBe('hold')
    act(() => showDownloadState(state('a', 'done')))
    expect(pill()?.dataset.state).toBe('success')
    expect(pill()?.textContent).toContain('Downloaded recording.mov.')
    advance(120 + 1600 + 200)
    expect(pill()).toBeNull()
  })

  it('Cancel stops the download and clears the notice', () => {
    act(() => showDownloadState(state('b', 'progress')))
    act(() => { pill()!.querySelector<HTMLButtonElement>('[data-notice-action]')!.click() })
    expect(cancel).toHaveBeenCalledExactlyOnceWith('b')
    expect(pill()).toBeNull()
  })

  it('"Downloaded" shows only in place of its own "Downloading" notice: never for a quick download, nor over a later notice', () => {
    act(() => showDownloadState(state('c', 'done')))
    expect(pill()).toBeNull()
    act(() => showDownloadState(state('d', 'progress')))
    act(() => showTransientNotice({ state: 'success', lead: 'Context copied', text: 'Context copied' }))
    act(() => showDownloadState(state('d', 'done')))
    expect(pill()?.textContent).toContain('Context copied')
  })

  it('a failure names the server, shows as an error and holds 6 s', () => {
    act(() => showDownloadState(state('e', 'progress')))
    act(() => showDownloadState(state('e', 'failed', { cause: 'source' })))
    expect(pill()?.dataset.state).toBe('error')
    expect(pill()?.textContent).toContain("Couldn't download recording.mov. studio stopped answering.")
    advance(120 + 5999)
    expect(pill()?.dataset.phase).toBe('hold')
    advance(1)
    expect(pill()?.dataset.phase).toBe('out')
  })

  it('a failure on this computer says it could not be saved here; without a server name it names only the file', () => {
    act(() => showDownloadState(state('f', 'failed', { cause: 'here' })))
    expect(pill()?.textContent).toContain("Couldn't download recording.mov. It couldn't be saved on this computer.")
    act(() => showDownloadState(state('g', 'failed', { server: '' })))
    expect(pill()?.textContent).toBe("Couldn't download recording.mov.")
  })

  it('asks main to download the file and listens for its states once per window', async () => {
    const fileDownload = vi.fn().mockResolvedValue({ ok: true, path: '/tmp/x' })
    const onFileDownloadState = vi.fn(() => () => {})
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fileDownload, onFileDownloadState }
    await downloadToThisComputer('cooperate-runtime://box/repo/a.bin', 'ws')
    await downloadToThisComputer('cooperate-runtime://box/repo/b.bin', 'ws')
    expect(fileDownload).toHaveBeenCalledTimes(2)
    expect(onFileDownloadState).toHaveBeenCalledTimes(1)
  })
})
