import { useLayoutEffect, useRef, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { CaretRight } from '@phosphor-icons/react'
import type { WorkspaceState } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { usePause } from '../stores/pauseStore'
import { useWorkspaceSidebarTree, workspaceTitle } from '../sidebar/workspaceSidebarData'
import { workspaceColorItems } from '../sidebar/workspaceColors'
import { currentWorkspaceActions, reportServerAction, runWorkspaceAction, serverSection, updateRunningText, type ServerSectionAction } from '../sidebar/workspaceActions'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ServerAddressDialog } from '../dialogs/ServerAddressDialog'
import { useT } from '../i18n'
import { moveRowFocus } from './rowFocus'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'
import { workspaceRuntime } from '../lib/workspace/workspaceRuntime'

const itemClass = 'flex min-h-[28px] w-full items-center justify-between gap-2 rounded-[5px] px-[9px] py-1 text-left text-[13px] outline-none hover:bg-hover focus-visible:bg-hover disabled:cursor-default disabled:text-muted disabled:hover:bg-transparent'
const separator = 'mx-[3px] my-[4px] h-px bg-[var(--border-subtle)]'
type ServerConfirm = { kind: 'remove' } | { kind: 'update'; running: string }

import { useResolvedShortcuts } from '../stores/shortcutStore'
import { platformKeyLabel, detectShortcutPlatform } from '../../shared/shortcutPlatform'

