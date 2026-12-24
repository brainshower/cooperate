import { ServerMark, useServedSettings } from './SideMark'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Trans } from 'react-i18next'
import type { CaptureFolderNote, CaptureOverview, OptimizationCaptureSettings as CaptureSettings } from '../../shared/optimizationCapture'
import { BRAND } from '../../shared/brand'
import { useT } from '../i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import { useSettingsStore } from '../stores/settingsStore'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { CaptureStatistics, captureDateTime, captureSize } from './CaptureStatistics'
import { SecondaryButton, Select, SettingRow, TextInput, Toggle } from './SettingsComponents'
import { SettingsGroup } from './SettingsGroup'
import { SettingsNotice } from './SettingsNotice'

const daysOptions = [7, 14, 30, 60, 90]
const sizeOptions = [1, 2, 5, 10, 20].map(size => size * 1e9)
const markedText = { b: <b className="font-semibold text-primary" /> }
const lastServerCapture = new Map<string, CaptureOverview>()

function optionsWithCustom(options: number[], current: number, label: (value: number) => string) {
  return (options.includes(current) ? options : [current, ...options]).map(value => ({ value: String(value), label: label(value) }))
}

function folderClearError(t: ReturnType<typeof useT>, names: string[], count = names.length) {
  if (!count) return undefined
  const preview = names.slice(0, 3)
  if (count > preview.length) preview.push(t('settings:advanced.capture.clear.more', { count: count - preview.length }))
  return t('settings:advanced.capture.clear.partial', { count, files: preview.join(', ') })
}

function JournalFolderDetails({ folder, notes }: { folder: string | null; notes: CaptureFolderNote[] }) {
  return <>
    <span className="settings-capture-path">{folder}</span>
    {notes.map(note => <SettingsNotice key={note.kind} tone={note.kind === 'git-remote' ? 'info' : 'warning'} className="settings-capture-folder-note">
      {note.kind === 'in-workspace'
        ? <Trans ns="settings" i18nKey="advanced.capture.notes.inWorkspace" values={{ workspace: note.workspace }} components={markedText} />
        : note.kind === 'cloud-sync'
          ? <Trans ns="settings" i18nKey="advanced.capture.notes.cloudSync" values={{ provider: note.provider }} components={markedText} />
          : <Trans ns="settings" i18nKey="advanced.capture.notes.gitRemote" components={markedText} />}
    </SettingsNotice>)}
  </>
}

