// @vitest-environment jsdom
// An artifact's window while it loads, and when it can't — the status, the reload by itself, and what it says
// Test Plan: window-loading-status §2
// The frame's webview is a stand-in, so what it reports can be driven directly.
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { forwardRef, useImperativeHandle } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactViewResult, FrameToViewer } from '../../shared/artifacts'
import { panelMenu } from '../panels/panelMenu'
import { useAppStore } from '../stores/appStore'
import { ArtifactViewer } from './ArtifactViewer'
import type { FrameHostHandle, FrameHostProps } from './ArtifactFrameHost'
import { useViewerChanges } from './viewerChanges'

let frame: FrameHostProps
const reloadFrame = vi.fn<() => void>()
const Frame = forwardRef<FrameHostHandle, FrameHostProps>(function Frame(props, ref) {
  frame = props
  useImperativeHandle(ref, () => ({ reload: reloadFrame }))
  return <div data-testid="frame" />
})
const says = (message: FrameToViewer) => act(() => { frame.onMessage(message) })
const breaks = () => says({ type: 'error', kind: 'render', message: 'rows is undefined' })

const artifactView = vi.fn<(request: { workspaceId: string; artifactId: string }) => Promise<ArtifactViewResult>>()
let changed: (payload: { workspaceId: string; id: string }) => void
const answer = (hash = 'h1'): ArtifactViewResult => ({ ok: true, artifact: {
  id: 'art_1', label: 'Quarterly report', kind: 'jsx', folder: 'report', filePath: '/ws/report/artifact.jsx', creatorChat: null, kept: false, size: null,
  ready: { text: 'export default () => null', hash, at: '2026-12-31T10:00:00Z' } } })

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const status = () => screen.queryByTestId('artifact-loading')
/** A click under fake timers: Testing Library only steps them when it finds a global `jest`. */
const click = (element: HTMLElement) => userEvent.setup({ advanceTimers: ms => { vi.advanceTimersByTime(ms) } }).click(element)
const reloadButton = () => screen.queryByRole('button', { name: 'Reload' })

async function open() {
  render(<ArtifactViewer workspaceId="ws" panelId="viewer-1" artifactId="art_1" FrameHost={Frame} />)
  await pass(0)
}
function joined() {
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: 'cooperate-runtime://srv-1/work', runtime: { phase: 'connected' }, panels: { 'viewer-1': { id: 'viewer-1', type: 'artifact', title: 'Quarterly report' } },
    connection: { kind: 'server', runtimeId: 'srv-1', host: 'box.local', port: 22, remotePath: '/work', serverId: 'srv-id', serverName: 'studio' } }] } as never)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) })
  artifactView.mockImplementation(async () => answer())
  useViewerChanges.setState({ panels: {} })
  useAppStore.setState({ workspaces: [{ id: 'ws', rootPath: '/ws', panels: { 'viewer-1': { id: 'viewer-1', type: 'artifact', title: 'Quarterly report' } } }] } as never)
  vi.stubGlobal('electronAPI', { artifactView, artifactSetSize: async () => undefined, artifactUnsentState: () => undefined,
    onArtifactChanged: (listener: typeof changed) => { changed = listener; return () => {} } })
})
afterEach(() => { vi.useRealTimers() })

