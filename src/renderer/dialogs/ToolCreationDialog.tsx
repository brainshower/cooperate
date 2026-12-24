import { NewMapForm } from '../map/NewMapForm'
import NewBoardForm from '../kanban/NewBoardForm'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { Modal } from '../ui/Modal'
import { useT } from '../i18n'

export function ToolCreationDialog() {
  const t = useT()
  const creation = useUIStore((state) => state.toolCreation)
  const error = useUIStore((state) => state.toolCreationError)
  const setCreation = useUIStore((state) => state.setToolCreation)
  const setError = useUIStore((state) => state.setToolCreationError)
  if (error) return <Modal title={t('dialogs:toolCreation.cannotOpen')} width={480} onClose={() => setError(null)}><p role="alert" className="p-3 text-sm text-primary">{error}</p></Modal>
  if (!creation) return null

  const close = () => setCreation(null)
  const open = (id: string) => {
    const app = useAppStore.getState()
    if (creation.tool === 'map') app.createMap(creation.workspaceId, id, undefined, creation.placement)
    else app.createKanban(creation.workspaceId, id, undefined, creation.placement)
    close()
  }

  return <Modal title={creation.tool === 'map' ? t('dialogs:toolCreation.newMap') : t('dialogs:toolCreation.newBoard')} width={480} onClose={close}>
    {creation.tool === 'map'
      ? <NewMapForm workspaceId={creation.workspaceId} onCreated={open} onCancel={close} />
      : <NewBoardForm workspaceId={creation.workspaceId} onCreated={open} onCancel={close} />}
  </Modal>
}
