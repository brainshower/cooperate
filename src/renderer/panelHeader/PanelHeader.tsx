import { PanelZoomContext } from './PanelZoomContext'
import { scalePercent } from '../lib/scale'
import { useT } from '../i18n'
import { Tooltip } from '../ui/Tooltip'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
const NarrowHeader = createContext(false)
export const useNarrowHeader = () => useContext(NarrowHeader)
export function PanelHeader({ identity, view, find, settings, owner }: { identity: ReactNode; view?: ReactNode; find?: ReactNode; settings?: ReactNode; owner?: ReactNode }) {
  const { zoom, contentZoom = zoom, reset } = useContext(PanelZoomContext)
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setNarrow(entries[0].contentRect.width < 600))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return <NarrowHeader.Provider value={narrow}><header
    style={{ zoom: 1 / contentZoom }}
    ref={ref}
    data-panel-header
    data-testid="panel-header"
    data-narrow={narrow}
    className="group/panel-header description-row flex h-[35px] min-w-0 shrink-0 items-center gap-[9px] whitespace-nowrap border-b border-subtle bg-[var(--titlebar-bg)] px-[11px] text-[11.5px] text-primary"
  >
    {Object.entries({ identity, view, find, settings, owner }).map(([zone, content]) => content != null && content !== false ? <div key={zone} data-header-zone={zone} className={zone === 'identity' ? 'flex min-w-0 flex-1 items-center overflow-hidden' : 'inline-flex shrink-0 items-center gap-[9px]'}>{content}</div> : null)}
    {zoom !== 1 && <Tooltip label={t('settings:appearance.panelZoomReset')}><button
      type="button"
      data-panel-zoom
      aria-label={t('settings:appearance.panelZoomLabel', { percent: scalePercent(zoom) })}
      className="-ml-px shrink-0 rounded-[6px] border border-subtle bg-surface-3 px-[7px] py-1 font-mono text-[11.5px] font-semibold leading-none tabular-nums text-primary hover:bg-surface-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
      onClick={reset}
    >{scalePercent(zoom)}</button></Tooltip>}
  </header></NarrowHeader.Provider>
}
