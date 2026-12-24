import { useFlagStore } from '../context/flag/flagStore'
import { useSettingsStore } from '../stores/settingsStore'
import { highlightSettingsText, SecondaryButton } from './SettingsComponents'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { detectShortcutPlatform, platformKeyLabel } from '../../shared/shortcutPlatform'
import { Fragment, useState, useRef, useEffect } from 'react'
import { useInlineConfirmation } from '../ui/useInlineConfirmation'
import { useHostWindow } from '../lib/hostWindow'
import { useUIStore } from '../stores/uiStore'
import { btn } from '../ui/Modal'
import { SHORTCUT_GROUPS, shortcutGroup } from './shortcutGroups'
import { useT } from '../i18n'
import {
  clearShortcut,
  assignShortcut,
  findShortcutConflict,
  resetAllShortcuts,
  setShortcut,
  useResolvedShortcuts,
} from '../stores/shortcutStore'
import {
  SHORTCUT_ACTIONS,
  defaultShortcutFor,
  type ShortcutAction,
  type StoredShortcut,
} from '../../shared/types'
import { shortcutLabel } from '../../shared/i18n/labels'
import { ShortcutRecorder } from './ShortcutRecorder'
import { ArrowCounterClockwise, X } from '@phosphor-icons/react'
import { Tooltip } from '../ui/Tooltip'
import { useSettingsSearch, settingsAnchorMatches } from './SettingsSearchContext'

type ShortcutConflictValue = {
  action: ShortcutAction
  owner: ShortcutAction
  shortcut: StoredShortcut
}
function ShortcutConflict({
  value,
  onCancel,
  onLeave,
  onConfirm,
}: {
  value: ShortcutConflictValue
  onCancel: () => void
  onLeave: () => void
  onConfirm: () => void
}) {
  const t = useT()
  const { root, cancel, onBlur } = useInlineConfirmation({ open: true, onCancel, onLeave })
  const sentence = t('settings:keyboardShortcuts.controls.conflict.used', {
    key: platformKeyLabel(value.shortcut, detectShortcutPlatform()),
    owner: shortcutLabel(value.owner),
  })
  const question = t('settings:keyboardShortcuts.controls.conflict.question', {
    action: shortcutLabel(value.action),
    owner: shortcutLabel(value.owner),
  })
  return (
    <div
      ref={root}
      role="group"
      aria-label={`${sentence} ${question}`}
      onBlur={onBlur}
      data-settings-confirm
      className="settings-shortcut-conflict"
    >
      <p className="flex-1 min-w-0">
        <strong className="font-semibold text-primary">{sentence}</strong> {question}
      </p>
      <div className="flex shrink-0 gap-2">
        <button
          ref={cancel}
          data-focus-default
          className={`${btn.secondary} !h-7 !px-2.5 !text-[12.5px] focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-[var(--border-focus)]`}
          onClick={onCancel}
        >
          {t('settings:common.cancel')}
        </button>
        <button
          className={`${btn.primary} !h-7 !px-2.5 !text-[12.5px] whitespace-nowrap`}
          onClick={onConfirm}
        >
          {t('settings:keyboardShortcuts.controls.conflict.use', {
            action: shortcutLabel(value.action),
          })}
        </button>
      </div>
    </div>
  )
}

