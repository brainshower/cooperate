import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCanvasStoreApi, useCanvasStoreContext } from '../stores/CanvasStoreContext'
import { label, saveName } from './sectionCommands'
import { t } from '../../shared/i18n'
import { nextSectionName } from '../../shared/canvasSections'

type CanvasAnchor = { canvasRef: React.RefObject<HTMLDivElement> }
export function SectionNameDialog({ canvasRef }: CanvasAnchor) {
  const prompt = useCanvasStoreContext((s) => s.sectionPrompt)
  return prompt ? <NameForm canvasRef={canvasRef} initial={prompt.section?.name} /> : null
}
function NameForm({ initial, canvasRef }: CanvasAnchor & { initial?: string }) {
  const api = useCanvasStoreApi()
  const [name, setName] = useState(
    initial ?? t('canvas:section.suggest', { number: api.getState().sections.length + 1 }),
  )
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    field.current!.select()
    return () => el.close()
  }, [])
  function close() {
    api.setState({ sectionPrompt: null })
  }
  const title = label(initial ? 'rename' : 'createTitle')
  return createPortal(
    <dialog
      className="section-dialog"
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim() || !saveName(api, name)) {
            field.current?.focus()
            return
          }
          // A floating dock strip can intercept the new title even when it
          // looks fully visible. Reveal it by panning this camera only.
          const canvas = canvasRef.current
          if (!initial && canvas) {
            const state = api.getState()
            const section = state.sections.find(s => s.id === state.activeSectionId)
            const strip = canvas.closest('[data-dock-stack-id]')?.querySelector(
              ':scope > .titlebar-drag, :scope > .dock-tab-bar-floating',
            )
            if (section) {
              const { zoomLevel: z, viewportOffset: offset } = state
              const inset = strip ? Math.max(0, strip.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top) : 0
              const top = section.bounds.y * z + offset.y - (z < 0.5 ? 38 : 0)
              const left = section.bounds.x * z + offset.x + (z < 0.5 ? 0 : 4)
              const dx = Math.max(0, 8 - left)
              const dy = Math.max(0, inset + 8 - top)
              if (dx || dy) state.setViewportOffset({ x: offset.x + dx, y: offset.y + dy })
            }
          }
          close()
        }}
      >
        <strong>{title}</strong>
        <input ref={field} data-testid="section-name" aria-label={title} value={name} onChange={(e) => setName(nextSectionName(name, e.target.value))} />
        <footer>
          <button type="button" onClick={close}>
            {t('canvas:section.cancel')}
          </button>
          <button type="submit" disabled={!name.trim()}>
            {t('canvas:section.save')}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
