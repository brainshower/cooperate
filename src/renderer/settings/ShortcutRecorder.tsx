import { useHostWindow } from '../lib/hostWindow'
import { useT } from '../i18n'
import { useUIStore } from '../stores/uiStore'
import { useState, useEffect, useCallback } from 'react'
import { normaliseShortcutKey, type StoredShortcut } from '../../shared/types'
import { detectShortcutPlatform, platformKeyLabel } from '../../shared/shortcutPlatform'

interface ShortcutRecorderProps {
  currentShortcut: StoredShortcut
  onRecord: (shortcut: StoredShortcut) => boolean | void
  suspended?: boolean
  pending?: StoredShortcut
}

export function ShortcutRecorder({
  currentShortcut,
  onRecord,
  suspended = false,
  pending,
}: ShortcutRecorderProps) {
  const t = useT()
  const { win, doc } = useHostWindow()
  const [isRecording, setIsRecording] = useState(false)
  useEffect(() => {
    if (pending) setIsRecording(true)
  }, [pending])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!isRecording || suspended || doc.querySelector('[role="menu"], [data-model-picker]'))
        return

      e.preventDefault()
      e.stopImmediatePropagation()

      // A bare Escape cancels recording. Escape with a modifier is a chord the
      // user may be recording (Release to Canvas is ⌘Esc); it falls
      // through to the modifier rule below, so ⇧Esc alone neither records nor
      // cancels.
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setIsRecording(false)
        return
      }

      // Ignore bare modifier keys
      if (['Meta', 'Shift', 'Alt', 'Control'].includes(e.key)) return

      // Require at least one modifier
      if (!e.metaKey && !e.ctrlKey && !e.altKey) return

      const shortcut: StoredShortcut = {
        key: normaliseShortcutKey(e.key, e.code, e),
        command: e.metaKey,
        shift: e.shiftKey,
        option: e.altKey,
        control: e.ctrlKey,
      }

      if (onRecord(shortcut) !== false) setIsRecording(false)
    },
    [isRecording, onRecord, suspended, doc]
  )

  useEffect(() => {
    if (isRecording && !suspended) {
      useUIStore.setState({ shortcutRecording: true })
      window.electronAPI?.windowSwitcherRecording?.(true)
      win.addEventListener('keydown', handleKeyDown, true)
      return () => {
        win.removeEventListener('keydown', handleKeyDown, true)
        useUIStore.setState({ shortcutRecording: false })
        window.electronAPI?.windowSwitcherRecording?.(false)
      }
    }
  }, [isRecording, handleKeyDown, win, suspended])

  // Click outside cancels
  useEffect(() => {
    if (!isRecording || suspended) return
    const handleClick = () => setIsRecording(false)
    // Defer so the click that started recording doesn't immediately cancel
    const timer = setTimeout(() => doc.addEventListener('click', handleClick), 100)
    return () => {
      clearTimeout(timer)
      doc.removeEventListener('click', handleClick)
    }
  }, [isRecording, doc, suspended])

  return (
    <>
      <button
        data-testid="shortcut-recorder"
        data-shortcut-recorder
        onClick={(e) => {
          e.stopPropagation()
          setIsRecording(true)
        }}
        className={`min-w-[92px] h-[30px] px-2.5 font-medium rounded-[7px] border transition-colors text-center ${
          isRecording
            ? 'bg-surface-5 border-focus-blue text-focus-blue text-[12.5px] font-sans'
            : `bg-surface-5 border-subtle text-[13px] font-mono ${currentShortcut.key ? 'text-primary' : 'text-muted'} hover:bg-hover`
        }`}
      >
        {pending
          ? platformKeyLabel(pending, detectShortcutPlatform())
          : isRecording
            ? t('settings:keyboardShortcuts.controls.recorder.recording')
            : platformKeyLabel(currentShortcut, detectShortcutPlatform()) ||
              t('settings:keyboardShortcuts.controls.recorder.none')}
      </button>
      {isRecording && (
        <button
          type="button"
          className="inline-flex h-7 items-center px-2.5 rounded-[7px] text-[12.5px] font-medium text-secondary hover:text-primary"
          onClick={(event) => {
            event.stopPropagation()
            setIsRecording(false)
          }}
        >
          {t('settings:common.cancel')}
        </button>
      )}
    </>
  )
}
