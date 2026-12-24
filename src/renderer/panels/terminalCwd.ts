import { useEffect, useRef, useState } from 'react'
import { terminalRegistry } from '../lib/terminal/terminalRegistry'

export function useTerminalCwd(panelId: string, focused: boolean, retryKey: number, epoch: number): string | undefined {
  const [cwd, setCwd] = useState<string>()
  const refreshRef = useRef<(() => void) | null>(null)
  useEffect(() => { setCwd(undefined) }, [panelId])
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let request = 0
    const refresh = async () => {
      const ptyId = terminalRegistry.getEntry(panelId)?.ptyId
      if (!ptyId) return
      const sequence = ++request
      try {
        const next = await window.electronAPI.terminalGetCwd(ptyId)
        if (!cancelled && sequence === request && next) setCwd(next)
      } catch { /* Retain the last known working folder. */ }
    }
    refreshRef.current = () => { void refresh() }
    void refresh()
    const unsubscribe = window.electronAPI.onTerminalData?.((ptyId) => {
      if (ptyId !== terminalRegistry.getEntry(panelId)?.ptyId) return
      clearTimeout(timer)
      timer = setTimeout(() => { void refresh() }, 250)
    })
    const focus = () => { void refresh() }
    const panelFocus = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-terminal-panel-id]')?.getAttribute('data-terminal-panel-id') === panelId) focus()
    }
    window.addEventListener('focus', focus)
    document.addEventListener('focusin', panelFocus)
    return () => { refreshRef.current = null; cancelled = true; clearTimeout(timer); unsubscribe?.(); window.removeEventListener('focus', focus); document.removeEventListener('focusin', panelFocus) }
  }, [panelId, retryKey, epoch])
  useEffect(() => {
    if (focused) refreshRef.current?.()
  }, [panelId, focused])
  return cwd
}
