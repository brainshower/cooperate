import { Tooltip } from '../../renderer/ui/Tooltip'
import { createContext, useContext, useState, type MouseEvent, type ReactNode } from 'react'
import ContextMenu from '../../renderer/shared/ContextMenu'
import { BookOpen, CaretRight, ChatCircle, FileText, FileVideo, Globe, Image, Kanban, Lock, MagnifyingGlass, PresentationChart, Sparkle, Terminal, TreeStructure, Users, WarningCircle, Wrench } from '@phosphor-icons/react'
import type { ActivityFamily } from '../../shared/activityRowTypes'
import { useT } from '../../renderer/i18n'

export const activityIcons = { file: FileText, skill: BookOpen, command: Terminal, search: MagnifyingGlass, terminal: Terminal, browser: Globe, board: Kanban, map: TreeStructure, artifact: PresentationChart, media: FileVideo, frames: Image, agents: Users, lock: Lock, question: ChatCircle, thinking: Sparkle, error: WarningCircle, other: Wrench }
export interface ActivityRowProps {
  family: ActivityFamily
  groupHeader?: boolean
  verb: string
  subject?: ReactNode
  meta?: ReactNode
  folder?: string
  path?: string
  secondary?: string
  monospace?: boolean
  sweep?: boolean
  running?: boolean
  failed?: boolean
  expanded?: boolean
  unavailable?: string
  onNavigate?: () => void
  onToggle?: () => void
  subjectInteractive?: boolean
  /** The tool's raw output, offered on right-click when the row has no detail. */
  raw?: string
  /** An icon other than the family's, where one row of a family reads a different thing (a transcript row reads a text file). */
  iconFamily?: keyof typeof activityIcons
  icon?: ReactNode
}

/** How many times in a row this row's call failed the same way (Work runs fold the repeats into it). */
export const RepeatCountContext = createContext(1)

/** One shared layout. Names navigate; the chevron always controls chat detail. */
export function ActivityRow({ family, groupHeader, verb, subject, meta, folder, path, secondary, monospace, sweep, running, failed, expanded, unavailable, onNavigate, onToggle, subjectInteractive, raw, iconFamily, icon }: ActivityRowProps) {
  const t = useT()
  const repeats = useContext(RepeatCountContext)
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const Icon = activityIcons[iconFamily ?? family]
  const title = unavailable || (onNavigate ? path ? t('chat:activity.row.openFileTitle', { path }) : t('chat:activity.row.showOnCanvas') : path)
  const subjectClass = `activity-subject${monospace ? ' font-mono' : ''}${family === 'file' || family === 'skill' ? ' activity-filename' : ''}`
  const activate = onNavigate ?? (!unavailable && !subjectInteractive ? onToggle : undefined)
  // A click anywhere on the row's empty space toggles its details, like a
  // Work run's header. Buttons and links inside keep their own action, and a
  // click that ends a text selection does nothing.
  const toggleFromRow = onToggle ? (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button, a, [role="menuitem"]')) return
    if (window.getSelection()?.toString()) return
    onToggle()
  } : undefined
  return <><div className={`activity-row${onToggle ? ' activity-row-toggle' : ''}`} data-testid={groupHeader ? 'file-activity-group-header' : `activity-family-${family}`} data-activity-family={family} data-activity-failed={failed || undefined} data-activity-running={running || undefined}
    onClick={toggleFromRow}
    onContextMenu={path || raw ? event => { event.preventDefault(); event.stopPropagation(); setMenu({ x: event.clientX, y: event.clientY }) } : undefined}>
    {icon ?? <Icon className="activity-icon" size={14} aria-hidden="true" />}
    <div className="activity-content">
      <span data-testid="activity-text" className={`activity-text${sweep && !failed ? ' cate-notif-pulse' : ''}`}>
        <span className="activity-verb" data-testid="activity-verb">{verb}</span>
        {subject != null && (activate
          ? <Tooltip label={title}><button type="button" className={subjectClass} data-activity-subject  onClick={activate} data-testid="activity-subject">{subject}</button></Tooltip>
          : <span className={subjectClass} data-activity-subject title={title} data-testid="activity-subject-text">{subject}</span>)}
      </span>
      {(folder || secondary) && <span className={`activity-path${secondary ? ' activity-secondary' : ' font-mono'}`} data-activity-path title={path} data-testid="activity-path"><bdi>{secondary || folder}</bdi></span>}
    </div>
    {repeats > 1 && <span className="activity-repeat" data-activity-repeat title={t('chat:activity.row.repeatTitle', { count: repeats })}>{t('chat:activity.row.repeat', { count: repeats })}</span>}
    {meta != null && <span className="activity-meta" data-activity-meta data-testid="activity-meta">{meta}</span>}
    {onToggle ? <button type="button" className="activity-chevron" aria-label={expanded ? t('chat:activity.row.collapse') : t('chat:activity.row.expand')} aria-expanded={!!expanded} onClick={onToggle}>
      <CaretRight size={10} style={expanded ? { transform: 'rotate(90deg)' } : undefined} aria-hidden="true" />
    </button> : <span className="activity-chevron" aria-hidden="true" />}
  </div>
    {menu && (path || raw) && <ContextMenu {...menu} label={t('chat:activity.row.fileMenu')} onClose={() => setMenu(undefined)}>
      {path && <button type="button" role="menuitem" autoFocus onClick={() => { void navigator.clipboard.writeText(path); setMenu(undefined) }}>{t('chat:activity.row.copyPath')}</button>}
      {raw && <button type="button" role="menuitem" autoFocus={!path} data-copy-raw onClick={() => { void navigator.clipboard?.writeText(raw).catch(() => {}); setMenu(undefined) }}>{t('chat:activity.canvas.copyRaw')}</button>}
    </ContextMenu>}
  </>
}
