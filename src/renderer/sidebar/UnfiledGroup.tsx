// =============================================================================
// Files' Unfiled group: the artifacts and extension items that are not in a
// workspace folder yet (they live under .cooperate/). Each is one entry, opened by a
// click like a file; drag one onto a folder, or right-click › Keep in
// workspace…, to file it. Nothing can be dropped here: a filed thing never
// comes back. In a git repo the header says these are not in git.
// =============================================================================

import React, { useLayoutEffect, useRef } from 'react'
import { CaretRight, Tray } from '@phosphor-icons/react'
import { useT } from '../i18n'
import type { Thing } from '../nav/workspaceThings'

export function UnfiledGroup({ things, open, inRepo, onToggle, children }: {
  things: Thing[]
  open: boolean
  /** The workspace is a git repo: the header says these are not in it. */
  inRepo: boolean
  onToggle: () => void
  /** The rows, one per thing (FileTreeNodes, so Show Contents works as in the tree). */
  children: React.ReactNode
}) {
  const t = useT()
  const group = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLDivElement>(null)
  const empty = things.length === 0
  useLayoutEffect(() => {
    const box = group.current
    const Observer = box?.ownerDocument.defaultView?.ResizeObserver
    if (!box || !Observer) return
    const observer = new Observer(() => box.toggleAttribute('data-short', box.clientHeight < 60))
    observer.observe(box)
    return () => observer.disconnect()
  }, [empty])
  useLayoutEffect(() => {
    const row = header.current
    if (row && !open && row.ownerDocument.activeElement === row) {
      row.scrollIntoView?.({ block: 'nearest' })
    }
  }, [open])
  if (empty) return null
  return (
    <div ref={group} data-unfiled data-testid="unfiled-group" className="shrink-0 max-h-[40%] min-h-0 overflow-y-auto border-b border-subtle pb-1">
      <div
        role="treeitem"
        ref={header}
        data-unfiled-header
        data-testid="unfiled-header"
        tabIndex={0}
        aria-level={1}
        aria-expanded={open}
        aria-selected={false}
        aria-label={inRepo ? t('workspace:fileExplorer.unfiled.notInGitLabel') : t('workspace:fileExplorer.unfiled.label')}
        className="h-7 flex items-center gap-1.5 px-2 text-sm text-primary cursor-pointer mx-1.5 my-0.5 rounded-lg hover:bg-hover"
        onClick={onToggle}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            onToggle()
          }
        }}
      >
        <CaretRight size={12} className="shrink-0 text-muted" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
        <Tray size={14} className="shrink-0 text-muted" />
        <span className="truncate min-w-0 font-medium">{t('workspace:fileExplorer.unfiled.title')}</span>
        {inRepo && <span data-unfiled-not-in-git className="shrink-0 text-xs text-muted">{t('workspace:fileExplorer.unfiled.notInGit')}</span>}
        <span data-unfiled-count className="ml-auto shrink-0 text-[11px] text-muted">{things.length}</span>
      </div>
      {open && <div role="group">{children}</div>}
    </div>
  )
}
