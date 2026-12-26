// The Navigator's Artifacts section (Build Spec C-12, C-13; REQ-025, REQ-026):
// every artifact in the workspace by label, nothing else per row. A click
// opens or focuses its viewer; right-click (or Shift-F10) opens the row menu;
// the header's sort button opens the "Sort by" menu. The row of the viewer in
// use shows selected, and an artifact whose folder is gone shows muted.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, SortAscending } from '@phosphor-icons/react'
import type { ArtifactSummary } from '../../shared/artifacts'
import { artifactSortForRoot, type ArtifactSort } from '../../shared/navSidebar'
import { nativeActorId } from '../../shared/nativeActorId'
import { useAppStore } from '../stores/appStore'
import { useChatsStore } from '../stores/chatsStore'
import { useActivePanelStore } from '../lib/activePanel'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { SidebarHeaderButton, SidebarSectionHeader } from '../sidebar/SidebarSectionHeader'
import ContextMenu from '../shared/ContextMenu'
import { openArtifact } from '../artifacts/openArtifact'
import { renameArtifact } from '../artifacts/artifactActions'
import { useDeleteConfirmation } from '../artifacts/DeleteArtifactDialog'
import { useT } from '../i18n'
import type { AppKey } from '../../shared/i18n'
import { artifactRowMenuItems, artifactTarget, runArtifactRowAction } from './artifactMenu'
import { sortArtifacts, withSortField } from './artifactSort'
import { moveRowFocus } from './rowFocus'
import { useRovingRows } from './useRovingRows'

/** A filed artifact's folder: the one it sits in, the workspace root shown as "/". */
export function artifactPlace(folder: string): string {
  const parent = folder.replace(/\/+$/, '').split('/').slice(0, -1).join('/')
  return parent || '/'
}
import { useNavStore } from './navStore'
import { keepOffered } from './WorkspaceFolderPicker'

const SORT_FIELDS: { by: ArtifactSort['by']; label: AppKey }[] = [
  { by: 'updated', label: 'workspace:sidebar.nav.artifacts.sortUpdated' },
  { by: 'created', label: 'workspace:sidebar.nav.artifacts.sortCreated' },
  { by: 'name', label: 'workspace:sidebar.nav.artifacts.sortName' },
]
/** The direction pair reads for what is sorted; the first of each is where that field starts. */
const DATE_DIRECTIONS: { dir: ArtifactSort['dir']; label: AppKey }[] = [
  { dir: 'desc', label: 'workspace:sidebar.nav.artifacts.newestFirst' }, { dir: 'asc', label: 'workspace:sidebar.nav.artifacts.oldestFirst' }]
const NAME_DIRECTIONS: { dir: ArtifactSort['dir']; label: AppKey }[] = [
  { dir: 'asc', label: 'workspace:sidebar.nav.artifacts.aToZ' }, { dir: 'desc', label: 'workspace:sidebar.nav.artifacts.zToA' }]

function RenameInput({ label, onDone }: { label: string; onDone: (label: string | null) => void }) {
  const t = useT()
  const [value, setValue] = useState(label)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const finish = (next: string | null) => { if (done.current) return; done.current = true; onDone(next) }
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  return <input ref={ref} data-artifact-rename aria-label={t('panels:artifact.rename.field')} value={value} maxLength={200}
    onChange={event => setValue(event.currentTarget.value)} onClick={event => event.stopPropagation()} onBlur={() => finish(value)}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Enter') { event.preventDefault(); finish(value) }
      if (event.key === 'Escape') { event.preventDefault(); finish(null) }
    }}
    className="min-w-0 flex-1 rounded-[5px] border border-strong bg-surface-0 px-[6px] py-px text-[13px] text-primary outline-none" />
}

/** The sort menu's check: 12px in a 14px slot that stays when unchecked. */
function CheckSlot({ on }: { on: boolean }) {
  return <span className="grid h-[14px] w-[14px] flex-none place-items-center">{on && <Check size={12} weight="bold" />}</span>
}

