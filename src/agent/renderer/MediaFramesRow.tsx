// Video Support — the agent's frames in the chat (Requirements REQ-025, Build
// Spec C-15): the shipped activity row ("Captured N frames · <media>"), and
// under it one clickable thumbnail per frame. The subject opens the media at
// the first frame's time; a thumbnail opens that PNG. No paths and no
// transcript text are shown.
import { useMemo } from 'react'
import type { ToolMessage } from './codingStore'
import { ActivityRow } from './ActivityRow'
import { ToolCard } from './ChatToolCard'
import { openActivityFile, useActivityContext } from './activityNavigation'
import { FrameThumbnail } from './FrameThumbnail'
import { activityResult } from '../../shared/agentActivity'
import { useT } from '../../renderer/i18n'

interface FrameEntry { time: number; timeLabel: string; path: string }

/** The tool's JSON part, from a result that may also hold image placeholders. */
export function parseFrameResult(result: string | undefined): { frames: FrameEntry[]; path?: string } {
  const direct = activityResult(result)
  const pick = (value: Record<string, unknown>) => Array.isArray(value.frames)
    ? (value.frames as unknown[]).filter((f): f is FrameEntry => !!f && typeof f === 'object' && typeof (f as FrameEntry).path === 'string' && typeof (f as FrameEntry).time === 'number')
    : null
  const withPath = (value: Record<string, unknown>, frames: FrameEntry[]) => typeof value.path === 'string' && value.path ? { frames, path: value.path } : { frames }
  const found = pick(direct)
  if (found) return withPath(direct, found)
  for (const line of (result ?? '').split('\n').reverse()) {
    const value = line.trim().startsWith('{') ? activityResult(line.trim()) : null
    const parsed = value ? pick(value) : null
    if (value && parsed) return withPath(value, parsed)
  }
  return { frames: [] }
}

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

export function MediaFramesRow({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const args = activityResult(msg.args)
  const { frames, path: resultPath } = useMemo(() => parseFrameResult(msg.result), [msg.result])
  const running = msg.status === 'running'
  if (msg.status === 'error' || !context) return <ToolCard msg={msg} shimmer={shimmer} />
  // The result names the media even for a panelId call (REQ-025 AC1).
  const mediaPath = resultPath ?? (typeof args.path === 'string' ? args.path : '')
  const subject = mediaPath ? baseName(mediaPath) : t('chat:activity.subject.media')
  // Main finds the player in whichever window holds it.
  const openMedia = mediaPath && frames.length
    ? () => { void window.electronAPI.mediaShowAt(context.workspaceId, mediaPath, frames[0].time) }
    : undefined
  return (
    <div data-media-frames-row>
      <ActivityRow
        family="frames"
        verb={running ? t('chat:activity.verb.captureFrames.running') : t('chat:activity.verb.captureFrames.doneCount', { count: frames.length })}
        subject={subject}
        onNavigate={openMedia}
        running={running}
        sweep={running && shimmer}
      />
      {!running && frames.length > 0 && (
        <div data-frame-strip className="flex flex-wrap gap-[6px]" style={{ marginLeft: 21, marginTop: 6 }}>
          {frames.map(frame => (
            <FrameThumbnail
              key={frame.path}
              source={{ path: frame.path, workspaceId: context.workspaceId }}
              width={104}
              aspect="16 / 9"
              timeLabel={frame.timeLabel}
              label={t('chat:activity.frameAt', { time: frame.timeLabel })}
              onOpen={() => { void openActivityFile(context, frame.path).catch(() => undefined) }}
            />
          ))}
        </div>
      )}
    </div>
  )
}