export function OptimizationCaptureSettings() {
  const t = useT()
  const local = useSettingsStore(state => state.optimizationCapture)
  const setSetting = useSettingsStore(state => state.setSetting)
  const served = useServedSettings()
  const [serverSnapshot, setServerSnapshot] = useState<{ serverId: string; view: CaptureOverview | null }>()
  const serverId = served?.serverId
  const serverView = !serverId ? null : serverSnapshot?.serverId === serverId ? serverSnapshot.view : lastServerCapture.get(serverId)
  const updateServerView = useCallback((id: string, snapshot: CaptureOverview | null) => {
    if (snapshot) lastServerCapture.set(id, snapshot)
    else lastServerCapture.delete(id)
    setServerSnapshot({ serverId: id, view: snapshot })
  }, [])
  useEffect(() => {
    const id = served?.workspaceId
    if (!id || !serverId || !served.reachable) return
    let alive = true
    const refresh = () => {
      void window.electronAPI.captureServer(id, 'get', []).then(snapshot => {
        if (alive) updateServerView(serverId, snapshot as CaptureOverview | null)
      }).catch(() => {})
    }
    refresh()
    const unsubscribe = window.electronAPI.onCaptureServerChanged?.(workspaceId => { if (workspaceId === id) refresh() })
    const timer = setInterval(refresh, 1500)
    return () => { alive = false; unsubscribe?.(); clearInterval(timer) }
  }, [served?.workspaceId, served?.reachable, serverId, updateServerView])
  const [view, setView] = useState<CaptureOverview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'switch' | 'folder'>()
  const [confirm, setConfirm] = useState(false)
  const [notDeleted, setNotDeleted] = useState<string[]>([])
  const update = (patch: Partial<CaptureSettings>) => setSetting('optimizationCapture', { ...local, ...patch })

  useEffect(() => {
    let alive = true
    const refresh = () => {
      void window.electronAPI.captureGet?.().then(value => { if (alive) setView(value) }).catch(() => {})
    }
    refresh()
    const timer = local.enabled ? setInterval(refresh, 1000) : undefined
    return () => { alive = false; clearInterval(timer) }
  }, [local.enabled, local.folder, local.retentionDays, local.sizeCapBytes])

  const paused = local.enabled && view?.status === 'paused'
  const serverPaused = serverView?.status === 'paused'
  const chooseFolder = async (owner: 'switch' | 'folder') => {
    setError(undefined)
    setBusy(true)
    try {
      const picked = await window.electronAPI.capturePick()
      if (picked === 'unwritable') setError(owner)
      if (picked === 'selected') {
        const current = await window.electronAPI.captureGet()
        setView(current)
        if (current) useSettingsStore.setState({ optimizationCapture: current.settings })
      }
    } catch { setError(owner) }
    finally { setBusy(false) }
  }
  const toggle = (enabled: boolean) => {
    setError(undefined)
    if (enabled && !local.folder) { void chooseFolder('switch'); return }
    update({ enabled })
  }
  const clear = async () => {
    setConfirm(false)
    setNotDeleted([])
    setBusy(true)
    try {
      setNotDeleted(await window.electronAPI.captureClear())
      setView(await window.electronAPI.captureGet())
    } finally { setBusy(false) }
  }

  const switchLabel = t('settings:advanced.capture.switch.label')
  const localSwitchLabel = serverView && served ? t('settings:advanced.capture.thisComputer.label') : switchLabel
  const switchDescription = t('settings:advanced.capture.switch.description')
  const folderError = t('settings:advanced.capture.folder.notWritable')
  const folderNotes = view?.settings.folder === local.folder ? view?.notes ?? [] : []
  return <>
    <h4 className="settings-subheading">{switchLabel}</h4>
    {serverPaused && served
      ? <SettingsNotice tone="warning" className="settings-capture-paused">
          <Trans ns="settings" i18nKey="advanced.capture.pausedServer" values={{ server: served.serverName }} components={markedText} />
        </SettingsNotice>
      : serverView && served
      ? <p className="max-w-[620px] mb-2.5 text-[13px] leading-[19.5px] text-secondary">
          {t('settings:advanced.capture.introJoined', { server: served.serverName })}
        </p>
      : paused
      ? <SettingsNotice tone="warning" className="settings-capture-paused">
          <Trans ns="settings" i18nKey="advanced.capture.paused" components={markedText} />
        </SettingsNotice>
      : <p className="max-w-[620px] mb-2.5 text-[13px] leading-[19.5px] text-secondary">{t('settings:advanced.capture.intro')}</p>}
    <SettingsGroup>
      {serverView && served && <ServerCaptureRows key={served.serverId} workspaceId={served.workspaceId}
        server={served.serverName} reachable={served.reachable} view={serverView}
        changeView={snapshot => updateServerView(served.serverId, snapshot)} />}
      {serverView && paused && <SettingsNotice tone="warning" className="settings-capture-paused">
        <Trans ns="settings" i18nKey="advanced.capture.paused" components={markedText} />
      </SettingsNotice>}
      <SettingRow anchor="optimization-capture-switch" label={localSwitchLabel}
        description={serverView && served ? t('settings:advanced.capture.thisComputer.description') : local.enabled ? switchDescription : switchDescription + ' ' + t('settings:advanced.capture.switch.offByDefault')}
        error={error === 'switch' ? folderError : undefined}>
        <Toggle label={localSwitchLabel} checked={local.enabled} disabled={busy} onChange={toggle} />
      </SettingRow>
      {local.enabled && <>
        <SettingRow anchor="optimization-capture-status" label={t('settings:advanced.capture.status.label')}>
          <div className="inline-flex items-center gap-2 text-[13px] text-secondary" role="status">
            <span className={`connection-dot ${paused ? 'connection-dot-waiting' : 'connection-dot-connected'}`} />
            {t(paused ? 'settings:advanced.capture.status.paused' : 'settings:advanced.capture.status.recording')}
          </div>
        </SettingRow>
        <CaptureStatistics collected={view?.collected ?? null} paused={paused} sizeCap={local.sizeCapBytes}
          read={() => window.electronAPI.captureStatistics()} />
        <SettingRow anchor="optimization-capture-folder" label={t('settings:advanced.capture.folder.label')}
          error={error === 'folder' ? folderError : undefined}
          hint={<JournalFolderDetails folder={local.folder} notes={folderNotes} />}>
          <div className="flex flex-wrap gap-2">
            <SecondaryButton size="regular" onClick={() => void chooseFolder('folder')} disabled={busy}>{t('settings:advanced.capture.folder.change')}</SecondaryButton>
            <SecondaryButton size="regular" onClick={() => void window.electronAPI.captureReveal()} disabled={paused || busy}>{fileManagerLabel(t)}</SecondaryButton>
          </div>
        </SettingRow>
        <SettingRow anchor="optimization-capture-keep-for" label={t('settings:advanced.capture.keepFor.label')}>
          <Select ariaLabel={t('settings:advanced.capture.keepFor.label')} value={String(local.retentionDays)}
            onChange={value => update({ retentionDays: Number(value) })}
            options={optionsWithCustom(daysOptions, local.retentionDays, count => t('settings:advanced.capture.keepFor.option', { count }))} />
        </SettingRow>
        <SettingRow anchor="optimization-capture-size-cap" label={t('settings:advanced.capture.sizeCap.label')}>
          <Select ariaLabel={t('settings:advanced.capture.sizeCap.label')} value={String(local.sizeCapBytes)}
            onChange={value => update({ sizeCapBytes: Number(value) })}
            options={optionsWithCustom(sizeOptions, local.sizeCapBytes, size => t('settings:advanced.capture.sizeCap.option', { size: new Intl.NumberFormat().format(size / 1e9) }))} />
        </SettingRow>
        {view?.lastCleanup && <SettingRow anchor="optimization-capture-last-cleanup" label={t('settings:advanced.capture.lastCleanup.label')}>
          <div className="text-right text-[13px] text-secondary">
            <div>{captureDateTime(view.lastCleanup.at)}</div>
            <div>{t('settings:advanced.capture.lastCleanup.removed', { count: view.lastCleanup.days, size: captureSize(view.lastCleanup.bytes) })}</div>
          </div>
        </SettingRow>}
        <SettingRow anchor="optimization-capture-clear" label={t('settings:advanced.capture.clear.label')}
          error={folderClearError(t, notDeleted)}>
          <SecondaryButton size="regular" disabled={paused || busy} onClick={() => { setNotDeleted([]); setConfirm(true) }}>
            {t('settings:advanced.capture.clear.button')}
          </SecondaryButton>
        </SettingRow>
      </>}
    </SettingsGroup>
    {confirm && <ConfirmDialog title={t('settings:advanced.capture.clear.confirmTitle')}
      confirmLabel={t('settings:advanced.capture.clear.confirm')} onCancel={() => setConfirm(false)} onConfirm={() => void clear()}>
      {t('settings:advanced.capture.clear.confirmBody', { size: captureSize(view?.collected?.bytes ?? 0) })}
    </ConfirmDialog>}
  </>
}

