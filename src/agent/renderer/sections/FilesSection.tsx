// Build Spec C-16 / C-19 — the Files section (REQ-034). One row per file the
// agent read or changed: name, then folder, then its markers. A click opens it
// on the canvas next to the agent; right-click or ⋯ opens Cate's native menu.

import { useState } from 'react'
import { DotsThree, File } from '@phosphor-icons/react'
import type { FileEntry, FileMarker } from '../../../shared/agentOverview'
import type { NativeContextMenuItem } from '../../../shared/electron-api'
import { useAppStore } from '../../../renderer/stores/appStore'
import { Tooltip } from '../../../renderer/ui/Tooltip'
import { FOCUS_RING } from '../header/focusRing'
import { useAgentOverview } from '../header/agentHeaderHooks'
import { AccessMarker, MARKER_LETTER } from './AccessMarker'
import { ExpandedRecord, fileRecord } from './ExpandedRecord'
import { Section } from './Section'
import { fileClickAction, openFile, openPanelForFile, performAction } from './navigation'
import { FIXED_STYLE, FOLDER_STYLE, NAME_START_STYLE, fileDisplayParts, splitForMiddleTruncation } from './truncate'
import { t as translate, type AppKey } from '../../../shared/i18n'
import { useT } from '../../../renderer/i18n'

/** The native menu of a file or skill row, worded when it is opened. */
export function fileMenu(): NativeContextMenuItem[] {
  return [
    { id: 'open-on-canvas', label: translate('overview:sections.files.menu.openOnCanvas') },
    { id: 'open-as-tab', label: translate('overview:sections.files.menu.openAsTab') },
  ]
}

const SUMMARY_KEYS: Record<FileMarker, AppKey> = { read: 'overview:sections.files.summary.read', write: 'overview:sections.files.summary.write', edit: 'overview:sections.files.summary.edit', deleted: 'overview:sections.files.summary.deleted' }

/** REQ-032 AC5: counts per marker in the order read, write, edit, deleted, omitting zeros. */
export function filesSummary(files: readonly FileEntry[]): string {
  const order: FileMarker[] = ['read', 'write', 'edit', 'deleted']
  return order.map(marker => [marker, files.filter(file => file.marker === marker).length] as const)
    .filter(([, count]) => count > 0).map(([marker, count]) => translate(SUMMARY_KEYS[marker], { amount: count })).join(' · ')
}

export function FilesSection({ actorId, workspaceId, showAgentName = false, additional=[] }: { additional?: FileEntry[]; actorId: string; workspaceId: string; showAgentName?: boolean }) {
  const t = useT()
  const overview = useAgentOverview(workspaceId, actorId)
  const rootPath = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? '')
  const [expanded, setExpanded] = useState<string[]>([])
  const direct = overview?.actor.host === 'pi' ? overview.files : []
  const files = [...direct,...additional.filter(item=>!direct.some(row=>row.path===item.path))]
  const agentPanelId = overview?.actor.panelId
  return (
    <Section kind="files" title={t('overview:sections.files.title')} count={files.length} agentName={showAgentName ? overview?.actor.name : undefined}
      summary={files.length ? filesSummary(files) : undefined}>
      {files.map(entry => {
        const open = expanded.includes(entry.path)
        const toggle = () => setExpanded(current => current.includes(entry.path) ? current.filter(path => path !== entry.path) : [...current, entry.path])
        const activate = () => {
          const action = fileClickAction(entry, openPanelForFile(workspaceId, entry.path))
          if (action.kind === 'record') toggle()
          else void performAction(action, { workspaceId, rootPath, agentPanelId })
        }
        const menu = async () => {
          const choice = await window.electronAPI.showContextMenu(fileMenu())
          if (choice === 'open-on-canvas') activate()
          else if (choice === 'open-as-tab') {
            if (fileClickAction(entry).kind === 'record') { if (!open) toggle() }
            else void openFile(workspaceId, entry.path, agentPanelId, true)
          }
        }
        return (
          <div key={entry.path} data-file-row={entry.path} data-testid={entry.path == null ? undefined : 'file-row'}>
            <FileRow entry={entry} rootPath={rootPath} expanded={open} onActivate={activate} onMenu={menu} />
            {open && <ExpandedRecord record={fileRecord(entry)} />}
          </div>
        )
      })}
    </Section>
  )
}

function FileRow({ entry, rootPath, expanded, onActivate, onMenu }: {
  entry: FileEntry
  rootPath: string
  expanded: boolean
  onActivate: () => void
  onMenu: () => void
}) {
  const t = useT()
  const { name, folder } = fileDisplayParts(entry.path, rootPath)
  const { start, end } = splitForMiddleTruncation(name)
  const deleted = entry.marker === 'deleted' || entry.writeDeleted
  const markers = entry.writeDeleted ? ['W', 'D'] as const : [MARKER_LETTER[entry.marker]]
  const liveLetter = entry.live ? MARKER_LETTER[entry.live] : undefined
  const renamedFrom = entry.renamedFrom ? fileDisplayParts(entry.renamedFrom, rootPath).display : undefined
  return (
    <>
      <div
        role="button"
        data-testid={`file-action-${entry.path}`}
        tabIndex={0}
        aria-expanded={deleted ? expanded : undefined}
        data-live={entry.live ? 'true' : undefined}
        onClick={onActivate}
        onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onMenu() }}
        onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onActivate() } }}
        className={`pi-row relative flex min-w-0 cursor-pointer items-center ${FOCUS_RING}`}
        style={{ gap: 8, fontSize: 12 }}
      >
        {entry.live && <span data-live-bar style={{ position: 'absolute', left: 0, width: 2, borderRadius: 2, background: 'var(--text-primary)' }} />}
        <File size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        <Tooltip label={entry.path}>
          <span data-file-label className="flex min-w-0 flex-1 items-baseline overflow-hidden">
            <span data-file-name className="flex min-w-0" style={{ flex: '0 1 auto', color: deleted ? 'var(--text-muted)' : 'var(--text-primary)', textDecoration: deleted ? 'line-through' : undefined }}>
              <span data-name-start data-testid="name-start" style={NAME_START_STYLE}>{start}</span>
              {end && <span data-name-end data-testid="name-end" style={FIXED_STYLE}>{end}</span>}
            </span>
            {folder && <span data-file-folder style={{ ...FOLDER_STYLE, marginLeft: 4, fontSize: 10.5, color: 'var(--text-muted)' }} data-testid="file-folder">{folder}/</span>}
          </span>
        </Tooltip>
        <button type="button" aria-label={t('overview:sections.files.more')} data-file-more className={`pi-row-hover flex-shrink-0 items-center justify-center ${FOCUS_RING}`}
          onClick={event => { event.stopPropagation(); onMenu() }}
          style={{ width: 22, height: 22, borderRadius: 6, border: '1px solid var(--border-strong)', background: 'var(--surface-3)', color: 'var(--text-primary)' }} data-testid="file-more">
          <DotsThree size={12} />
        </button>
        <span className="flex flex-shrink-0 items-center" style={{ gap: 3, paddingLeft: 6 }}>
          {liveLetter && !markers.includes(liveLetter as never) && <AccessMarker letter={liveLetter} live />}
          {markers.map(letter => <AccessMarker key={letter} letter={letter} live={liveLetter === letter} />)}
        </span>
      </div>
      {renamedFrom && <div data-renamed-from style={{ padding: '0 8px 4px 30px', marginTop: -3, fontSize: 10.5, color: 'var(--text-muted)' }}>{t('overview:sections.files.renamedFrom', { path: renamedFrom })}</div>}
    </>
  )
}
