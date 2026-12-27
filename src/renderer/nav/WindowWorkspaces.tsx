import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CaretDown, Pause, Plus } from '@phosphor-icons/react'
import type { WorkspaceState } from '../../shared/types'
import { openChooserStep } from '../chooser/chooserStore'
import { useT } from '../i18n'
import { ownsMainWorkspace } from '../lib/workspace/mainWorkspaceOwnership'
import { useHostWindow } from '../lib/hostWindow'
import { RuntimeDot } from '../sidebar/RuntimeDot'
import { workspaceTitle } from '../sidebar/workspaceSidebarData'
import { useAppStore } from '../stores/appStore'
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

const button = 'grid h-[26px] w-[26px] flex-none place-items-center rounded-[6px] text-secondary hover:bg-hover'
const headerClass = 'flex min-w-0 flex-1 items-center gap-[7px] rounded-[7px] px-[5px] py-[7px] text-[13px] font-semibold'
type MenuTarget = { id: string; trigger: HTMLButtonElement; anchor: DOMRect }

export function WindowWorkspaces({ workspace, hidden = false, corner }: {
  workspace?: WorkspaceState
  navigator: boolean
  hidden?: boolean
  corner?: ReactNode
}) {
  const t = useT()
  const { win } = useHostWindow()
  const section = useRef<HTMLElement>(null)
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const name = workspace ? workspaceTitle(workspace) : ''
  const open = t('workspace:sidebar.nav.switcher.openWorkspace')
  const menuWorkspace = useAppStore(state => state.workspaces.find(item => item.id === menu?.id))
  useEffect(() => { setMenu(null); setRenaming(null) }, [workspace?.id, hidden])

  const openMenu = (event: React.SyntheticEvent<HTMLButtonElement>, target: WorkspaceState) => {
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
      const trigger = section.current?.querySelector<HTMLButtonElement>('[data-nav-workspaces-toggle]')
      trigger?.focus()
    })
  }} />
  return (
    <section ref={section} aria-label={name} className="flex-none text-primary px-[10px] pt-[6px]">
      <div className="flex items-center gap-[3px] rounded-[7px]" style={workspace?.color ? { background: `color-mix(in srgb, ${workspace.color} 22%, transparent)` } : undefined}>
        {workspace && (renaming === workspace.id ? (
          <div className={headerClass}>
            <WorkspaceBadge name={name} color={workspace.color} />
            {renameField(workspace)}
          </div>
        ) : (
          <button type="button" data-nav-workspaces-toggle data-nav-workspace-id={workspace.id} aria-current="true" data-testid="workspace-header-toggle"
            aria-label={name} aria-haspopup="menu" aria-expanded={!!menu}
            className={`${headerClass} hover:bg-hover`}
            onContextMenu={event => openMenu(event, workspace)}
            onKeyDown={event => menuKeys(event, workspace)}
            onClick={event => openMenu(event, workspace)}>
            <WorkspaceBadge name={name} color={workspace.color} />
            <span className="truncate">{name}</span>
            <Activity id={workspace.id} />
            <CaretDown size={12} className="flex-none" />
          </button>
        ))}
        {workspace && <RuntimeDot workspace={workspace} />}
        <Tooltip action="openWorkspace" label={t('common:actions.openWorkspace')}>
          <button type="button" data-nav-open-workspace data-testid="workspace-open" aria-haspopup="dialog"
            aria-label={open} className={button} onClick={() => openChooserStep('list')}><Plus size={15} /></button>
        </Tooltip>
        {corner}
      </div>
      {!hidden && menu && menuWorkspace && workspace?.id === menu.id && ownsMainWorkspace(menu.id) && (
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