export function ArtifactList({ workspaceId, rootPath, artifacts }: { workspaceId: string; rootPath: string; artifacts: ArtifactSummary[] }) {
  const t = useT()
  const { doc: hostDoc, win: hostWin } = useHostWindow()
  const sort = useNavStore(state => artifactSortForRoot(state.nav, rootPath))
  const rows = useMemo(() => sortArtifacts(artifacts, sort), [artifacts, sort])
  const chats = useChatsStore(state => state.chatsByRoot[rootPath])
  const [renaming, setRenaming] = useState<string | null>(null)
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null)
  const { dialog: deleteDialog, confirmDelete } = useDeleteConfirmation()
  const listRef = useRef<HTMLDivElement>(null)
  const refocus = useRef(0)
  useEffect(() => () => cancelAnimationFrame(refocus.current), [])
  useRovingRows(listRef)
  // The artifact whose viewer is in use: its row shows selected (REQ-025.7).
  const activePanelId = useActivePanelStore(state => state.activePanelId)
  const selectedId = useAppStore(state => {
    const panel = activePanelId ? state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[activePanelId] : undefined
    return panel?.type === 'artifact' ? panel.artifactId : undefined
  })

  const open = (artifact: ArtifactSummary) => { void openArtifact(workspaceId, artifact.id).catch(error => console.error('Could not open the artifact', error)) }
  const showMenu = async (artifact: ArtifactSummary) => {
    if (!window.electronAPI) return
    const chat = artifact.creatorChat ? chats?.find(candidate => nativeActorId(workspaceId, candidate) === artifact.creatorChat) : undefined
    const action = await showHostContextMenu(hostWin, artifactRowMenuItems(artifact, chat ? chat.goal || chat.title : undefined, keepOffered(workspaceId)))
    await runArtifactRowAction(action, artifactTarget(workspaceId, artifact), { confirmDelete, beginRename: () => {
      // The last rename may still be about to focus its row, which would close this field.
      cancelAnimationFrame(refocus.current)
      setRenaming(artifact.id)
    } })
      .catch(error => console.error('Artifact menu action failed', error))
  }
  const renamed = (artifact: ArtifactSummary, label: string | null) => {
    setRenaming(null)
    // An empty label is refused: the old one stays (REQ-019.4).
    if (label !== null && label.trim()) void renameArtifact(artifactTarget(workspaceId, artifact), label)
    // Focus goes back to the row once the field is gone. Not after the list has
    // unmounted: a late frame would take focus from whatever came next.
    cancelAnimationFrame(refocus.current)
    refocus.current = requestAnimationFrame(() => hostDoc.querySelector<HTMLElement>(`[data-artifact-row="${artifact.id}"]`)?.focus())
  }
  const setSort = (next: ArtifactSort) => { useNavStore.getState().setArtifactSort(rootPath, next); setSortMenu(null) }
  const sortItem = (key: string, on: boolean, label: AppKey, next: ArtifactSort) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={on} data-artifact-sort-item={key} onClick={() => setSort(next)}
      style={{ justifyContent: 'flex-start', gap: 8 }}>
      <CheckSlot on={on} /><span>{t(label)}</span>
    </button>
  )

  return (
    <>
      <SidebarSectionHeader title={t('workspace:sidebar.nav.sections.artifacts')} actions={
        <SidebarHeaderButton title={t('workspace:sidebar.nav.artifacts.sort')} data-artifact-sort aria-haspopup="menu" aria-pressed={sortMenu ? true : undefined}
          className={sortMenu ? 'bg-hover text-primary' : ''}
          onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setSortMenu(sortMenu ? null : { x: rect.left, y: rect.bottom + 4 }) }}>
          <SortAscending size={14} />
        </SidebarHeaderButton>
      } />
      <div ref={listRef} data-nav-artifacts data-nav-rows className="flex flex-col gap-[2px] px-[8px] pb-[8px] pt-[2px]">
        {rows.map(artifact => (
          <div key={artifact.id} role="button" data-artifact-row={artifact.id} data-nav-row data-missing={artifact.missing ? 'true' : undefined}
            aria-current={selectedId === artifact.id ? 'true' : undefined}
            className={`flex min-h-[30px] w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-[7px] px-[10px] py-[6px] text-left text-[13px] leading-[1.3] focus:outline-none nav-row-focus ${selectedId === artifact.id ? 'bg-surface-3 nav-row-selected' : 'hover:bg-hover focus-visible:bg-hover'} ${artifact.missing ? 'text-muted' : 'text-primary'}`}
            onClick={() => { if (renaming !== artifact.id) open(artifact) }}
            onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void showMenu(artifact) }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter') { event.preventDefault(); open(artifact); return }
              if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') { event.preventDefault(); void showMenu(artifact); return }
              moveRowFocus(event)
            }}>
            {renaming === artifact.id
              ? <RenameInput label={artifact.label} onDone={label => renamed(artifact, label)} />
              : <>
                <span data-artifact-title className="min-w-0 flex-1 truncate">{artifact.label}</span>
                {/* Where it lives: its folder once filed, else Unfiled, as Files shows it. */}
                <span data-artifact-place className="max-w-[45%] shrink-0 truncate text-[12px] text-muted">
                  {artifact.kept ? artifactPlace(artifact.folder) : t('workspace:fileExplorer.unfiled.title')}
                </span>
              </>}
          </div>
        ))}
      </div>
      {sortMenu && (
        <ContextMenu x={sortMenu.x} y={sortMenu.y} label={t('workspace:sidebar.nav.artifacts.sortBy')} onClose={() => setSortMenu(null)}
          submenuHeader={<div data-artifact-sort-heading className="px-[10px] pb-[4px] pt-[6px] text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">{t('workspace:sidebar.nav.artifacts.sortBy')}</div>}>
          {SORT_FIELDS.map(field => sortItem(field.by, sort.by === field.by, field.label, withSortField(sort, field.by)))}
          <div className="my-[3px] h-px bg-[var(--border-subtle)]" role="separator" />
          {(sort.by === 'name' ? NAME_DIRECTIONS : DATE_DIRECTIONS).map(direction => sortItem(direction.dir, sort.dir === direction.dir, direction.label, { ...sort, dir: direction.dir }))}
        </ContextMenu>
      )}
      {deleteDialog}
    </>
  )
}
