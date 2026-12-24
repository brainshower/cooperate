import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { CaretDown, CaretRight, Check, Pause, Plus } from '@phosphor-icons/react'
import type { WorkspaceState } from '../../shared/types'
import { openChooserStep } from '../chooser/chooserStore'
import { useT } from '../i18n'
import { inThisWindow, ownsMainWorkspace } from '../lib/workspace/mainWorkspaceOwnership'
import { useHostWindow } from '../lib/hostWindow'
import { RuntimeDot } from '../sidebar/RuntimeDot'
import { workspaceTitle } from '../sidebar/workspaceSidebarData'
import { useAppStore, useWorkspaceList } from '../stores/appStore'
import { useAgentOverviews } from '../stores/agentOverviewStore'
import { usePause } from '../stores/pauseStore'
import { Tooltip } from '../ui/Tooltip'
import { WorkspaceBadge } from './WorkspaceBadge'
import { WorkspaceActionsMenu } from './WorkspaceActionsMenu'
import { moveRowFocus } from './rowFocus'

function RenameField({ workspace, onDone }: { workspace: WorkspaceState; onDone: (restoreFocus: boolean) => void }) {
  const t = useT()
  const [value, setValue] = useState(workspaceTitle(workspace))
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const finish = (save: boolean, restoreFocus: boolean) => {
    if (done.current) return
    done.current = true
    const name = value.trim()
    if (save && name && name !== workspaceTitle(workspace)) useAppStore.getState().renameWorkspace(workspace.id, name)
    onDone(restoreFocus)
  }
  return (
    <input ref={ref} data-testid="workspace-rename" aria-label={t('workspace:sidebar.nav.switcher.renameLabel')}
      value={value} onChange={event => setValue(event.currentTarget.value)} onBlur={() => finish(true, false)}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key !== 'Enter' && event.key !== 'Escape') return
        event.preventDefault()
        finish(event.key === 'Enter', true)
      }}
      className="min-w-0 flex-1 rounded-[5px] border border-strong bg-surface-0 px-[6px] py-px text-[13px] text-primary outline-none focus:border-[var(--border-focus)]"
    />
  )
}

function Activity({ id }: { id: string }) {
  const t = useT()
  const state = usePause(id)
  const working = useAgentOverviews(id).some(agent => agent.status === 'working' || agent.status === 'waiting-on-sub-agents')
  return <>
    {working && <span role="img" title={t('workspace:sidebar.nav.agentWorking')}
      aria-label={t('workspace:sidebar.nav.agentWorking')} className="h-[7px] w-[7px] flex-none rounded-full bg-[var(--status-working)]" />}
    {state.workspace && <Pause weight="fill" size={13} aria-label={t('workspace:sidebar.nav.workspacePaused')} />}
  </>
}

const preference = 'nav.workspaces.expanded'
const button = 'grid h-[26px] w-[26px] flex-none place-items-center rounded-[6px] text-secondary hover:bg-hover'
const headerClass = 'flex min-w-0 flex-1 items-center gap-[7px] rounded-[7px] px-[5px] py-[7px] text-[13px] font-semibold'
const rowClass = 'flex min-w-0 flex-1 items-center gap-[8px] px-[8px] py-[6px] text-left text-[13px]'
type MenuTarget = { id: string; trigger: HTMLButtonElement; anchor: DOMRect }

