// =============================================================================
// The New workspace step (Build Spec C-39, C-40; REQ-027, REQ-028; REQ-010's
// screen): Where (this computer, or a server added before), a folder, then
// Create workspace, or Open workspace when the folder already holds one. On
// this computer the folder comes from the system's own folder dialog; on a
// server from CoOperate's folder browser, and the server makes the workspace.
// Back, Cancel or Esc makes nothing (AC5, INV-09).
// =============================================================================

import { useEffect, useMemo, useRef, useState } from 'react'
import { CaretDown, HardDrives, Info, Plus, WarningCircle } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn, inputCls } from '../ui/Modal'
import { useWorkspaceTrustStore } from '../stores/workspaceTrustStore'
import type { BrowsedFolder, ChooserServer, OpenEntry } from '../../shared/workspaceChooser'
import { ChooserMenu } from './ChooserMenu'
import { ChooserStepHeader } from './ChooserStepHeader'
import { ServerFolderBrowser, type FolderSource } from './ServerFolderBrowser'
import { WindowChoice } from './WindowChoice'
import type { ChooserMode } from './chooserModel'
import type { SignInNeeded } from '../../shared/serverSignIn'

type Where = { kind: 'local' } | { kind: 'server'; id: string; label: string }

/** A server's folders, asked before joining (REQ-009). Its key refused or its identity
 *  changed: `onSignInNeeded` (Sign in again or A3, REQ-028 AC2), and the browser says
 *  it can't reach the server meanwhile. */
export function serverFolderSource(serverId: string, onSignInNeeded?: (need: SignInNeeded) => void): FolderSource {
  const api = window.electronAPI
  return {
    start: async () => {
      const answer = await api.chooserServerFolders(serverId, { op: 'home' })
      if (!answer.ok && (answer.reason === 'sign-in-refused' || answer.reason === 'identity-changed')) {
        onSignInNeeded?.(answer.reason === 'sign-in-refused' ? 'refused' : 'identity-changed')
        return { ok: false, reason: 'unreachable' }
      }
      return answer.ok && answer.home ? { ok: true, folder: answer.home } : { ok: false, reason: answer.ok ? 'cant-open' : answer.reason }
    },
    list: async folder => {
      const answer = await api.chooserServerFolders(serverId, { op: 'list', folder })
      return answer.ok ? { ok: true, folders: answer.folders ?? [] } : answer
    },
    makeFolder: async (parent, name) => {
      const answer = await api.chooserServerFolders(serverId, { op: 'make-folder', parent, name })
      return answer.ok && answer.path ? { ok: true, path: answer.path } : { ok: false, reason: answer.ok ? 'cant-write' : answer.reason }
    },
  }
}

function folderName(folder: string): string {
  return folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder
}

