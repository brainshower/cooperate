// @vitest-environment jsdom
// Video Support — transcript choices shared by every window (REQ-015 AC1–2).
// The app store is the real one; main is a fake that keeps the shared map and
// tells this window about every change, as broadcastToAll does.
// Test Plan: video-support §4.3.4
import { beforeEach, expect, it, vi, test } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { resetTranscriptChoiceSync, startTranscriptChoiceSync } from './transcriptChoiceSync'

const WS = 'ws-media'
let shared: Record<string, Record<string, string>>
let listener: ((change: { workspaceId: string; mediaPath: string; transcriptPath: string | null }) => void) | null
const set = vi.fn(async (workspaceId: string, mediaPath: string, transcriptPath: string | null) => {
  const next = { ...(shared[workspaceId] ?? {}) }
  if (transcriptPath) next[mediaPath] = transcriptPath
  else delete next[mediaPath]
  shared[workspaceId] = next
  listener?.({ workspaceId, mediaPath, transcriptPath })
})
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
const local = () => useAppStore.getState().workspaces.find(w => w.id === WS)?.mediaTranscripts ?? {}

beforeEach(() => {
  resetTranscriptChoiceSync()
  shared = {}
  listener = null
  set.mockClear()
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    mediaTranscriptChoiceSet: set,
    mediaTranscriptChoicesGet: vi.fn(async (workspaceId: string) => ({ ...(shared[workspaceId] ?? {}) })),
    onMediaTranscriptChoiceChanged: (cb: typeof listener) => { listener = cb; return () => { listener = null } },
  }
  useAppStore.setState({ workspaces: [] })
})

function addWorkspace(): void {
  useAppStore.setState(state => ({ workspaces: [...state.workspaces, { id: WS, name: 'ws', rootPath: '/ws', panels: {} } as never] }))
}

test('T-U-059 a dock window opened later takes the choices main holds', async () => {
  shared[WS] = { '/ws/rec/call.mp4': '/ws/rec/notes.vtt' }
  startTranscriptChoiceSync()
  addWorkspace()
  await flush()
  expect(local()).toStrictEqual({ '/ws/rec/call.mp4': '/ws/rec/notes.vtt' })
  expect(set).not.toHaveBeenCalled()
})

test('T-U-059 the main window\'s restored choices, and a choice made here, reach main; a change from another window lands here', async () => {
  startTranscriptChoiceSync()
  addWorkspace()
  await flush()
  // Session restore loads workspace.json into this window's store.
  useAppStore.getState().hydrateMediaTranscripts(WS, { '/ws/rec/a.mp4': '/ws/rec/a.vtt' })
  await flush()
  expect(shared[WS]).toStrictEqual({ '/ws/rec/a.mp4': '/ws/rec/a.vtt' })
  useAppStore.getState().setMediaTranscript(WS, '/ws/rec/b.mp4', '/ws/rec/b.srt')
  useAppStore.getState().setMediaTranscript(WS, '/ws/rec/a.mp4', null)
  await flush()
  expect(shared[WS]).toStrictEqual({ '/ws/rec/b.mp4': '/ws/rec/b.srt' })
  set.mockClear()
  // Another window chose a transcript: main tells this one, which does not echo it.
  shared[WS] = { ...shared[WS], '/ws/rec/c.mp4': '/ws/rec/c.vtt' }
  listener!({ workspaceId: WS, mediaPath: '/ws/rec/c.mp4', transcriptPath: '/ws/rec/c.vtt' })
  await flush()
  expect(local()).toStrictEqual({ '/ws/rec/b.mp4': '/ws/rec/b.srt', '/ws/rec/c.mp4': '/ws/rec/c.vtt' })
  expect(set).not.toHaveBeenCalled()
})

test('T-U-059 a window holding a choice main lacks sends it when it joins; main\'s choice wins a conflict', async () => {
  shared[WS] = { '/ws/rec/a.mp4': '/ws/rec/main.vtt' }
  addWorkspace()
  useAppStore.getState().hydrateMediaTranscripts(WS, { '/ws/rec/a.mp4': '/ws/rec/mine.vtt', '/ws/rec/b.mp4': '/ws/rec/b.vtt' })
  startTranscriptChoiceSync()
  await flush()
  expect(local()).toStrictEqual({ '/ws/rec/a.mp4': '/ws/rec/main.vtt', '/ws/rec/b.mp4': '/ws/rec/b.vtt' })
  expect(shared[WS]).toStrictEqual({ '/ws/rec/a.mp4': '/ws/rec/main.vtt', '/ws/rec/b.mp4': '/ws/rec/b.vtt' })
})
