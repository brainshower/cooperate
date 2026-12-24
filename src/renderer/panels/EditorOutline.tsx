import { useLayoutEffect, useRef, useState } from 'react'
import DockResizeHandle from '../docking/DockResizeHandle'
import { useT } from '../i18n'
import { useAppStore } from '../stores/appStore'
import OutlinePanel from './OutlinePanel'

const MIN_WIDTH = 200

export function EditorOutline({ workspaceId, panelId, preferredWidth }: {
  workspaceId: string
  panelId: string
  preferredWidth?: number
}) {
  const t = useT()
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef({ width: 0, scale: 1 })
  const [available, setAvailable] = useState(0)

  // Measure the editor after the outer chat has taken its share. Keep the
  // divider measurable while collapsed so it cannot cause an oscillation.
  useLayoutEffect(() => {
    const container = handle.current!.parentElement!
    const divider = handle.current!
    const measure = () => setAvailable(container.clientWidth - divider.offsetWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const collapsed = available < 2 * MIN_WIDTH
  const max = Math.max(MIN_WIDTH, available - MIN_WIDTH)
  const clamp = (value: number) => Math.min(max, Math.max(MIN_WIDTH, value))
  const width = clamp(preferredWidth && Number.isFinite(preferredWidth) ? preferredWidth : available / 4)
  const resize = (value?: number) => useAppStore.getState().setEditorOutline(workspaceId, panelId, {
    outlineWidth: value === undefined ? undefined : clamp(value),
  })

  return (
    <>
      <div ref={handle} className={collapsed ? 'invisible absolute' : 'flex shrink-0'} aria-hidden={collapsed}>
        <DockResizeHandle variant="pane" direction="horizontal"
          onResizeStart={() => {
            const container = handle.current!.parentElement!
            drag.current = { width, scale: container.getBoundingClientRect().width / container.clientWidth || 1 }
          }}
          onResize={(_, delta) => resize(drag.current.width - delta / drag.current.scale)}
          onDoubleClick={() => resize()}
          keyboard={{ label: t('panels:outline.resize'), min: MIN_WIDTH, max, value: Math.round(width),
            onStep: direction => resize(width - direction * 16) }}
        />
      </div>
      <div className="h-full shrink-0" hidden={collapsed} style={{ width }}>
        <OutlinePanel panelId={panelId} workspaceId={workspaceId} sourceEditorPanelId={panelId} />
      </div>
    </>
  )
}
