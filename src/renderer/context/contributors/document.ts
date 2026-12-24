import { t } from '../../../shared/i18n'
// =============================================================================
// document contributor — file → page for a PDF, file → selection for DOCX
// (REQ-016). The current page — and the type the panel is actually rendering
// — come from DocumentPanel's registered reader (one per rendered type), which
// wins over a missing or stale `documentType` on the panel record (GAP-015); a
// PDF still loading reports page 1. DOCX selections come from rendered HTML.
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { documentPageReaders, mediaMomentReaders, type DocumentPageRead, type MediaMomentRead } from '../readers'
import { cueAt } from '../../../shared/media/transcript'
import { formatMediaTime } from '../../../shared/media/time'
import { defineContributor, rangeWithin, selectedText } from './contributor'
import { fileLevel } from './editor'

/** Video Support REQ-029: the moment under a media file — the time, whether it
 *  is playing, and exactly where it falls in the transcript (the current cue
 *  only, with its line). No image and no other cue. */
export function momentLevel(read: MediaMomentRead): ContextLevel {
  const timeLabel = formatMediaTime(read.time, read.duration ?? read.time)
  const transcript = read.transcript
  const cue = transcript ? cueAt(transcript.cues, read.time) : null
  return {
    kind: 'moment',
    id: null,
    label: timeLabel,
    detail: {
      truncated: false,
      ...(cue ? { text: cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text } : {}),
      media: read.media,
      time: read.time,
      timeLabel,
      playing: read.playing,
      ...(read.duration !== null ? { duration: read.duration } : {}),
      transcript: transcript ? {
        path: transcript.relativePath,
        format: transcript.format,
        ...(cue && cue.line !== undefined ? { line: cue.line } : {}),
        ...(cue ? { cueIndex: cue.index, cueStart: cue.start } : {}),
        chosen: transcript.chosen,
      } : null,
      ...(transcript ? {} : { transcriptStatus: read.transcriptStatus ?? 'none' }),
    },
  }
}

export function contributeDocument(
  filePath: string | undefined,
  title: string,
  documentType: 'pdf' | 'docx' | 'image' | 'video' | 'audio' | undefined,
  page: number | undefined,
  read?: DocumentPageRead,
  selection: Selection | null = null,
  panelElement: Element | null = null,
  moment?: MediaMomentRead,
): ContextContribution {
  const file = fileLevel(filePath ?? null, title)
  const rendered = read?.documentType ?? documentType
  if (rendered === 'video' || rendered === 'audio') {
    // The reader is missing while the player is not mounted: the file alone.
    return { levels: moment ? [file, momentLevel(moment)] : [{ ...file, detail: { truncated: false } }] }
  }
  if (rendered !== 'pdf') {
    const content = rendered === 'docx' ? panelElement?.querySelector('.docx-content') ?? null : null
    const text = rangeWithin(selection, content) ? selectedText(selection) : ''
    if (text) return { levels: [file, {
      kind: 'selection', id: null, label: t('context:documentCapture.renderedSelection'), range: null,
      rangeUnavailable: 'Word document: no source range', detail: { truncated: false, text },
    }] }
    return { levels: [{ ...file, detail: { truncated: false } }] }
  }
  const current = Number.isInteger(page) && page! >= 1 ? page! : 1
  const leaf: ContextLevel = { kind: 'page', id: null, label: `p. ${current}`, detail: { truncated: false, page: current } }
  return { levels: [file, leaf] }
}

export const documentContributor = defineContributor({
  kind: 'file',
  fallbackId: (panel) => panel.filePath ?? null,
  identity: (panel) => fileLevel(panel.filePath ?? null, panel.title),
  deepen: (panel, ctx) => {
    const read = documentPageReaders.read(panel.id)
    return contributeDocument(panel.filePath, panel.title, panel.documentType, read?.page, read, ctx.selection, ctx.panelElement, mediaMomentReaders.read(panel.id))
  },
})
