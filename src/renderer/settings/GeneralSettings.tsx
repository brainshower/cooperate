import { SettingsGroup } from './SettingsGroup'
import { useEffect, useState } from 'react'
import { useT } from '../i18n'
import { useSettingsStore } from '../stores/settingsStore'
import { workspaceColorItems } from '../sidebar/workspaceColors'
import { SettingRow, TextInput, Toggle } from './SettingsComponents'
import { NotificationSettings } from './NotificationSettings'
import { UpdatesSettings } from './UpdatesSettings'
import { KeepAwakeSetting } from './KeepAwakeSetting'
import { ServeSwitchSetting } from './ServeSwitchSetting'
import { ServerComputersSetting } from './ServerComputersSetting'
import { ServerMark, useServedSettings } from './SideMark'
import { useAppStore } from '../stores/appStore'
import type { ServedIdentityAnswer } from '../../shared/types'
import { RELEASE_SERVICE_ADDRESSES, RELEASE_SERVICES_ENABLED } from '../../shared/localBuild'
export function GeneralSettings() {
  const t = useT()
  const store = useSettingsStore()
  const servingOn = store.acceptConnections !== false
  const [name, setName] = useState('')
  const [color, setColor] = useState('')
  const [error, setError] = useState('')
  // A joined workspace in front: your name and colour are the server's (Q-23).
  const served = useServedSettings()
  const workspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const [serverIdentity, setServerIdentity] = useState<ServedIdentityAnswer | null>(null)
  const joinedId = served ? workspaceId : null
  useEffect(() => {
    let active = true
    // Re-read on every change of the server's settings: the field changes only when
    // the server's name or colour did, so typing here isn't overwritten.
    let lastName: string | null = null
    let lastColor: string | null = null
    const read = () => {
      if (joinedId && window.electronAPI.servedIdentityGet) {
        void window.electronAPI.servedIdentityGet(joinedId).then((answer) => {
          if (!active) return
          setServerIdentity(answer)
          if (answer?.reachable) {
            if (answer.displayName !== lastName) setName(answer.displayName)
            if (answer.color !== lastColor) setColor(answer.color)
            lastName = answer.displayName
            lastColor = answer.color
          }
          if (answer) return
          void readOwn()
        })
        return
      }
      setServerIdentity(null)
      void readOwn()
    }
    const readOwn = () => window.electronAPI.actorList().then((actors) => {
      const self = actors.find((actor) => actor.isSelf)
      if (active && self) {
        setName(self.displayName)
        setColor(self.color)
      }
    })
    read()
    const stop = joinedId ? window.electronAPI.onServedSettingsChanged?.(read) : undefined
    return () => {
      active = false
      stop?.()
    }
  }, [joinedId])
  const onServer = joinedId && serverIdentity ? joinedId : null
  const serverUnreachable = !!onServer && serverIdentity?.reachable === false
  const save = () => {
    if (!name.trim() || serverUnreachable) return
    const saving = onServer
      ? window.electronAPI.servedIdentitySet!(onServer, { displayName: name.trim() })
      : window.electronAPI.actorRenameSelf(name.trim())
    void saving.catch(() => setError(t('settings:general.identity.failed')))
  }
  const saveColor = async (next: string) => {
    if (onServer) {
      try {
        await window.electronAPI.servedIdentitySet!(onServer, { color: next })
        setColor(next)
      } catch {
        setError(t('settings:general.identity.failed'))
      }
      return
    }
    const result = await window.electronAPI.actorSetColor(undefined, next)
    if (result.ok) setColor(next)
    else setError(t('settings:general.identity.failed'))
  }
  return (
    <div>
      <SettingsGroup>
        <SettingRow
          anchor="your-name-and-color"
          label={t('settings:general.identity.label')}
          labelContent={onServer && served ? <>{t('settings:general.identity.label')}<ServerMark server={served.serverName} /></> : undefined}
          description={t('settings:general.identity.description')}
          hint={serverUnreachable && served ? t('settings:serverSide.identityUnreachable', { server: served.serverName }) : undefined}
        >
          <div className="flex items-center gap-2.5">
            <TextInput
              value={name}
              onChange={setName}
              onBlur={save}
              disabled={serverUnreachable}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              layoutClassName="w-40 px-[11px]"
            />
            <button
              aria-label={t('settings:general.identity.color')}
              className="w-7 h-7 rounded-lg border border-subtle flex items-center justify-center disabled:opacity-40"
              disabled={serverUnreachable}
              onClick={() => {
                void window.electronAPI
                  .showContextMenu(workspaceColorItems({ color }))
                  .then(async (action) => {
                    if (!action?.startsWith('color:')) return
                    await saveColor(action.slice(6))
                  })
              }}
            >
              <span
                className="w-3.5 h-3.5 rounded-full"
                style={{ background: color || 'var(--text-muted)' }}
              />
            </button>
          </div>
        </SettingRow>
      </SettingsGroup>
      {error && (
        <p role="alert" className="text-[13px] text-status-failed">
          {error}
        </p>
      )}
      <h4 data-anchor="notifications" className="settings-subheading">
        {t('settings:general.groups.notifications')}
      </h4>
      <SettingsGroup>
        <NotificationSettings />
      </SettingsGroup>
      <h4 className="settings-subheading">{t('settings:general.groups.newWorkspaces')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:general.openFiles.label')}
          description={t('settings:general.openFiles.description')}
        >
          <Toggle
            label={t('settings:general.openFiles.label')}
            checked={store.showFileExplorerOnLaunch}
            onChange={(v) => store.setSetting('showFileExplorerOnLaunch', v)}
          />
        </SettingRow>
      </SettingsGroup>
      <h4 className="settings-subheading">{t(RELEASE_SERVICES_ENABLED ? 'settings:general.groups.quitting' : 'settings:general.groups.quittingOnly')}</h4>
      <SettingsGroup>
        <SettingRow
          label={t('settings:general.warnBeforeQuit.label')}
          description={t('settings:general.warnBeforeQuit.description')}
          // While other computers may connect, its warning is where Quit and Keep
          // Server Running is offered (REQ-029 AC7).
          hint={servingOn && <span data-warn-serving className="block text-[13px] leading-[19.5px] text-secondary">{t('settings:general.warnBeforeQuit.serving')}</span>}
        >
          <Toggle
            label={t('settings:general.warnBeforeQuit.label')}
            checked={store.warnBeforeQuit}
            onChange={(v) => store.setSetting('warnBeforeQuit', v)}
          />
        </SettingRow>
        {/* Only while the build uses the release services (shared/localBuild.ts): none today. */}
        {RELEASE_SERVICES_ENABLED && (
          <>
            <div data-anchor="updates">
              <UpdatesSettings />
            </div>
            <SettingRow
              label={t('settings:general.privacy.label')}
              description={t('settings:general.privacy.description')}
            >
              {RELEASE_SERVICE_ADDRESSES.privacyPolicyUrl && (
                <button
                  className="text-link text-sm"
                  onClick={() => void window.electronAPI.openExternalUrl(RELEASE_SERVICE_ADDRESSES.privacyPolicyUrl!)}
                >
                  {t('settings:general.privacy.link')}
                </button>
              )}
            </SettingRow>
          </>
        )}
      </SettingsGroup>
      <h4 className="settings-subheading">{t('settings:general.groups.server')}</h4>
      <SettingsGroup>
        <ServeSwitchSetting ownScreen={!served} />
        <KeepAwakeSetting servingOn={servingOn} />
        {/* The server's own screen only: a joined screen's computers are the server's business (REQ-035 AC4). */}
        {!served && <ServerComputersSetting />}
      </SettingsGroup>
    </div>
  )
}
