import React, { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useCanvasStoreApi, useCanvasStoreContext } from '../stores/CanvasStoreContext'
import { t } from '../../shared/i18n'
export function ArrangeDialog() {
  const prompt = useCanvasStoreContext((s) => s.arrangePrompt)
  const api = useCanvasStoreApi()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    el.querySelector('button')?.focus()
    return () => el.close()
  }, [prompt])
  if (!prompt) return null
  function close() {
    api.setState({ arrangePrompt: null })
  }
  return createPortal(
    <dialog
      className="section-dialog"
      ref={dialog}
      aria-label={prompt.title}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{ width: 420 }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          close()
          prompt.accept()
        }}
      >
        <strong>{prompt.title}</strong>
        <p style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>{prompt.body}</p>
        <footer>
          <button type="button" onClick={close}>
            {t('canvas:section.cancel')}
          </button>
          <button type="submit">{t('canvas:section.arrange')}</button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
