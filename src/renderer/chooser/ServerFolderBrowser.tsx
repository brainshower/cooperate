// =============================================================================
// CoOperate's own folder browser (Build Spec C-41; REQ-028 AC3, AC4, AC6;
// REQ-009's screen; REQ-036 AC2): a server's folders, the path across the top
// (each part goes back up), folders as rows with "Workspace" on one that holds
// a workspace, New Folder, and Choose. It reads its folders from a source: a
// server's, asked before joining (the New workspace step), or a joined
// workspace's own (Keep / Move), which starts inside the workspace and can't go
// above it. Nothing is asked before it opens (INV-10).
// =============================================================================

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CircleNotch, Folder, Plus } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn, inputCls } from '../ui/Modal'
import type { BrowsedFolder, FolderAskRefusal } from '../../shared/workspaceChooser'
import { ChooserStepHeader } from './ChooserStepHeader'

/** Where the browser's folders come from. Paths are absolute ('/'-separated). */
export interface FolderSource {
  /** The folder it opens at. */
  start(): Promise<{ ok: true; folder: string } | { ok: false; reason: FolderAskRefusal }>
  list(folder: string): Promise<{ ok: true; folders: BrowsedFolder[] } | { ok: false; reason: FolderAskRefusal }>
  /** New Folder; absent where folders can't be made. */
  makeFolder?(parent: string, name: string): Promise<{ ok: true; path: string } | { ok: false; reason: FolderAskRefusal }>
}

export interface BrowserRoot {
  /** The top of the path: '/' for a server, the workspace's folder for Keep / Move (nothing above it). */
  path: string
  /** How the top part reads: the server's name, or the workspace's. */
  label: string
  icon?: ReactNode
}

type Status = 'loading' | 'ready' | 'unreachable' | 'older' | 'cant-open'

