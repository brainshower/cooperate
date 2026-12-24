// =============================================================================
// The server's settings.json, edited on this screen (Always-On Server REQ-026,
// Q-25's second button; Build Spec C-18 GAP-B5, GAP-B6).
//
// It opens here, under Advanced › Settings file, not as a panel: a panel would
// join the workspace's shared layout, where the server's own window can't open
// a file outside the workspace (GAP-B6). Read and saved through the server's
// `settings` service, so nothing else on the server is reached. A save applies
// the S keys that changed; every other key stays as the server has it, and one
// line says which and why (GAP-B5: parked for Matt, built meanwhile).
// =============================================================================

import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { SecondaryButton } from './SettingsComponents'
import type { ServedSettingsFileSave } from '../../shared/types'

interface Props {
  workspaceId: string
  serverName: string
  onClose: () => void
}

type Line = { tone: 'muted' | 'waiting'; text: string } | null

const REASONS = ['server-only', 'not-served', 'refused', 'unknown'] as const

/** The one line after a save: what was applied, and which keys weren't and why. */
export function saveLine(save: ServedSettingsFileSave, server: string, t: ReturnType<typeof useT>): Line {
  if (save.notApplied.length === 0) {
    return { tone: 'muted', text: save.applied.length ? t('settings:serverSide.fileSaved', { server }) : t('settings:serverSide.fileUnchanged') }
  }
  const parts = REASONS.flatMap((reason) => {
    const keys = save.notApplied.filter((entry) => entry.reason === reason).map((entry) => entry.key)
    if (keys.length === 0) return []
    return [t(`settings:serverSide.fileNotApplied.${reason}`, { keys: keys.join(', '), server, count: keys.length })]
  })
  return { tone: 'waiting', text: parts.join(' ') }
}

export function ServerSettingsFile({ workspaceId, serverName, onClose }: Props) {
  const t = useT()
  const [text, setText] = useState<string | null>(null)
  const [line, setLine] = useState<Line>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    window.electronAPI.servedSettingsFileRead?.(workspaceId)
      .then((read) => {
        if (!live) return
        if (typeof read === 'string') setText(read)
        else setLine({ tone: 'waiting', text: t('settings:serverSide.fileUnavailable', { server: serverName }) })
      })
      .catch(() => { if (live) setLine({ tone: 'waiting', text: t('settings:serverSide.fileUnavailable', { server: serverName }) }) })
    return () => { live = false }
  }, [workspaceId, serverName, t])

  const save = async () => {
    if (text === null || !window.electronAPI.servedSettingsFileWrite) return
    setBusy(true)
    try {
      try {
        JSON.parse(text)
      } catch {
        setLine({ tone: 'waiting', text: t('settings:serverSide.fileInvalid') })
        return
      }
      const result = await window.electronAPI.servedSettingsFileWrite(workspaceId, text)
      setLine(saveLine(result, serverName, t))
      // What the server has now: the keys not applied show its values again.
      const read = await window.electronAPI.servedSettingsFileRead?.(workspaceId)
      if (typeof read === 'string' && result.notApplied.length === 0) setText(read)
    } catch {
      setLine({ tone: 'waiting', text: t('settings:serverSide.fileNotSaved', { server: serverName }) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-server-settings-file className="mt-3">
      {text !== null && (
        <textarea
          data-server-settings-text
          aria-label={t('settings:serverSide.openServerJson', { server: serverName })}
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={busy}
          rows={16}
          spellCheck={false}
          autoComplete="off"
          className="w-full bg-surface-5 border border-subtle rounded-[7px] p-2.5 font-mono text-[12px] leading-[18px] text-primary focus:border-focus-blue focus:outline-none"
        />
      )}
      {line && (
        <p data-server-settings-line className={`text-[13px] leading-[19.5px] mt-2 ${line.tone === 'waiting' ? 'text-status-waiting' : 'text-muted'}`}>
          {line.text}
        </p>
      )}
      <div className="flex flex-wrap gap-2.5 mt-2.5">
        {text !== null && (
          <SecondaryButton size="regular" disabled={busy} onClick={() => void save()}>
            <span data-server-settings-save>{t('settings:serverSide.fileSave', { server: serverName })}</span>
          </SecondaryButton>
        )}
        <SecondaryButton size="regular" onClick={onClose}>
          {t('settings:serverSide.fileClose')}
        </SecondaryButton>
      </div>
    </div>
  )
}
