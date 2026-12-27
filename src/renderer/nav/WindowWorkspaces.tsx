import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { CaretDown, Check, Pause, Plus } from '@phosphor-icons/react'
import type { WorkspaceState } from '../../shared/types'
import { openChooserStep } from '../chooser/chooserStore'
import { useT } from '../i18n'
import { ownsMainWorkspace } from '../lib/workspace/mainWorkspaceOwnership'
import { useHostWindow } from '../lib/hostWindow'
import ContextMenu from '../shared/ContextMenu'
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
const headerClass = 'flex min-w-0 items-center gap-[7px] rounded-[7px] px-[5px] py-[7px] text-[13px] font-semibold'
type MenuTarget = { kind: 'list' | 'actions'; id: string; trigger: HTMLButtonElement; anchor: DOMRect }

function OpenWorkspaces({ menu, navigator, onClose }: {
  menu: MenuTarget
  navigator: boolean
  onClose: () => void
}) {
  const t = useT()
  const workspaces = useAppStore(state => state.workspaces)
  const { left, bottom } = menu.anchor
  return (
    <ContextMenu x={left} y={bottom + 3} label={t('workspace:sidebar.nav.switcher.workspaces')} onClose={onClose}>
      <div data-nav-rows className="w-[min(260px,calc(100vw-40px))] overflow-y-auto"
        style={{ maxHeight: `calc(100vh - ${bottom + 24}px)` }}
        onKeyDown={event => { if (event.key === 'Tab') onClose() }}>
        {workspaces.map(item => {
          const current = item.id === menu.id
          const title = workspaceTitle(item)
          return (
            <button key={item.id} type="button" role="menuitemradio" aria-checked={current}
              data-testid="workspace-switch-row" data-nav-row autoFocus={current} tabIndex={-1}
              className="w-full gap-[7px] outline-none" title={title}
              onKeyDown={moveRowFocus}
              onClick={() => {
                onClose()
                if (navigator) void window.electronAPI.navigatorSelectWorkspace(item.id)
                else if (!current) void useAppStore.getState().selectWorkspace(item.id)
              }}>
              <WorkspaceBadge name={title} color={item.color} />
              <span className="flex-1 truncate">{title}</span>
              {current && <Check size={14} aria-hidden />}
            </button>
          )
        })}
      </div>
    </ContextMenu>
  )
}

export function WindowWorkspaces({ workspace, navigator, hidden = false, corner }: {
  workspace?: WorkspaceState
  navigator: boolean
  hidden?: boolean
  corner?: ReactNode
}) {
  const t = useT()
  const { win } = useHostWindow()
  const nameButton = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const name = workspace ? workspaceTitle(workspace) : ''
  const open = t('workspace:sidebar.nav.switcher.openWorkspace')
  const menuWorkspace = useAppStore(state => state.workspaces.find(item => item.id === menu?.id))
  useEffect(() => { setMenu(null); setRenaming(null) }, [workspace?.id, hidden])
  // Pressing outside a menu closes it before the click arrives, so a button's own click
  // would open its menu again. The window sees the press first and notes what was open.
  const openAtPress = useRef<MenuTarget['kind'] | null>(null)
  useEffect(() => {
    const press = () => { openAtPress.current = menu?.kind ?? null }
    win.addEventListener('pointerdown', press, true)
    return () => win.removeEventListener('pointerdown', press, true)
  }, [menu, win])
  const clickCloses = (event: MouseEvent, kind: MenuTarget['kind']) => event.detail > 0 && openAtPress.current === kind

  const openMenu = (event: React.SyntheticEvent<HTMLButtonElement>, target: WorkspaceState) => {
    if (!ownsMainWorkspace(target.id)) return
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget
    setMenu({ kind: 'actions', id: target.id, trigger, anchor: (nameButton.current ?? trigger).getBoundingClientRect() })
  }
  const menuKeys = (event: KeyboardEvent<HTMLButtonElement>, target?: WorkspaceState) => {
    if (target && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) openMenu(event, target)
    else moveRowFocus(event)
  }
  const renameField = (target: WorkspaceState) => <RenameField key={target.id} workspace={target} onDone={restoreFocus => {
    setRenaming(null)
    if (!restoreFocus) return
    win.requestAnimationFrame(() => nameButton.current?.focus())
  }} />
  return (
    <section aria-label={name} className="flex-none text-primary px-[10px] pt-[6px]">
      <div className="flex items-center gap-[3px] rounded-[7px]" style={workspace?.color ? { background: `color-mix(in srgb, ${workspace.color} 22%, transparent)` } : undefined}>
        {workspace && (renaming === workspace.id ? (
          <div className={`${headerClass} flex-1`}>
            <WorkspaceBadge name={name} color={workspace.color} />
            {renameField(workspace)}
          </div>
        ) : (
          <>
            <button ref={nameButton} type="button" data-nav-workspaces-toggle data-nav-workspace-id={workspace.id}
              aria-current="true" data-testid="workspace-header-toggle"
              aria-label={name} aria-haspopup="menu" aria-expanded={menu?.kind === 'list'}
              className={`${headerClass} hover:bg-hover`}
              onContextMenu={event => openMenu(event, workspace)}
              onKeyDown={event => menuKeys(event, workspace)}
              onClick={event => {
                if (clickCloses(event, 'list')) return
                const trigger = event.currentTarget
                setMenu({ kind: 'list', id: workspace.id, trigger, anchor: trigger.getBoundingClientRect() })
              }}>
              <WorkspaceBadge name={name} color={workspace.color} />
              <span className="truncate">{name}</span>
              <Activity id={workspace.id} />
            </button>
            <button type="button" data-testid="workspace-actions-toggle" aria-haspopup="menu"
              aria-label={t('workspace:sidebar.nav.switcher.actions')} aria-expanded={menu?.kind === 'actions'}
              className={`${button} mr-auto`} onClick={event => { if (!clickCloses(event, 'actions')) openMenu(event, workspace) }}>
              <CaretDown size={12} />
            </button>
          </>
        ))}
        {workspace && <RuntimeDot workspace={workspace} />}
        <Tooltip action="openWorkspace" label={t('common:actions.openWorkspace')}>
          <button type="button" data-nav-open-workspace data-testid="workspace-open" aria-haspopup="dialog"
            aria-label={open} className={button} onClick={() => openChooserStep('list')}><Plus size={15} /></button>
        </Tooltip>
        {corner}
      </div>
      {!hidden && menu?.kind === 'list' && workspace?.id === menu.id && (
        <OpenWorkspaces menu={menu} navigator={navigator} onClose={() => {
          setMenu(null)
          menu.trigger.focus()
        }} />
      )}
      {!hidden && menu?.kind === 'actions' && menuWorkspace && workspace?.id === menu.id && ownsMainWorkspace(menu.id) && (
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