function join(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent.replace(/\/+$/, '')}/${name}`
}

/** The path's parts from the root down: each with the folder it goes back to. */
export function crumbsOf(root: BrowserRoot, folder: string): Array<{ label: string; path: string; root?: true }> {
  const top = root.path.replace(/\/+$/, '') || '/'
  const inside = folder === top ? '' : folder.startsWith(top === '/' ? '/' : `${top}/`) ? folder.slice(top === '/' ? 1 : top.length + 1) : ''
  const parts = inside.split('/').filter(Boolean)
  const crumbs: Array<{ label: string; path: string; root?: true }> = [{ label: root.label, path: top, root: true }]
  let at = top
  for (const part of parts) {
    at = join(at, part)
    crumbs.push({ label: part, path: at })
  }
  return crumbs
}

export function ServerFolderBrowser({
  source,
  root,
  server,
  keepForm = false,
  onChoose,
  onCancel,
}: {
  source: FolderSource
  root: BrowserRoot
  /** The server, named as typed, for "Can't reach {server}." */
  server: string
  /** Keep / Move (REQ-036): no "Workspace" marks; the folder shown can be chosen as it is. */
  keepForm?: boolean
  onChoose: (folder: BrowsedFolder) => void
  onCancel: () => void
}) {
  const t = useT()
  const [folder, setFolder] = useState<string | null>(null)
  const [folders, setFolders] = useState<BrowsedFolder[]>([])
  const [status, setStatus] = useState<Status>('loading')
  const [selected, setSelected] = useState<number>(-1)
  const [naming, setNaming] = useState<{ name: string; refused?: FolderAskRefusal; busy?: boolean } | null>(null)
  // Whether the folder shown holds a workspace, as its parent's list said.
  const [shownHasWorkspace, setShownHasWorkspace] = useState(false)
  const backRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const request = useRef(0)

  const refusal = (reason: FolderAskRefusal): Status => reason === 'unreachable' ? 'unreachable' : reason === 'older' ? 'older' : 'cant-open'

  const show = useCallback(async (at: string, select?: string) => {
    const asked = ++request.current
    setFolder(at)
    setStatus('loading')
    setSelected(-1)
    const listed = await source.list(at).catch(() => ({ ok: false as const, reason: 'unreachable' as const }))
    if (asked !== request.current) return
    if (!listed.ok) { setFolders([]); setStatus(refusal(listed.reason)); return }
    setFolders(listed.folders)
    setStatus('ready')
    if (select) setSelected(listed.folders.findIndex(item => item.path === select))
  }, [source])

  const open = useCallback(async () => {
    const asked = ++request.current
    setStatus('loading')
    const started = await source.start().catch(() => ({ ok: false as const, reason: 'unreachable' as const }))
    if (asked !== request.current) return
    if (!started.ok) { setStatus(refusal(started.reason)); return }
    await show(started.folder)
  }, [source, show])

  useEffect(() => { void open() }, [open])
  useEffect(() => { backRef.current?.focus() }, [])
  // A refused name is corrected in its field: the check disabled it, which dropped its focus (C-41).
  const nameRef = useRef<HTMLInputElement>(null)
  const refused = naming?.refused
  useEffect(() => {
    if (!refused) return
    nameRef.current?.focus({ preventScroll: true })
    nameRef.current?.select()
  }, [refused])

  const enter = (item: BrowsedFolder) => {
    setShownHasWorkspace(item.hasWorkspace)
    setNaming(null)
    void show(item.path)
  }

  const goTo = (path: string) => {
    setShownHasWorkspace(false)
    setNaming(null)
    void show(path)
  }

  const tryAgain = () => { if (folder) void show(folder); else void open() }

  const create = async () => {
    if (!naming || !folder || !source.makeFolder) return
    const name = naming.name.trim()
    if (!name) { setNaming(null); return }
    setNaming({ ...naming, busy: true, refused: undefined })
    const made = await source.makeFolder(folder, name).catch(() => ({ ok: false as const, reason: 'unreachable' as const }))
    if (!made.ok) {
      if (made.reason === 'unreachable') { setNaming(null); setStatus('unreachable'); return }
      setNaming({ name: naming.name, refused: made.reason })
      return
    }
    setNaming(null)
    // Made, and selected (AC4).
    await show(folder, made.path)
  }

  const chosen = selected >= 0 ? folders[selected] : undefined
  const ready = status === 'ready' && !naming
  // Keep / Move: the folder shown can be chosen, except the workspace itself (nothing is kept at its top).
  const canChoose = ready && (!!chosen || (keepForm && !!folder && folder !== root.path))
  const choose = () => {
    if (chosen) onChoose(chosen)
    else if (keepForm && folder) onChoose({ name: folder.split('/').pop() || folder, path: folder, hasWorkspace: shownHasWorkspace })
  }

  useLayoutEffect(() => {
    if (selected < 0) return
    listRef.current?.querySelectorAll<HTMLElement>('[data-folder-row]')[selected]?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])

  const crumbs = folder ? crumbsOf(root, folder) : [{ label: root.label, path: root.path, root: true as const }]
  const nameRefusal = naming?.refused ? t(`workspace:chooser.browser.refusal.${naming.refused === 'exists' ? 'exists' : naming.refused === 'bad-name' ? 'badName' : 'cantWrite'}`) : null

  const centred = (content: ReactNode) => (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">{content}</div>
  )

  return (
    <div
      data-chooser-step={keepForm ? 'folder-browser-keep' : 'folder-browser'}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          if (naming) setNaming(null)
          else onCancel()
        }
      }}
    >
      <ChooserStepHeader ref={backRef} title={t('workspace:chooser.browser.title')} onBack={onCancel} />
      <div className="flex flex-col gap-3 px-6 pt-2">
        <nav aria-label={t('workspace:chooser.browser.pathLabel')} className="flex flex-wrap items-center gap-[6px] px-[2px] text-[13px] leading-4 text-muted">
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1
            const label = (
              <>
                {crumb.root && root.icon}
                {crumb.label}
              </>
            )
            return (
              <span key={crumb.path} className="inline-flex items-center gap-[6px]">
                {index > 0 && <span aria-hidden>/</span>}
                {last ? (
                  <span data-folder-crumb aria-current="page" className="inline-flex items-center gap-[5px] font-medium text-primary">{label}</span>
                ) : (
                  <button type="button" data-folder-crumb className="inline-flex items-center gap-[5px] hover:text-primary hover:underline" onClick={() => goTo(crumb.path)}>{label}</button>
                )}
              </span>
            )
          })}
        </nav>
        <div
          ref={listRef}
          role="listbox"
          aria-label={t('workspace:chooser.browser.title')}
          tabIndex={status === 'ready' ? 0 : -1}
          data-folder-list
          className="h-[236px] overflow-y-auto rounded-[9px] border border-subtle bg-surface-0 p-[6px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]"
          onKeyDown={event => {
            if (status !== 'ready' || naming) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (!folders.length) return
              const step = event.key === 'ArrowDown' ? 1 : -1
              setSelected(index => Math.min(folders.length - 1, Math.max(0, (index < 0 && step < 0 ? folders.length : index) + step)))
            } else if (event.key === 'Enter' && chosen) {
              event.preventDefault()
              enter(chosen)
            }
          }}
        >
          {status === 'loading' && centred(<CircleNotch size={16} className="animate-spin text-focus-blue" aria-hidden />)}
          {status === 'unreachable' && centred(
            <>
              <span className="text-[14px] text-secondary">{t('workspace:chooser.browser.cantReach', { server })}</span>
              <button type="button" className={btn.secondary} onClick={tryAgain}>{t('workspace:chooser.browser.tryAgain')}</button>
            </>,
          )}
          {status === 'older' && centred(<span className="text-[14px] text-secondary">{t('workspace:chooser.browser.older', { server })}</span>)}
          {status === 'cant-open' && centred(<span className="text-[14px] text-secondary">{t('workspace:chooser.browser.cantOpen')}</span>)}
          {status === 'ready' && naming && (
            <div className="mb-px rounded-[7px] bg-surface-3 px-[10px] py-2">
              <div className="flex items-center gap-2">
                <Folder size={14} weight="fill" color="#E2B855" className="flex-none" />
                <input
                  ref={nameRef}
                  autoFocus
                  aria-label={t('workspace:chooser.browser.newFolder')}
                  data-folder-new-name
                  className={`${inputCls} h-[30px] py-0 ${naming.refused ? '!border-status-failed' : '!border-focus-blue'}`}
                  value={naming.name}
                  disabled={naming.busy}
                  onChange={event => setNaming({ name: event.target.value })}
                  onBlur={() => { if (!naming.name.trim() && !naming.busy) setNaming(null) }}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); void create() }
                  }}
                />
                <button type="button" className={`${btn.primary} h-[30px] flex-none`} disabled={!naming.name.trim() || naming.busy} onMouseDown={event => event.preventDefault()} onClick={() => { void create() }}>
                  {t('workspace:chooser.browser.create')}
                </button>
              </div>
              {nameRefusal && (
                <p role="alert" className="mt-[6px] text-[12.5px] leading-[18px] text-status-failed">{t('workspace:chooser.browser.nameRefused', { reason: nameRefusal })}</p>
              )}
            </div>
          )}
          {status === 'ready' && !naming && folders.length === 0 && centred(<span className="text-[14px] text-muted">{t('workspace:chooser.browser.empty')}</span>)}
          {status === 'ready' && folders.map((item, index) => {
            const isSelected = index === selected
            return (
              <div
                key={item.path}
                role="option"
                aria-selected={isSelected}
                data-folder-row
                data-testid="server-folder-row"
                className={`mb-px flex h-[33px] cursor-default items-center gap-[10px] rounded-[7px] px-[10px] py-2 text-[14px] text-primary ${isSelected ? 'bg-surface-3' : 'hover:bg-surface-2'}`}
                onClick={() => { setSelected(index); listRef.current?.focus({ preventScroll: true }) }}
                onDoubleClick={() => enter(item)}
              >
                <Folder size={14} weight="fill" color="#E2B855" className="flex-none" data-folder-icon />
                <span className="min-w-0 truncate">{item.name}</span>
                {!keepForm && item.hasWorkspace && (
                  <span data-folder-workspace className={`ml-auto flex-none text-[12.5px] ${isSelected ? 'text-secondary' : 'text-muted'}`}>{t('workspace:chooser.browser.workspaceMark')}</span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div data-chooser-actions className="chooser-step-footer flex flex-wrap items-center gap-2 px-6 pb-6 pt-5">
        {source.makeFolder && (
          <button type="button" data-folder-new className={`${btn.secondary} mr-auto`} disabled={status !== 'ready' || !!naming} onClick={() => setNaming({ name: '' })}>
            <Plus size={13} />
            {t('workspace:chooser.browser.newFolder')}
          </button>
        )}
        <button type="button" className={`${btn.secondary} ${source.makeFolder ? '' : 'ml-auto'}`} onClick={onCancel}>{t('common:actions.cancel')}</button>
        <button type="button" data-folder-choose data-testid="server-folder-choose" className={btn.primary} disabled={!canChoose} onClick={choose}>
          {t('workspace:chooser.browser.chooseButton')}
        </button>
      </div>
    </div>
  )
}