function ServerCaptureRows({ workspaceId, server, reachable, view, changeView }: {
  workspaceId: string
  server: string
  reachable: boolean
  view: CaptureOverview
  changeView: (value: CaptureOverview | null) => void
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [folder, setFolder] = useState('')
  const [folderError, setFolderError] = useState(false)
  // The row whose change the server didn't save, for any reason other than a refused folder.
  const [notSaved, setNotSaved] = useState<'switch' | 'folder' | 'keepFor' | 'sizeCap'>()
  const [checkingFolder, setCheckingFolder] = useState(false)
  const folderEditor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (editing && !checkingFolder && reachable) folderEditor.current?.querySelector('input')?.focus()
  }, [checkingFolder, editing, reachable])
  const [clearing, setClearing] = useState(false)
  const [clearRunning, setClearRunning] = useState(false)
  const [notDeleted, setNotDeleted] = useState<{ names: string[]; count: number }>()
  const api = (method: 'get' | 'set' | 'statistics' | 'clear', args: unknown[] = []) =>
    window.electronAPI.captureServer(workspaceId, method, args)
  const refresh = async () => changeView(await api('get') as CaptureOverview | null)
  const settings = view.settings
  const paused = view.status === 'paused'
  const unreachable = !reachable ? t('settings:serverSide.unreachable', { server }) : undefined
  async function update(patch: Partial<CaptureSettings>, row: NonNullable<typeof notSaved>) {
    if (patch.folder !== undefined) setCheckingFolder(true)
    try {
      const result = await api('set', [patch]).catch(() => null) as { ok?: boolean; code?: string } | null
      if (!result?.ok) {
        // Only the server's refusal of the folder is a folder error (REQ-041 AC2).
        const refusedFolder = patch.folder !== undefined && result?.code === 'unwritable'
        setFolderError(refusedFolder)
        setNotSaved(refusedFolder ? undefined : row)
        return
      }
      setEditing(false)
      setFolderError(false)
      setNotSaved(undefined)
      await refresh()
    } finally { setCheckingFolder(false) }
  }
  async function clear() {
    setClearing(false)
    setClearRunning(true)
    try {
      const reply = await api('clear') as { notDeleted?: { names: string[]; count: number } } | null
      setNotDeleted(reply?.notDeleted)
      await refresh()
    } finally { setClearRunning(false) }
  }
  function chooseFolder() {
    setEditing(true)
    setFolderError(false)
    setNotSaved(undefined)
    setFolder(settings.folder ?? ('~/' + BRAND.name + ' Harness Journal'))
  }
  function cancelFolder() {
    setEditing(false)
    setFolderError(false)
    if (notSaved === 'folder') setNotSaved(undefined)
  }
  const switchLabel = t('settings:advanced.capture.switch.label')
  const folderLabel = t('settings:advanced.capture.folder.label')
  const folderMessage = t('settings:advanced.capture.folder.notWritableServer', { server })
  const notSavedMessage = t('settings:advanced.capture.serverNotSaved', { server })
  const rowError = (row: NonNullable<typeof notSaved>) => notSaved === row ? notSavedMessage : undefined
  const mark = (label: string) => <>{label}<ServerMark server={server} /></>
  const statusLabel = t('settings:advanced.capture.status.label')
  const keepForLabel = t('settings:advanced.capture.keepFor.label')
  const sizeCapLabel = t('settings:advanced.capture.sizeCap.label')
  const cleanupLabel = t('settings:advanced.capture.lastCleanup.label')
  const clearLabel = t('settings:advanced.capture.clear.label')
  return <>
    <SettingRow anchor="optimization-capture-server-switch" label={switchLabel}
      labelContent={mark(switchLabel)}
      unreachableReason={unreachable}
      description={t('settings:advanced.capture.switch.descriptionServer', { server })}
      error={rowError('switch')}>
      <Toggle label={switchLabel} checked={settings.enabled}
        onChange={enabled => enabled && !settings.folder ? chooseFolder() : void update({ enabled }, 'switch')} />
    </SettingRow>
    {settings.enabled && <>
      <SettingRow anchor="optimization-capture-server-status" label={statusLabel} labelContent={mark(statusLabel)} unreachableReason={unreachable}
        description={t('settings:advanced.capture.status.descriptionServer', { server })}>
        <span role="status" className="inline-flex items-center gap-2 text-[13px] text-secondary">
          <span className={`connection-dot ${paused ? 'connection-dot-waiting' : 'connection-dot-connected'}`} />
          {t(paused ? 'settings:advanced.capture.status.paused' : 'settings:advanced.capture.status.recording')}
        </span>
      </SettingRow>
      <CaptureStatistics collected={view.collected} sizeCap={settings.sizeCapBytes} paused={paused} server={server} unreachable={unreachable}
        read={async () => await api('statistics') as CaptureOverview['collected']} />
    </>}
    {(settings.enabled || editing) && <SettingRow anchor="optimization-capture-server-folder" label={folderLabel} labelContent={mark(folderLabel)} stacked={editing}
      unreachableReason={unreachable}
      description={t('settings:advanced.capture.folder.descriptionServer', { server })}
      error={folderError ? folderMessage : rowError('folder')}
      hint={!editing && <JournalFolderDetails folder={settings.folder} notes={view.notes} />}>
      {editing ? <div ref={folderEditor} className="flex items-center gap-2" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelFolder() }
      }}>
        <TextInput value={folder} ariaLabel={folderLabel} invalid={folderError} onChange={setFolder}
          disabled={checkingFolder} layoutClassName="flex-1 px-[11px]" className="font-mono"
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); void update({ folder, enabled: true }, 'folder') }
          }} />
        <SecondaryButton size="regular" disabled={checkingFolder} onClick={() => void update({ folder, enabled: true }, 'folder')}>
          {t('settings:advanced.capture.folder.useFolder')}
        </SecondaryButton>
        <SecondaryButton size="regular" disabled={checkingFolder} onClick={cancelFolder}>{t('common:actions.cancel')}</SecondaryButton>
      </div> : <SecondaryButton size="regular" onClick={chooseFolder}>{t('settings:advanced.capture.folder.change')}</SecondaryButton>}
    </SettingRow>}
    {settings.enabled && <>
      <SettingRow anchor="optimization-capture-server-keep-for" label={keepForLabel} labelContent={mark(keepForLabel)} unreachableReason={unreachable}
        description={t('settings:advanced.capture.keepFor.descriptionServer', { server })} error={rowError('keepFor')}>
        <Select ariaLabel={t('settings:advanced.capture.keepFor.label')} value={String(settings.retentionDays)}
          onChange={value => void update({ retentionDays: Number(value) }, 'keepFor')}
          options={optionsWithCustom(daysOptions, settings.retentionDays, count => t('settings:advanced.capture.keepFor.option', { count }))} />
      </SettingRow>
      <SettingRow anchor="optimization-capture-server-size-cap" label={sizeCapLabel} labelContent={mark(sizeCapLabel)} unreachableReason={unreachable}
        error={rowError('sizeCap')}>
        <Select ariaLabel={t('settings:advanced.capture.sizeCap.label')} value={String(settings.sizeCapBytes)}
          onChange={value => void update({ sizeCapBytes: Number(value) }, 'sizeCap')}
          options={optionsWithCustom(sizeOptions, settings.sizeCapBytes, size => t('settings:advanced.capture.sizeCap.option', { size: new Intl.NumberFormat().format(size / 1e9) }))} />
      </SettingRow>
      {view.lastCleanup && <SettingRow anchor="optimization-capture-server-last-cleanup" label={cleanupLabel} labelContent={mark(cleanupLabel)} unreachableReason={unreachable}>
        <div className="text-right text-[13px] text-secondary">
          <div>{captureDateTime(view.lastCleanup.at)}</div>
          <div>{t('settings:advanced.capture.lastCleanup.removed', { count: view.lastCleanup.days, size: captureSize(view.lastCleanup.bytes) })}</div>
        </div>
      </SettingRow>}
      <SettingRow anchor="optimization-capture-server-clear" label={clearLabel} labelContent={mark(clearLabel)} unreachableReason={unreachable}
        error={notDeleted && folderClearError(t, notDeleted.names, notDeleted.count)}>
        <SecondaryButton size="regular" disabled={paused || clearRunning} onClick={() => { setNotDeleted(undefined); setClearing(true) }}>{t('settings:advanced.capture.clear.button')}</SecondaryButton>
      </SettingRow>
    </>}
    {clearing && reachable && <ConfirmDialog title={t('settings:advanced.capture.clear.confirmTitle')}
      confirmLabel={t('settings:advanced.capture.clear.confirm')} onCancel={() => setClearing(false)}
      onConfirm={() => { void clear().catch(() => {}) }}>
      {t('settings:advanced.capture.clear.confirmBodyServer', { server, size: captureSize(view.collected?.bytes ?? 0) })}
    </ConfirmDialog>}
  </>
}
