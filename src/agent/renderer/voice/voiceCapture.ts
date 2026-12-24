// The capture a voice key takes at key-down (REQ-023 c1, INV-05).
//
// `capture()` reads the selection and the focused panel synchronously, before
// its first await, so calling this first thing in the key handler reads what
// the user had selected before the sidebar opens or anything is drawn.
import { capture, type CaptureReads } from '../../../renderer/context/capture'
import { liveReads } from '../../../renderer/context/liveReads'
import { focusOf, type CaptureRecord, type ContextEnvelope } from '../../../shared/contextCapture'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useVoiceModeStore } from './voiceStore'

export interface VoiceCapture {
  /** Resolves once enrichment is in; the synchronous read is already done. */
  ready: Promise<CaptureRecord | null>
}

export function takeVoiceCapture(reads: CaptureReads = liveReads()): VoiceCapture {
  let ready: Promise<CaptureRecord | null>
  // A capture never blocks a recording: a failed read is "nothing selected".
  try { ready = capture('voice', reads).catch(() => null) } catch { ready = Promise.resolve(null) }
  return { ready }
}

/** Whether the capture names something the user selected or focused. A capture
 *  that ends at the workspace, or at a canvas with no panel focused on it, is
 *  "nothing selected": it is logged, and no pill or chip is shown (REQ-023 c4). */
export function hasSelection(envelope: ContextEnvelope | null | undefined): envelope is ContextEnvelope {
  if (!envelope || envelope.path.length < 2) return false
  const kind = focusOf(envelope).kind
  return kind !== 'workspace' && kind !== 'canvas'
}

export function captureForVoiceComposer(): void {
  const wsId = useAppStore.getState().selectedWorkspaceId
  if (!wsId) return
  const ready = takeVoiceCapture().ready.then(record => {
    const envelope = record?.envelope
    return envelope?.path[0]?.id === wsId && hasSelection(envelope) ? envelope : null
  })
  useVoiceModeStore.setState({ composerCapture: { wsId, ready, envelope: null } })
  void ready.then(envelope => {
    useVoiceModeStore.setState(state => state.composerCapture?.ready === ready
      ? { composerCapture: envelope ? { wsId, ready, envelope } : null }
      : state)
  })
}

export async function takeVoiceComposerContext(wsId: string): Promise<ContextEnvelope | null> {
  const capture = useVoiceModeStore.getState().composerCapture
  if (capture?.wsId !== wsId) return null
  const envelope = await capture.ready
  if (useVoiceModeStore.getState().composerCapture?.ready !== capture.ready) return null
  useVoiceModeStore.setState({ composerCapture: null })
  return envelope
}