export function ShortcutSettings() {
  const t = useT()
  const shortcuts = useResolvedShortcuts()
  const [conflict, setConflict] = useState<ShortcutConflictValue>()
  const moved = useUIStore((state) => state.shortcutMoves)
  const setMoved = (
    update:
      | Partial<Record<ShortcutAction, string>>
      | ((
          previous: Partial<Record<ShortcutAction, string>>
        ) => Partial<Record<ShortcutAction, string>>)
  ) =>
    useUIStore.setState((state) => ({
      shortcutMoves: typeof update === 'function' ? update(state.shortcutMoves) : update,
    }))
  const { win, doc } = useHostWindow()
  const [completed, setCompleted] = useState<Partial<Record<ShortcutAction, number>>>({})
  const focusFrame = useRef<number>()
  useEffect(
    () => () => {
      if (focusFrame.current !== undefined) win.cancelAnimationFrame(focusFrame.current)
    },
    [win]
  )
  const returnFocus = (action: ShortcutAction) => {
    if (focusFrame.current !== undefined) win.cancelAnimationFrame(focusFrame.current)
    focusFrame.current = win.requestAnimationFrame(() => {
      focusFrame.current = undefined
      doc
        .querySelector<HTMLElement>(`[data-shortcut-action="${action}"] [data-shortcut-recorder]`)
        ?.focus()
    })
  }
  const cancelConflict = (action: ShortcutAction, keepRecording: boolean) => {
    setConflict(undefined)
    if (keepRecording) returnFocus(action)
    else setCompleted((previous) => ({ ...previous, [action]: (previous[action] ?? 0) + 1 }))
  }
  const record = (action: ShortcutAction, shortcut: StoredShortcut) => {
    const owner = findShortcutConflict(action, shortcut)
    if (owner) {
      setConflict({ action, owner, shortcut })
      return false
    }
    setShortcut(action, shortcut)
    setMoved((previous) => ({ ...previous, [action]: undefined }))
    return true
  }
  const search = useSettingsSearch()
  const { query } = search
  const captureOn = useSettingsStore(state => state.optimizationCapture?.enabled)
  const serverCaptureOn = useFlagStore(state => state.server?.settings.enabled)
  const visibleActions = SHORTCUT_ACTIONS.filter((action) =>
    (action !== 'contextFlag' || captureOn || serverCaptureOn) && settingsAnchorMatches(
      action.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
      search
    )
  )

  return (
    <div data-anchor="keyboard-shortcuts" className="flex flex-col gap-0">
      {SHORTCUT_GROUPS.filter((group) =>
        visibleActions.some((action) => shortcutGroup(action) === group)
      ).map((group) => (
        <Fragment key={group}>
          <h4 data-anchor={`shortcuts-${group}`} className="settings-subheading">
            {t(`settings:keyboardShortcuts.groups.${group}`)}
          </h4>
          {visibleActions
            .filter((action) => shortcutGroup(action) === group)
            .map((action) => (
              <div
                key={action}
                data-srow
                data-testid={`shortcut-${action}`}
                data-shortcut-action={action}
                data-anchor={action.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}
                className="settings-shortcut-row"
              >
                <div>
                  <span className="text-sm font-normal text-primary">
                    {highlightSettingsText(shortcutLabel(action), query)}
                  </span>
                  {moved[action] && !shortcuts[action].key && (
                    <p className="text-[12.5px] text-muted">{moved[action]}</p>
                  )}
                  {action === 'toggleTool' && detectShortcutPlatform() === 'darwin' && (
                    <p className="text-[12.5px] text-muted">
                      {t('settings:keyboardShortcuts.toggleToolNote', {
                        key: platformKeyLabel(defaultShortcutFor(action, 'darwin'), 'darwin'),
                      })}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <ShortcutRecorder
                    key={`${action}:${completed[action] ?? 0}`}
                    suspended={!!conflict}
                    pending={conflict?.action === action ? conflict.shortcut : undefined}
                    currentShortcut={shortcuts[action]}
                    onRecord={(shortcut) => record(action, shortcut)}
                  />
                  <Tooltip label={t('settings:keyboardShortcuts.controls.disable')}>
                    <button
                      onClick={() => clearShortcut(action)}
                      disabled={!shortcuts[action].key}
                      className="w-7 h-7 flex items-center justify-center rounded-[7px] hover:bg-hover text-secondary hover:text-primary disabled:opacity-30 disabled:hover:bg-transparent"
                      aria-label={t('settings:keyboardShortcuts.controls.disable')}
                    >
                      <X size={12} />
                    </button>
                  </Tooltip>
                  <Tooltip label={t('settings:keyboardShortcuts.controls.reset')}>
                    <button
                      onClick={() =>
                        record(action, defaultShortcutFor(action, detectShortcutPlatform()))
                      }
                      className="w-7 h-7 flex items-center justify-center rounded-[7px] hover:bg-hover text-secondary hover:text-primary"
                      aria-label={t('settings:keyboardShortcuts.controls.reset')}
                    >
                      <ArrowCounterClockwise size={12} />
                    </button>
                  </Tooltip>
                </div>
                {conflict?.action === action && (
                  <ShortcutConflict
                    value={conflict}
                    onCancel={() => cancelConflict(action, true)}
                    onLeave={() => cancelConflict(action, false)}
                    onConfirm={() => {
                      assignShortcut(action, conflict.shortcut)
                      setMoved((previous) => ({
                        ...previous,
                        [action]: undefined,
                        [conflict.owner]: t('settings:keyboardShortcuts.controls.conflict.moved', {
                          key: platformKeyLabel(conflict.shortcut, detectShortcutPlatform()),
                          action: shortcutLabel(action),
                        }),
                      }))
                      setCompleted((previous) => ({
                        ...previous,
                        [action]: (previous[action] ?? 0) + 1,
                      }))
                      setConflict(undefined)
                      returnFocus(action)
                    }}
                  />
                )}
              </div>
            ))}
        </Fragment>
      ))}
    </div>
  )
}

export function ShortcutResetButton() {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <SecondaryButton size="regular" onClick={() => setOpen(true)}>
        {t('settings:keyboardShortcuts.controls.resetAll')}
      </SecondaryButton>
      {open && (
        <ConfirmDialog
          title={t('settings:keyboardShortcuts.controls.resetTitle')}
          confirmLabel={t('settings:keyboardShortcuts.controls.resetConfirm')}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            resetAllShortcuts()
            useUIStore.setState({ shortcutMoves: {} })
            setOpen(false)
          }}
        >
          <p>{t('settings:keyboardShortcuts.controls.resetAllBody')}</p>
        </ConfirmDialog>
      )}
    </>
  )
}