export function WorkspaceActionsMenu({ workspace: current, anchor, onRename, onClose }: {
  workspace: WorkspaceState
  anchor: DOMRect
  onRename: () => void
  onClose: (restoreFocus: boolean) => void
}) {
  const t = useT()
  const { win, doc } = useHostWindow()
  const { panels, detachedCount } = useWorkspaceSidebarTree(current.id)
  const pause = usePause(current.id)
  const [confirm, setConfirm] = useState<ServerConfirm | null>(null)
  const [addingAddress, setAddingAddress] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const position = () => {
      const { width, height } = menu.getBoundingClientRect()
      menu.style.left = `${Math.max(8, Math.min(anchor.left + 12, win.innerWidth - width - 8))}px`
      menu.style.top = `${Math.max(8, Math.min(anchor.bottom + 3, win.innerHeight - height - 8))}px`
    }
    position()
    win.addEventListener('resize', position)
    const Observer = (win as typeof window).ResizeObserver
    const observer = Observer ? new Observer(position) : undefined
    observer?.observe(menu)
    return () => { observer?.disconnect(); win.removeEventListener('resize', position) }
  }, [anchor, win])
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[data-nav-row]')?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (confirm || addingAddress) return
    const down = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose(false)
    }
    doc.addEventListener('pointerdown', down, true)
    return () => doc.removeEventListener('pointerdown', down, true)
  }, [addingAddress, confirm, doc, onClose])

  const server = serverSection(current)
  // Remove always asks; Update asks only when it would stop running work.
  const serverAction = async (id: ServerSectionAction) => {
    if (id === 'server-remove') { setConfirm({ kind: 'remove' }); return }
    if (id === 'server-add-address') { setAddingAddress(true); return }
    const running = updateRunningText(await useAppStore.getState().serverActivity(current.id))
    if (running) { setConfirm({ kind: 'update', running }); return }
    runServerAction('update')
  }
  const runServerAction = (kind: 'remove' | 'update') => {
    if (!server) return
    const app = useAppStore.getState()
    const serverLabel = server.label
    void (kind === 'remove' ? app.removeFromServer(current.id) : app.updateServer(current.id))
      .then(result => reportServerAction(result, serverLabel, kind))
      .catch(error => console.error('Server action failed', error))
    setConfirm(null)
    onClose(false)
  }
  const cancelConfirm = () => {
    const kind = confirm?.kind
    setConfirm(null)
    win.requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-testid="workspace-action-server-${kind}"]`)?.focus())
  }

  const configurationKey = platformKeyLabel(useResolvedShortcuts().workspaceConfiguration, detectShortcutPlatform())
  const actions = currentWorkspaceActions(current, { paused: pause.workspace, hasWindows: Object.keys(panels).length > 0, otherWindows: detachedCount > 0 })
  const run = async (id: string) => {
    const action = id === 'color' ? await showHostContextMenu(win, workspaceColorItems(current)) : id
    if (id === 'color' && !action) return
    onClose(id === 'copy-cwd' || id === 'pause' || id === 'resume' || id === 'color')
    await runWorkspaceAction(action, current, onRename)
  }
  return createPortal(<>
    <div
      ref={ref}
      role="menu"
      aria-label={workspaceTitle(current)}
      data-testid="workspace-actions"
      data-nav-rows
      onKeyDown={event => {
        if (event.key !== 'Escape' && event.key !== 'Tab') return
        if (event.key === 'Escape') event.preventDefault()
        event.stopPropagation()
        onClose(true)
      }}
      className="fixed z-50 w-max min-w-[min(218px,calc(100vw-16px))] max-w-[min(285px,calc(100vw-16px))] max-h-[calc(100vh-16px)] overflow-y-auto rounded-[8px] border border-strong bg-surface-2 p-[5px] text-primary"
      style={{ boxShadow: '0 8px 22px var(--shadow-node)' }}
    >
      {actions.map((item, index) => item === null
        ? <div key={index}>
            <div className={separator} role="separator" />
            {server && (actions[index - 1]?.id === 'pause' || actions[index - 1]?.id === 'resume') && (
              <>
                <div data-testid="workspace-menu-server">
                  <div data-testid="workspace-menu-server-heading" className="px-[9px] pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted">
                    {t('workspace:serverSection.heading')} · <span className="normal-case">{server.label}</span>
                  </div>
                  {server.note && <div data-testid="workspace-menu-server-note" className="px-[9px] py-1 text-[12px] leading-[18px] text-muted">{server.note}</div>}
                  {server.items.map(entry => (
                    <button key={entry.id} type="button" role="menuitem" tabIndex={-1} data-nav-row data-testid={`workspace-action-${entry.id}`}
                      className={`${itemClass} text-primary`} onKeyDown={moveRowFocus}
                      onClick={() => { void serverAction(entry.id).catch(error => console.error('Server action failed', error)) }}>
                      {entry.label}
                    </button>
                  ))}
                </div>
                <div className={separator} role="separator" />
              </>
            )}
          </div>
        : <button key={item.id} type="button" role="menuitem" tabIndex={-1} data-nav-row={item.enabled ? '' : undefined}
            data-testid={`workspace-action-${item.id}`} disabled={!item.enabled}
            className={`${itemClass} ${item.id === 'close' ? 'text-[var(--status-failed)]' : 'text-primary'}`}
            onKeyDown={moveRowFocus} onClick={() => { void run(item.id).catch(error => console.error('Workspace action failed', error)) }}>
            {item.label}
            {item.id === 'configuration' && configurationKey && (
              <span className="ml-[24px] flex-none whitespace-nowrap text-[12px] text-secondary">{configurationKey}</span>
            )}
            {item.id === 'color' && <CaretRight size={10} className="flex-none text-muted" />}
          </button>
      )}
    </div>

      {addingAddress && server && current.connection?.kind === 'server' && (
        <ServerAddressDialog
          label={server.label}
          connection={current.connection}
          check={address => useAppStore.getState().checkServerAddress(current.id, address)}
          onAdded={async address => { await useAppStore.getState().addServerAddress(current.id, address) }}
          onClose={() => {
            setAddingAddress(false)
            win.requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[data-testid="workspace-action-server-add-address"]')?.focus())
          }}
        />
      )}

      {confirm && server && (confirm.kind === 'remove' ? (
        <ConfirmDialog
          title={t('workspace:serverSection.removeTitle', { label: server.label })}
          confirmLabel={t('workspace:serverSection.removeConfirm')}
          onCancel={cancelConfirm}
          onConfirm={() => runServerAction('remove')}
        >
          <p className="mb-2.5 last:mb-0">{t('workspace:serverSection.removeBody')}</p>
          <p className="mb-2.5 last:mb-0">{t('workspace:serverSection.removeBodyAfter')}</p>
        </ConfirmDialog>
      ) : (
        <ConfirmDialog
          title={t('workspace:serverSection.updateTitle', { label: server.label })}
          confirmLabel={t('workspace:serverSection.updateConfirm')}
          onCancel={cancelConfirm}
          onConfirm={() => runServerAction('update')}
        >
          <p className="mb-2.5 last:mb-0">{t('workspace:serverSection.updateBody', { local: workspaceRuntime(current).server?.localRelease ?? '' })}</p>
          <p className="mb-2.5 last:mb-0">{confirm.running}</p>
        </ConfirmDialog>
      ))}
  </>, doc.fullscreenElement ?? doc.body)
}
