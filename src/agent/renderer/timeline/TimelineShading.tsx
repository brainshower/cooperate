import { createContext, isValidElement, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ChatTimelineFile } from '../../../shared/timeline'

export const timelineColor = (index: number) => 'var(--timeline-' + (index % 6 + 1) + ')'

export function tint(index: number, active: boolean, part = false) {
  const color = timelineColor(index)
  const mix = (amount:number) => 'color-mix(in srgb, ' + color + ' ' + amount + '%, transparent)'
  return {
    backgroundColor: part ? mix(active ? 10 : 4) : active ? mix(16) : undefined,
    // Preserve the keyboard ring alongside the timeline stripe.
    boxShadow: (part ? '' : 'var(--tw-ring-shadow, 0 0 transparent), ') + 'inset 3px 0 0 ' + (active ? color : mix(75)),
  }
}

interface Selection {
  data?: ChatTimelineFile
  active: number
  onActive: (index: number) => void
}

export const TimelineContext = createContext<Selection>({ active: -1, onActive: () => {} })

// How far the shading reaches past the text: into the side gutter, short of the 8px scrollbar.
const overhang = 'min(20px, var(--reading-side, 28px) - 8px)'

export function TimelineShading({ data, active, onActive, children, turns }: Selection & { children: ReactNode[]; turns: number[] }) {
  const first = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const transcript = first.current?.closest<HTMLElement>('[data-pi-transcript]')
    if (!transcript) return
    const follow = () => {
      const top = transcript.getBoundingClientRect().top
      const parts = [...transcript.querySelectorAll<HTMLElement>('[data-timeline-part]')]
      const current = parts.findLast(part => part.getBoundingClientRect().top <= top + 1) ?? parts[0]
      if (current) onActive(Number(current.dataset.timelinePart))
    }
    transcript.addEventListener('scroll', follow)
    return () => transcript.removeEventListener('scroll', follow)
  }, [onActive, data, turns.length])
  if (!data?.entries.length) return <>{children}</>
  const groups: ReactNode[] = []
  let current = -1
  let replies: ReactNode[] | undefined
  for (const [i, row] of children.entries()) {
    const turn = turns[i]
    const part = turn > data.sentThrough ? -1 : data.entries.findLastIndex(entry => entry.start <= turn)
    if (part < 0) {
      current = -1
      groups.push(row)
      continue
    }
    // A prompt and its reply share a colour and one scroll target, but only
    // the reply spans the reading column. Keep adjacent reply rows together.
    const prompt = isValidElement<{ 'data-message-role'?: string }>(row) && row.props['data-message-role'] === 'user'
    const start = current !== part
    if (!start && !prompt && replies) {
      replies.push(row)
      continue
    }
    current = part
    replies = prompt ? undefined : [row]
    groups.push(
      <div key={data.entries[part].id + '-' + i}
        data-timeline-part={start ? part : undefined}
        ref={start && part === 0 ? first : undefined}
        data-testid={prompt ? 'timeline-prompt' : undefined}
        className={prompt ? 'timeline-prompt' : 'space-y-3'}
        style={{
          ...tint(part, active === part, true),
          borderRadius: 12,
          ...(prompt ? { margin: '0 0 10px auto' } : { margin: `0 calc(-1 * ${overhang}) 10px`, padding: `16px ${overhang} 6px` }),
        }}>
        {replies ?? row}
      </div>
    )
  }
  return <>{groups}</>
}
