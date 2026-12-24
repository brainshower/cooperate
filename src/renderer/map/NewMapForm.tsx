import { ToolCreationForm } from '../dialogs/ToolCreationForm'
import { useT } from '../i18n'
import { dispatchMapOperation } from './mapStore'

export function NewMapForm({ workspaceId, onCreated, onCancel }: {
  workspaceId: string
  onCreated: (id: string) => void
  onCancel: () => void
}) {
  const t = useT()

  return (
    <ToolCreationForm tool="map" onCancel={onCancel} onCreate={async (args) => {
      const result = await dispatchMapOperation({ workspaceId, operation: 'create', args })
      if (!result || typeof result !== 'object' || !('map' in result)
        || !result.map || typeof result.map !== 'object' || !('id' in result.map)
        || typeof result.map.id !== 'string') throw new Error(t('boards:map.newMap.notCreated'))
      onCreated(result.map.id)
    }} />
  )
}
