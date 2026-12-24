import { useEffect, useState } from 'react'
import type { ToolHealth, ToolRecord } from '../../shared/externalTools/types'

export function useExternalTools(loadHealth = true) {
  const [tools, setTools] = useState<ToolRecord[]>([])
  const [health, setHealth] = useState<Record<string, ToolHealth | undefined>>({})
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const api = window.electronAPI.externalTools
    if (!api?.list) return
    let request = 0
    const load = async () => {
      const started = ++request
      try {
        const next = await api.list()
        const statuses = loadHealth
          ? await Promise.all(next.map(async ({ id }) => [id, await api.health(id)] as const))
          : []
        if (request === started) {
          setTools(next)
          setHealth(Object.fromEntries(statuses))
          setFailed(false)
        }
      } catch {
        if (request === started) setFailed(true)
      }
    }
    void load()
    const stop = api.onChanged(() => void load())
    return () => { request++; stop() }
  }, [loadHealth])
  return { tools, health, failed }
}