export function WindowWorkspaces({ workspace, navigator, hidden = false, corner }: {
  workspace?: WorkspaceState
  navigator: boolean
  hidden?: boolean
  corner?: ReactNode
}) {
  const t = useT()
  const { win } = useHostWindow()
  const section = useRef<HTMLElement>(null)
  const here = useWorkspaceList().filter(ws => ws.id === workspace?.id || inThisWindow(ws))
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // sessionStorage belongs to this window and survives sidebar remounts and reloads.
  const [choice, setChoice] = useState(() => window.sessionStorage.getItem(preference))
  const expanded = choice === null ? here.length > 1 : choice === 'true'
  const name = workspace ? workspaceTitle(workspace) : ''
  const label = t('workspace:sidebar.nav.inWindow', { count: here.length })
  const open = t('workspace:sidebar.nav.switcher.openWorkspace')
  const menuWorkspace = useAppStore(state => state.workspaces.find(item => item.id === menu?.id))
  useEffect(() => { setMenu(null); setRenaming(null) }, [workspace?.id, expanded, hidden])

  const openMenu = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>, target: WorkspaceState) => {
    if (!ownsMainWorkspace(target.id)) return
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget
    setMenu({ id: target.id, trigger, anchor: trigger.getBoundingClientRect() })
  }
  const menuKeys = (event: KeyboardEvent<HTMLButtonElement>, target?: WorkspaceState) => {
    if (target && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) openMenu(event, target)
    else moveRowFocus(event)
  }
  const renameField = (target: WorkspaceState) => <RenameField key={target.id} workspace={target} onDone={restoreFocus => {
    setRenaming(null)
    if (!restoreFocus) return
    win.requestAnimationFrame(() => {
      const trigger = expanded
        ? Array.from(section.current?.querySelectorAll<HTMLButtonElement>('[data-nav-workspace-id]') ?? [])
          .find(row => row.getAttribute('data-nav-workspace-id') === target.id)
        : section.current?.querySelector<HTMLButtonElement>('[data-nav-workspaces-toggle]')
      trigger?.focus()
    })
  }} />
  return (
    <section ref={section} aria-label={label} className="flex max-h-[30%] flex-none flex-col gap-[2px] text-primary px-[10px] pt-[6px]">
      <div className="flex flex-none items-center gap-[3px]">
        {!expanded && workspace && renaming === workspace.id ? (
          <div className={headerClass}>
            <WorkspaceBadge name={name} color={workspace.color} />
            {renameField(workspace)}
          </div>
        ) : <Tooltip label={label}>
          <button type="button" data-nav-workspaces-toggle data-testid="workspace-header-toggle"
            aria-label={expanded ? label : [name, label].join(' · ')} aria-expanded={expanded}
            aria-haspopup={!expanded && workspace ? 'menu' : undefined}
            className={`${headerClass} hover:bg-hover`}
            onContextMenu={event => { if (!expanded && workspace) openMenu(event, workspace) }}
            onKeyDown={event => {
              if (expanded && event.key === 'ArrowDown') {
                event.preventDefault()
                section.current?.querySelector<HTMLButtonElement>('[data-nav-workspace-id][aria-current="true"]')?.focus()
              } else if (!expanded) menuKeys(event, workspace)
            }}
            onClick={() => {
              setChoice(String(!expanded))
              window.sessionStorage.setItem(preference, String(!expanded))
            }}>
            {expanded ? <CaretDown size={12} className="flex-none" /> : <CaretRight size={12} className="flex-none" />}
            {!expanded && workspace && <WorkspaceBadge name={name} color={workspace.color} />}
            <span className="truncate">{expanded ? t('workspace:sidebar.nav.switcher.workspaces') : name}</span>
            {!expanded && workspace && <Activity id={workspace.id} />}
            <span className="rounded-full bg-surface-3 px-[6px] text-[11px] tabular-nums text-secondary">{here.length}</span>
          </button>
        </Tooltip>}
        {!expanded && workspace && <RuntimeDot workspace={workspace} />}
        <Tooltip action="openWorkspace" label={t('common:actions.openWorkspace')}>
          <button type="button" data-nav-open-workspace data-testid="workspace-open" aria-haspopup="dialog"
            aria-label={open} className={button} onClick={() => openChooserStep('list')}><Plus size={15} /></button>
        </Tooltip>
        {corner}
      </div>
      {expanded && <div data-nav-workspaces data-nav-rows data-testid="workspace-header-list" className="min-h-0 overflow-y-auto">
        {here.map(ws => {
          const selected = ws.id === workspace?.id
          const title = workspaceTitle(ws)
          return (
            <div key={ws.id} className={`flex items-center gap-[6px] rounded-[7px] pr-[8px] ${selected ? 'bg-surface-selected nav-row-selected' : 'hover:bg-hover'}`}
              style={selected && ws.color ? { background: `color-mix(in srgb, ${ws.color} 22%, transparent)` } : undefined}>
              {renaming === ws.id ? (
                <div className={rowClass}>
                  <WorkspaceBadge name={title} color={ws.color} />
                  {renameField(ws)}
                </div>
              ) : <button type="button" data-nav-workspace-id={ws.id} data-testid={`workspace-row-${ws.id}`}
                data-nav-row aria-haspopup="menu" aria-current={selected || undefined} title={title}
                className={rowClass}
                onContextMenu={event => openMenu(event, ws)}
                onKeyDown={event => menuKeys(event, ws)}
                onClick={() => {
                  if (navigator) void window.electronAPI.navigatorSelectWorkspace(ws.id)
                  else if (!selected) void useAppStore.getState().selectWorkspace(ws.id)
                }}>
                <WorkspaceBadge name={title} color={ws.color} />
                <span className={`min-w-0 flex-1 truncate ${selected ? 'font-semibold' : ''}`}>
                  {ws.isRootPathPending ? t('workspace:workspaceTab.connecting') : title}
                </span>
                <Activity id={ws.id} />
                {selected && <Check size={14} className="flex-none" aria-label={t('workspace:sidebar.nav.switcher.current')} />}
              </button>}
              <RuntimeDot workspace={ws} />
            </div>
          )
        })}
      </div>}
      {!hidden && menu && menuWorkspace && here.some(item => item.id === menu.id) && ownsMainWorkspace(menu.id) && (
        <WorkspaceActionsMenu key={menu.id} workspace={menuWorkspace} anchor={menu.anchor}
          onRename={() => setRenaming(menu.id)}
          onClose={restoreFocus => {
            setMenu(current => current === menu ? null : current)
            if (restoreFocus) menu.trigger.focus()
          }} />
      )}
    </section>
  )
}
