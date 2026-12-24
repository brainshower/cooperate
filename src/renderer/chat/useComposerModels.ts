// =============================================================================
// useComposerModels — the provider-grouped model list every chat composer shows.
//
// One source for the model pill's options: fetch the list on mount, and expose a
// refresh so a surface can re-pull when its model menu opens (a provider signed
// in since mount then shows up). The fetch swallows errors — a transient
// provider-list failure just leaves the last known set in place.
// =============================================================================

import { toModelOption, type ModelOption } from '../../shared/modelOption'
import { useCallback, useEffect, useRef, useState } from 'react'

export interface ComposerModels {
  models: ModelOption[]
  refreshModels: () => void
}

/** With `workspaceId`, a joined workspace's composer lists the server's models (Always-On Server REQ-012). */
export function useComposerModels(workspaceId?: string): ComposerModels {
  const generation=useRef(0)
  const [models, setModels] = useState<ModelOption[]>([])
  const refreshModels = useCallback(() => {
    const ticket=++generation.current
    window.electronAPI
      .agentListModels(undefined, workspaceId)
      .then((list) => { if(ticket !== generation.current) return; setModels(list.map(toModelOption)); })
      .catch(() => {})
  }, [workspaceId])
  useEffect(() => {
    const counter=generation
    refreshModels()
    const unsubscribe=window.electronAPI.onAuthChanged?.(refreshModels)
    return ()=>{counter.current++;unsubscribe?.()}
  }, [refreshModels])
  return { models, refreshModels }
}
