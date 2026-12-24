// PPTX Presentations REQ-017 AC3–AC6: the agent's rendered slides in the chat.
// The shipped one-line row ("Rendered N slides · <deck>"), and under it one
// clickable thumbnail per slide, labelled "Slide N". A thumbnail opens that
// PNG. No paths, script or log text are shown.
import { useMemo } from 'react'
import type { ToolMessage } from './codingStore'
import { ToolCard } from './ChatToolCard'
import { ToolActivityRow } from './ToolActivityRow'
import { openActivityFile, useActivityContext } from './activityNavigation'
import { FrameThumbnail } from './FrameThumbnail'
import { activityResult } from '../../shared/agentActivity'
import { activityPath } from '../../shared/activityPath'
import { useT } from '../../renderer/i18n'

export interface SlideEntry { slide: number; path: string }

/** The slides that were drawn, from the tool's JSON part (which follows the image parts). */
export function parseSlideImages(result: string | undefined): SlideEntry[] {
  const pick = (value: Record<string, unknown>): SlideEntry[] | null => Array.isArray(value.slides)
    ? (value.slides as unknown[]).map(item => (item ?? {}) as Record<string, unknown>)
      .filter(item => typeof item.slide === 'number' && typeof item.path === 'string' && !item.error)
      .map(item => ({ slide: item.slide as number, path: item.path as string }))
    : null
  const direct = pick(activityResult(result))
  if (direct) return direct
  for (const line of (result ?? '').split('\n').reverse()) {
    const value = line.trim().startsWith('{') ? activityResult(line.trim()) : null
    const parsed = value ? pick(value) : null
    if (parsed) return parsed
  }
  return []
}

export function SlideImagesRow({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const t = useT()
  const context = useActivityContext()
  const slides = useMemo(() => parseSlideImages(msg.result), [msg.result])
  if (msg.status === 'error' || !context) return <ToolCard msg={msg} shimmer={shimmer} />
  const done = msg.status !== 'running' && msg.status !== 'pending'
  return (
    <div data-slide-images-row>
      <ToolActivityRow msg={msg} shimmer={shimmer} />
      {done && slides.length > 0 && (
        <div data-slide-strip className="flex flex-wrap gap-[6px]" style={{ marginLeft: 21, marginTop: 6 }}>
          {slides.map(slide => {
            const fullPath = activityPath(slide.path, context.rootPath, context.home).fullPath
            const label = t('chat:activity.slideLabel', { n: slide.slide })
            return (
              <FrameThumbnail
                key={slide.path}
                source={{ path: fullPath, workspaceId: context.workspaceId }}
                width={104}
                aspect="16 / 9"
                timeLabel={label}
                label={label}
                onOpen={() => { void openActivityFile(context, fullPath).catch(() => undefined) }}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