describe('while it loads', () => {
  // Requirement (draft): REQ-001: When an artifact has loaded for 1 second, its window shall show the status until the first render, naming the server when joined.
  it('T-I-006 says what it loads and from where, from the first second until the first render', async () => {
    joined()
    let arrive: (view: ArtifactViewResult) => void = () => {}
    artifactView.mockReturnValueOnce(new Promise(resolve => { arrive = resolve }))
    await open()
    await pass(900)
    expect(status()).toBeNull()
    await pass(600)
    expect(status()?.textContent).toContain('Loading Quarterly report from studio…')
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull()

    await act(async () => { arrive(answer()) })
    await pass(500)
    expect(status()).not.toBeNull()
    says({ type: 'ready' })
    expect(status()).toBeNull()
  })

  // Covers: T-I-006
  // Requirement (draft): REQ-001: When a newer version replaces an artifact on screen, its window shall not show the status.
  it('leaves an artifact on screen while its new version renders', async () => {
    await open()
    says({ type: 'ready' })
    artifactView.mockImplementation(async () => answer('h2'))
    await act(async () => { changed({ workspaceId: 'ws', id: 'art_1' }) })
    await pass(3_000)
    expect(frame.hash).toBe('h2')
    expect(status()).toBeNull()
  })

  // Requirement (draft): REQ-004: When an artifact has loaded for 15 seconds, the status shall say that it is slow and offer Reload.
  it('T-I-007 past 15 seconds says it is slow and offers Reload, which asks again', async () => {
    artifactView.mockReturnValue(new Promise(() => {}))
    await open()
    await pass(14_000)
    expect(reloadButton()).toBeNull()
    await pass(1_500)
    expect(status()?.textContent).toContain('This is taking longer than usual.')
    await click(reloadButton()!)
    expect(artifactView).toHaveBeenCalledTimes(2)
  })

  // Requirement (draft): REQ-001: When the user reloads an artifact on screen and it isn't ready within 1 second, its window shall show the status until it renders.
  it('T-I-012 says that it loads when Reload takes the artifact off the screen', async () => {
    await open()
    says({ type: 'ready' })
    await act(async () => { await panelMenu('viewer-1')!.run('reload') })
    expect(reloadFrame).toHaveBeenCalledExactlyOnceWith()

    await pass(1_500)
    expect(status()?.textContent).toContain('Loading Quarterly report…')
    says({ type: 'ready' })
    expect(status()).toBeNull()
  })
})

describe('when it can\'t load', () => {
  // Requirement (draft): REQ-008: When an artifact can't be fetched, its window shall say that it couldn't be loaded and why, and never that it was deleted.
  it('T-I-008 asks once more by itself, then says it couldn\'t be loaded, with the reason and Reload', async () => {
    joined()
    artifactView.mockRejectedValue(new Error('Can\'t reach studio'))
    await open()
    expect(artifactView).toHaveBeenCalledTimes(2)
    const failed = screen.getByRole('alert')
    expect(failed.textContent).toContain('Couldn\'t load Quarterly report from studio')
    expect(failed.textContent).not.toContain('deleted')
    expect(screen.queryByRole('button', { name: 'Ask the agent to fix' })).toBeNull()
    await click(screen.getByRole('button', { name: 'Show error' }))
    expect(failed.textContent).toContain('Can\'t reach studio')

    artifactView.mockImplementation(async () => answer())
    await click(reloadButton()!)
    await pass(0)
    expect(screen.getByTestId('frame')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // Requirement (draft): REQ-007: When an artifact breaks, the app shall reload it once by itself, keeping unsent changes, and show a second failure; a new version shall have a reload of its own.
  describe('T-I-009 a broken artifact', () => {
    it('is reloaded with its unsent changes, and the status says so', async () => {
      await open()
      says({ type: 'ready' })
      says({ type: 'data', initial: true, value: { rows: 1 } })
      says({ type: 'data', value: { rows: 2 } })
      says({ type: 'error', kind: 'load', message: 'The frame stopped working' })
      expect(reloadFrame).toHaveBeenCalledExactlyOnceWith()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(status()?.textContent).toContain('It didn\'t load the first time. Trying again…')
      expect(frame.restore).toStrictEqual({ value: { rows: 2 } })
    })

    it('shows its second failure, and isn\'t reloaded for it', async () => {
      await open()
      breaks()
      await pass(0)
      breaks()
      expect(screen.getByRole('alert').textContent).toContain('This artifact didn\'t load')
      expect(reloadFrame).toHaveBeenCalledExactlyOnceWith()
    })

    it('may be reloaded again for a new version', async () => {
      await open()
      breaks()
      await pass(0)
      breaks()
      artifactView.mockImplementation(async () => answer('h2'))
      await act(async () => { changed({ workspaceId: 'ws', id: 'art_1' }) })
      breaks()
      expect(reloadFrame).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })
})
