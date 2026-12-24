import { useCallback } from 'react'
import { useCateHostActionResponder } from '../hooks/useExtensionHostActionResponder'
import { useDockStoreApi } from '../stores/DockStoreContext'

export default function DockWindowActionResponder(): null {
  const dockStore = useDockStoreApi()
  const panelInWindow = useCallback(
    (panelId: string) => dockStore.getState().getPanelLocation(panelId) !== undefined,
    [dockStore],
  )
  useCateHostActionResponder(panelInWindow)
  return null
}