export function NewWorkspaceStep({
  mode,
  servers,
  initialServer,
  onOpen,
  onBack,
  onAddServer,
  onSignInNeeded,
}: {
  mode: ChooserMode
  /** The servers added before, in the order they were added. */
  servers: Array<Pick<ChooserServer, 'id' | 'label'>>
  /** A server to start with chosen (just added, A10). */
  initialServer?: string
  /** Open the made (or found) workspace. */
  onOpen: (entry: OpenEntry) => void
  onBack: () => void
  onAddServer: () => void
  /** A server chosen whose key stopped working (or whose identity changed): Sign in again
   *  (or A3), then the step again with it chosen (REQ-028 AC2). */
  onSignInNeeded?: (server: { id: string; label: string }, need: SignInNeeded) => void
}) {
  const t = useT()
  const start = servers.find(server => server.id === initialServer)
  const [where, setWhere] = useState<Where>(start ? { kind: 'server', id: start.id, label: start.label } : { kind: 'local' })
  const [folder, setFolder] = useState<BrowsedFolder | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [whereMenu, setWhereMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<'unreachable' | 'cant-make' | null>(null)
  const whereRef = useRef<HTMLButtonElement>(null)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const source = useMemo(() => where.kind === 'server'
    ? serverFolderSource(where.id, need => onSignInNeeded?.({ id: where.id, label: where.label }, need))
    : null, [where, onSignInNeeded])

  // Focus on open: Choose… (C-30).
  useEffect(() => { if (!browsing) chooseRef.current?.focus() }, [browsing])
  // The server just added from Where (A10) can reach the list a render after the step
  // does: it is chosen when it arrives, unless another place was chosen meanwhile.
  const adopted = useRef(!!start)
  useEffect(() => {
    if (adopted.current || !initialServer) return
    const added = servers.find(server => server.id === initialServer)
    if (!added) return
    adopted.current = true
    setWhere(current => current.kind === 'local' ? { kind: 'server', id: added.id, label: added.label } : current)
  }, [servers, initialServer])

  const chooseWhere = (next: Where) => {
    // Another place: the folder chosen goes (C-40).
    if (next.kind !== where.kind || (next.kind === 'server' && where.kind === 'server' && next.id !== where.id)) {
      setFolder(null)
      setFailed(null)
    }
    setWhere(next)
    // A server chosen: asked once whether this computer still signs in there (REQ-028 AC2).
    // Anything else it answers is said when its folders are browsed (INV-10).
    if (next.kind === 'server' && onSignInNeeded) {
      void window.electronAPI.chooserServerFolders(next.id, { op: 'home' }).then(answer => {
        if (!answer.ok && (answer.reason === 'sign-in-refused' || answer.reason === 'identity-changed')) {
          onSignInNeeded({ id: next.id, label: next.label }, answer.reason === 'sign-in-refused' ? 'refused' : 'identity-changed')
        }
      }).catch(() => {})
    }
  }

  const chooseFolder = async () => {
    setFailed(null)
    if (where.kind === 'server') { setBrowsing(true); return }
    // The system's own folder dialog, with its New Folder; Cancel there changes nothing (AC2).
    const picked = await window.electronAPI.openFolderDialog()
    if (!picked) return
    const checked = await window.electronAPI.chooserLocalFolder(picked).catch(() => null)
    setFolder({ name: folderName(picked), path: picked, hasWorkspace: !!checked?.ok && checked.hasWorkspace })
  }

  const create = async () => {
    if (!folder) return
    setBusy(true)
    setFailed(null)
    if (where.kind === 'server') {
      if (!folder.hasWorkspace) {
        const made = await window.electronAPI.chooserServerFolders(where.id, { op: 'make-workspace', folder: folder.path }).catch(() => null)
        if (!made?.ok) { setBusy(false); setFailed(!made || made.reason === 'unreachable' ? 'unreachable' : 'cant-make'); return }
      }
      onOpen({ kind: 'server', serverId: where.id, folder: folder.path, name: folder.name })
      return
    }
    if (!folder.hasWorkspace) {
      const made = await window.electronAPI.chooserMakeLocalWorkspace(folder.path).catch(() => null)
      if (!made?.ok) { setBusy(false); setFailed('cant-make'); return }
      // Made here, now, by the person: trusted, so opening it asks nothing more.
      if (made.made) await useWorkspaceTrustStore.getState().setTrusted(folder.path, true)
    }
    onOpen({ kind: 'history', rootPath: folder.path })
  }

  if (browsing && source && where.kind === 'server') {
    return (
      <ServerFolderBrowser
        source={source}
        root={{ path: '/', label: where.label, icon: <HardDrives size={12} /> }}
        server={where.label}
        onChoose={chosen => { setFolder(chosen); setBrowsing(false) }}
        onCancel={() => setBrowsing(false)}
      />
    )
  }

  const whereItems = [
    { key: 'local', label: t('workspace:chooser.thisComputer'), icon: null, current: where.kind === 'local', onChoose: () => chooseWhere({ kind: 'local' }) },
    ...servers.map(server => ({
      key: `server:${server.id}`,
      label: server.label,
      icon: <HardDrives size={12} />,
      current: where.kind === 'server' && where.id === server.id,
      onChoose: () => chooseWhere({ kind: 'server', id: server.id, label: server.label }),
    })),
    { key: 'add-server', label: t('workspace:chooser.addServer'), icon: <Plus size={13} />, current: false, separatorBefore: true, onChoose: onAddServer },
  ]

  return (
    <div
      data-chooser-step="new-workspace"
      data-testid="workspace-chooser-new-step"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          onBack()
        }
      }}
    >
      <ChooserStepHeader title={t('workspace:chooser.newWorkspaceStep.title')} onBack={onBack} />
      <div className="flex flex-col gap-[18px] px-6 pt-3">
        <div>
          <label id="chooser-where-label" className="mb-[6px] block text-[12.5px] leading-[18px] text-muted">{t('workspace:chooser.where')}</label>
          <button
            ref={whereRef}
            type="button"
            data-chooser-where
            aria-haspopup="menu"
            aria-expanded={whereMenu}
            aria-labelledby="chooser-where-label chooser-where-value"
            className={`${inputCls} flex items-center gap-2 text-left`}
            onClick={() => setWhereMenu(!whereMenu)}
          >
            {where.kind === 'server' && <HardDrives size={12} className="flex-none" />}
            <span id="chooser-where-value" className="min-w-0 truncate">{where.kind === 'server' ? where.label : t('workspace:chooser.thisComputer')}</span>
            <CaretDown size={10} className="ml-auto flex-none text-muted" />
          </button>
          {whereMenu && whereRef.current && (
            <ChooserMenu
              use="where"
              anchor={whereRef.current}
              width={whereRef.current.getBoundingClientRect().width}
              offset={4}
              onClose={() => setWhereMenu(false)}
              items={whereItems}
            />
          )}
        </div>
        <div>
          <label id="chooser-folder-label" className="mb-[6px] block text-[12.5px] leading-[18px] text-muted">{t('workspace:chooser.folder')}</label>
          <div data-chooser-fields className="chooser-folder-row flex gap-2">
            <div
              data-chooser-folder
              role="textbox"
              aria-readonly="true"
              aria-labelledby="chooser-folder-label"
              title={folder?.path}
              className={`${inputCls} min-w-0 flex-1 overflow-hidden whitespace-nowrap ${folder ? 'text-primary' : 'text-muted'}`}
              // Cut from the start, so the folder's own name stays seen; the whole path is in the title.
              style={{ direction: 'rtl', textOverflow: 'ellipsis', textAlign: 'left' }}
            >
              <span style={{ direction: 'ltr', unicodeBidi: 'plaintext' }}>{folder ? folder.path : t('workspace:chooser.noFolder')}</span>
            </div>
            <button ref={chooseRef} type="button" data-chooser-choose className={`${btn.secondary} flex-none`} onClick={() => { void chooseFolder() }}>
              {t('workspace:chooser.choose')}
            </button>
          </div>
        </div>
        {folder?.hasWorkspace && (
          <div role="status" className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px] leading-[19px] text-secondary" style={{ background: 'color-mix(in srgb, var(--focus-blue) 8%, transparent)', borderColor: 'color-mix(in srgb, var(--focus-blue) 25%, transparent)' }}>
            <Info size={15} className="mt-0.5 flex-none text-focus-blue" />
            {t('workspace:chooser.alreadyWorkspace')}
          </div>
        )}
        {failed && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border bg-danger-tint border-danger px-3 py-2.5 text-[13px] leading-[19px] text-secondary">
            <WarningCircle size={15} className="mt-0.5 flex-none text-status-failed" />
            {failed === 'unreachable' && where.kind === 'server' ? t('workspace:chooser.browser.cantReach', { server: where.label }) : t('workspace:chooser.cantMake')}
          </div>
        )}
      </div>
      <div data-chooser-actions className="chooser-step-footer flex flex-wrap items-center justify-end gap-2 p-6">
        {mode === 'mid-session' && <WindowChoice className="mr-auto" />}
        <button type="button" data-chooser-create className={btn.primary} disabled={!folder || busy} onClick={() => { void create() }}>
          {folder?.hasWorkspace ? t('workspace:chooser.openWorkspace') : t('workspace:chooser.createWorkspace')}
        </button>
      </div>
    </div>
  )
}
