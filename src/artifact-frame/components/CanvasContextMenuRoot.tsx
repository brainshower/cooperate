import { useCallback, useLayoutEffect, useState, type ComponentProps } from 'react'
import { ContextMenu } from 'radix-ui'

// The extension kit and the artifact frame share this root. Closing through
// Radix also dismisses any portaled submenus and releases its focus guards.
export function CanvasContextMenuRoot({ open, onOpenChange, ...props }: ComponentProps<typeof ContextMenu.Root>) {
  const [localOpen, setLocalOpen] = useState(false)
  const visible = open ?? localOpen
  const change = useCallback((next: boolean) => {
    if (open === undefined) setLocalOpen(next)
    onOpenChange?.(next)
  }, [open, onOpenChange])

  useLayoutEffect(() => {
    if (!visible) return
    const dismiss = () => change(false)
    window.addEventListener('cooperate:canvas-zoom-changed', dismiss, { once: true })
    return () => window.removeEventListener('cooperate:canvas-zoom-changed', dismiss)
  }, [visible, change])

  return <ContextMenu.Root {...props} open={visible} onOpenChange={change} />
}
