// Video Support REQ-015 AC1–2: transcript choices are one map per workspace,
// shared by every window. Each window's app store holds a copy; main holds the
// shared one. A change in this window's copy (a choice, a cleared choice, or the
// session restore that loads workspace.json) is sent to main, and main tells
// every window. A window meeting a workspace for the first time takes main's
// choices and sends the ones only it has. The main window saves its copy.
import { useAppStore } from '../stores/appStore'

type Choices = Record<string, string>

/** Choices as this window last agreed them with main, per workspace. */
const synced = new Map<string, Choices>()
let applying = false
let started = false

const same = (a: Choices | undefined, b: Choices | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {})

function choicesOf(workspaceId: string): Choices {
  return useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.mediaTranscripts ?? {}
}

function apply(workspaceId: string, mediaPath: string, transcriptPath: string | null): void {
  applying = true
  try { useAppStore.getState().setMediaTranscript(workspaceId, mediaPath, transcriptPath) } finally { applying = false }
  synced.set(workspaceId, { ...choicesOf(workspaceId) })
}

/** Send every difference between this window's copy and what main last agreed. */
function sendChanges(workspaceId: string): void {
  const before = synced.get(workspaceId)
  if (!before) return
  const now = choicesOf(workspaceId)
  if (same(before, now)) return
  for (const mediaPath of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const next = now[mediaPath] ?? null
    if ((before[mediaPath] ?? null) !== next) void window.electronAPI.mediaTranscriptChoiceSet(workspaceId, mediaPath, next)
  }
  synced.set(workspaceId, { ...now })
}

async function join(workspaceId: string): Promise<void> {
  const shared = await window.electronAPI.mediaTranscriptChoicesGet(workspaceId).catch(() => ({} as Choices))
  const local = { ...choicesOf(workspaceId) }
  // Main's choices win; this window's copy then has them all.
  synced.set(workspaceId, { ...local, ...shared })
  applying = true
  try { for (const [mediaPath, transcriptPath] of Object.entries(shared)) useAppStore.getState().setMediaTranscript(workspaceId, mediaPath, transcriptPath) } finally { applying = false }
  // Choices only this window has go to main.
  for (const [mediaPath, transcriptPath] of Object.entries(local)) {
    if (!(mediaPath in shared)) void window.electronAPI.mediaTranscriptChoiceSet(workspaceId, mediaPath, transcriptPath)
  }
  sendChanges(workspaceId)
}

export function startTranscriptChoiceSync(): void {
  if (started || typeof window === 'undefined' || !window.electronAPI?.mediaTranscriptChoicesGet) return
  started = true
  window.electronAPI.onMediaTranscriptChoiceChanged(({ workspaceId, mediaPath, transcriptPath }) => {
    const agreed = synced.get(workspaceId)
    if (!agreed) return
    if ((choicesOf(workspaceId)[mediaPath] ?? null) !== transcriptPath) { apply(workspaceId, mediaPath, transcriptPath); return }
    // This window made the change: note that main agrees.
    const next = { ...agreed }
    if (transcriptPath) next[mediaPath] = transcriptPath
    else delete next[mediaPath]
    synced.set(workspaceId, next)
  })
  const joining = new Set<string>()
  const check = () => {
    for (const ws of useAppStore.getState().workspaces) {
      if (!synced.has(ws.id)) {
        if (!joining.has(ws.id)) { joining.add(ws.id); void join(ws.id).finally(() => joining.delete(ws.id)) }
      } else if (!applying) sendChanges(ws.id)
    }
  }
  useAppStore.subscribe(check)
  check()
}

/** Tests only. */
export function resetTranscriptChoiceSync(): void {
  synced.clear()
  applying = false
  started = false
}
