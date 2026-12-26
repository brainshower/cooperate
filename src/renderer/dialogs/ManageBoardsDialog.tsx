import { useEffect, useRef, useState } from 'react'
import { isLegacyTracker, type BoardOperationRequest, type BoardRecord } from '../../shared/boards'
import { dispatchBoardOperation, subscribeToBoardState, useBoardStore } from '../kanban/boardStore'
import { useAppStore } from '../stores/appStore'
import { useUIStore, type UIStore } from '../stores/uiStore'
import { btn, Modal } from '../ui/Modal'
import { useT } from '../i18n'
import { shownText } from '../../shared/i18n/messageError'

type Invocation = NonNullable<UIStore['boardManagement']>

export function ManageBoardsDialog() {
  const invocation = useUIStore(state => state.boardManagement)
  if (!invocation) return null
  return <BoardManager key={invocation.workspaceId} invocation={invocation} />
}

function BoardManager({ invocation }: { invocation: Invocation }) {
  const t = useT()
  const { workspaceId, placement, position } = invocation
  const projection = useBoardStore(state => state.workspaces[workspaceId])
  const workspaceName = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.name)
  const [review, setReview] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(false)
  const close = () => useUIStore.getState().setBoardManagement(null)

  useEffect(() => {
    mounted.current = true
    const unsubscribe = subscribeToBoardState(workspaceId, {
      onReady: () => { setLoading(false); setLoadError('') },
      onError: reason => { setLoading(false); setLoadError(shownText(String(reason))) },
    })
    return () => { mounted.current = false; unsubscribe() }
  }, [workspaceId])

  async function mutate(request: BoardOperationRequest) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await dispatchBoardOperation(request)
    } catch (reason) {
      if (mounted.current) setError(String(reason))
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function open(board: BoardRecord) {
    if (pending.current) return
    setError('')
    try {
      const panelId = useAppStore.getState().createKanban(workspaceId, board.id, position, placement)
      if (!panelId) throw new Error(t('dialogs:manageBoards.openFailed'))
      close()
    } catch (reason) { setError(String(reason)) }
  }

  function remove(board: BoardRecord) {
    if (pending.current || !window.confirm(t('dialogs:manageBoards.deleteConfirm', { name: board.name, path: board.path }))) return
    void mutate({ workspaceId, operation: 'deleteBoard', args: { board: board.id } })
  }

  const all = projection?.boards ?? []
  const candidates = all.filter(({ board, history }) =>
    isLegacyTracker(board, history, projection?.actors.find(actor => actor.id === board.created_by)))
  const boards = review ? candidates : all
  return (
    <Modal title={t('dialogs:manageBoards.title')} width={640} onClose={close}>
      <div className="space-y-4 p-5 text-sm text-secondary">
        {workspaceName && <p className="truncate text-xs text-muted">{workspaceName}</p>}
        {!loading && (review || candidates.length > 0) && <button className={btn.secondary} disabled={busy}
          onClick={() => setReview(!review)}>{review ? t('dialogs:manageBoards.back') : t('dialogs:manageBoards.review')}</button>}
        {review && <p className="text-xs text-muted">{t('dialogs:manageBoards.reviewHint')}</p>}
        {loading && <p role="status">{t('dialogs:manageBoards.loading')}</p>}
        {(loadError || error) && <p role="alert" className="text-status-failed">{loadError || error}</p>}
        {!loading && !loadError && (review ? [false] : [false, true]).map(archived => {
          const entries = boards.filter(entry => !!entry.board.archived_at === archived)
          return (
            <section key={String(archived)} aria-label={archived ? t('dialogs:manageBoards.archivedLabel') : t('dialogs:manageBoards.activeLabel')}>
              <h2 className="mb-2 text-xs font-semibold text-primary">{archived ? t('dialogs:manageBoards.archived') : t('dialogs:manageBoards.active')}</h2>
              {entries.length === 0 && <p className="text-xs text-muted">{archived ? t('dialogs:manageBoards.noArchived') : t('dialogs:manageBoards.noActive')}</p>}
              <ul className="divide-y divide-subtle">
                {entries.map(({ board, columns }) => (
                  <li key={board.id} className="flex items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-primary" title={board.name}>{board.name}</p>
                      <p className="break-all text-xs text-muted">{board.path}</p>
                    </div>
                    {review && <>
                      <span className="text-xs text-muted">{t('dialogs:manageBoards.remaining', {
                        count: columns.flatMap(({ column, cards }) => cards.filter(card => !column.terminal || card.blocked_on)).length,
                      })}</span>
                      <button className={btn.secondary} disabled={busy} onClick={() => {
                        if (window.confirm(t('dialogs:manageBoards.archiveConfirm', { name: board.name }))) {
                          void mutate({ workspaceId, operation: 'archiveBoard', args: { board: board.id } })
                        }
                      }}>{t('dialogs:manageBoards.archive')}</button>
                    </>}
                    {archived ? <>
                      <button className={btn.secondary} disabled={busy} onClick={() => { void mutate({ workspaceId, operation: 'settings', args: { board: board.id, unarchive: true } }) }}>{t('dialogs:manageBoards.restore')}</button>
                      <button className={btn.danger} disabled={busy} onClick={() => remove(board)}>{t('dialogs:manageBoards.delete')}</button>
                    </> : <button className={btn.secondary} disabled={busy} onClick={() => open(board)}>{t('dialogs:manageBoards.open')}</button>}
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
        {busy && <p role="status" className="text-xs text-muted">{t('dialogs:manageBoards.updating')}</p>}
      </div>
    </Modal>
  )
}
