// =============================================================================
// One row of the chooser's list (Build Spec C-31, C-33, C-35): a workspace, its
// canvas only when it has more than one, a server marker only on a server.
// The row takes the click and Space; its canvas name and … open their menus.
// An open row isn't ticked: the click goes to the window that has it (REQ-026 AC5).
// =============================================================================

import { forwardRef, useRef, useState } from 'react'
import { CaretDown, DotsThree, HardDrives } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { WorkspaceBadge } from '../nav/WorkspaceBadge'
import { ChooserMenu } from './ChooserMenu'
import { canvasName, type ChooserRowModel } from './chooserModel'

export const ChooserRow = forwardRef<HTMLDivElement, {
  row: ChooserRowModel
  ticked: boolean
  disabled: boolean
  focused: boolean
  canvas: string | undefined
  color?: string
  onToggle: () => void
  /** An open row: go to it, in the window that has it. */
  onGoTo: () => void
  onFocus: () => void
  onCanvas: (canvas: string) => void
  onRemove: () => void
}>(function ChooserRow({ row, ticked, disabled, focused, canvas, color, onToggle, onGoTo, onFocus, onCanvas, onRemove }, ref) {
  const t = useT()
  const [menu, setMenu] = useState<'canvas' | 'more' | null>(null)
  const canvasRef = useRef<HTMLButtonElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const shownCanvas = row.canvases.length > 1 ? canvasName(row, canvas) : undefined
  const menuOpen = menu !== null

  return (
    <div
      ref={ref}
      role="option"
      data-chooser-row data-testid="chooser-row"
      data-row-kind={row.kind}
      data-row-key={row.key}
      {...(row.open ? { 'data-chooser-row-open': '' } : {})}
      aria-selected={focused}
      aria-checked={row.open ? undefined : ticked}
      aria-disabled={!row.open && disabled && !ticked ? true : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={onFocus}
      onClick={() => { if (row.open) onGoTo(); else onToggle() }}
      className={`group flex h-[38px] items-center gap-[12px] rounded-[7px] px-[10px] py-[9px] outline-none ${
        menuOpen ? 'bg-surface-2' : !row.open && disabled && !ticked ? '' : 'hover:bg-surface-2'
      } focus-visible:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--border-focus)]`}
    >
      {row.open ? (
        <span aria-hidden className="h-[18px] w-[18px] flex-none" />
      ) : (
        <input
          type="checkbox"
          aria-hidden
          tabIndex={-1}
          readOnly
          className="settings-checkbox pointer-events-none disabled:opacity-40"
          checked={ticked}
          disabled={disabled && !ticked}
        />
      )}
      <WorkspaceBadge name={row.name} color={color} size={20} />
      {/* Name, server and canvas: in line on a desktop; at phone width the canvas goes under the name (C-50). */}
      <span data-chooser-row-text className="contents">
      <span data-chooser-row-name className={`min-w-0 truncate text-[14px] leading-[20px] ${row.open ? 'text-muted' : 'text-primary'}`}>{row.name}</span>
      {row.server && (
        <span className="inline-flex flex-none items-center gap-[5px] text-[13px] leading-[20px] text-muted" data-chooser-server-marker>
          <HardDrives size={12} />
          {row.server}
        </span>
      )}
      {shownCanvas && (row.open ? (
        <span data-chooser-canvas-shown className="min-w-0 truncate text-[14px] italic leading-[20px] text-muted">· {shownCanvas}</span>
      ) : (
        <button
          ref={canvasRef}
          type="button"
          tabIndex={-1}
          data-chooser-canvas data-testid="chooser-canvas"
          aria-haspopup="menu"
          aria-expanded={menu === 'canvas'}
          onClick={event => { event.stopPropagation(); setMenu(menu === 'canvas' ? null : 'canvas') }}
          className={menu === 'canvas'
            ? 'inline-flex h-6 min-w-0 items-center gap-[6px] rounded-[6px] border border-strong px-2 py-px text-[13px] not-italic leading-[20px] text-secondary'
            : 'min-w-0 truncate text-left text-[14px] italic leading-[20px] text-muted hover:text-secondary'}
        >
          <span className="min-w-0 truncate">{menu === 'canvas' ? shownCanvas : `· ${shownCanvas}`}</span>
          {menu === 'canvas' && <CaretDown size={10} className="flex-none text-muted" />}
        </button>
      ))}
      </span>
      {row.open ? (
        <span className="ml-auto flex-none text-[12.5px] leading-[20px] text-muted">{t('workspace:chooser.openMark')}{row.viewCount ? ` (${row.viewCount})` : ''} · {row.openHere ? t('common:windowSwitcher.here') : t('common:windowSwitcher.elsewhere')}</span>
      ) : (
        <button
          ref={moreRef}
          type="button"
          tabIndex={-1}
          data-chooser-row-more data-testid="chooser-row-more"
          aria-label={t('workspace:chooser.more', { workspace: row.name })}
          aria-haspopup="menu"
          onClick={event => { event.stopPropagation(); setMenu(menu === 'more' ? null : 'more') }}
          className={`ml-auto h-4 w-4 flex-none items-center justify-center text-muted ${menu === 'more' ? 'inline-flex' : 'hidden group-hover:inline-flex group-focus-within:inline-flex'}`}
        >
          <DotsThree size={16} weight="bold" />
        </button>
      )}
      {menu === 'canvas' && canvasRef.current && (
        <ChooserMenu
          use="canvas"
          anchor={canvasRef.current}
          width={212}
          offset={5}
          onClose={() => setMenu(null)}
          items={row.canvases.map(item => ({
            key: item.id ?? item.name,
            label: item.name,
            current: canvasName(row, canvas) === item.name,
            onChoose: () => onCanvas(item.id ?? item.name),
          }))}
        />
      )}
      {menu === 'more' && moreRef.current && (
        <ChooserMenu
          use="row-more"
          anchor={moreRef.current}
          width={202}
          align="right"
          offset={7}
          onClose={() => setMenu(null)}
          items={[{ key: 'remove', label: t('workspace:chooser.removeFromList'), onChoose: onRemove }]}
        />
      )}
    </div>
  )
})
