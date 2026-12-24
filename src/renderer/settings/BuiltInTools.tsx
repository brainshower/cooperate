import { Trans } from 'react-i18next'
import { useCallback, useEffect, useState } from 'react'
import { BUILT_IN_TOOLS } from '../../shared/externalTools/builtIns'
import { searchProviderById } from '../../shared/search/providers'
import { useT } from '../i18n'
import { ConnectionKeyRow } from './ConnectionKeyRow'
import { ServerMark, useServedSettings } from './SideMark'

/** The built-in tools' keys. While a joined workspace is in front they are its
 *  server's (Always-On Server Q-3): set or cleared there, only "set / not set" shown.
 *  An older server app without the `keys` service leaves them this computer's own,
 *  shown as they are locally: no "On {{server}}" mark, this computer's key health. */
export function BuiltInTools() {
  const t = useT()
  const served = useServedSettings()
  const joinedId = served?.workspaceId
  // Whether the keys shown are the server's: main says so with each status.
  const [onServer, setOnServer] = useState(() => Boolean(joinedId))
  const workspaceId = onServer ? joinedId : undefined
  const [unreachable, setUnreachable] = useState(false)
  const [status, setStatus] = useState<Record<string, boolean>>({})
  const [health, setHealth] = useState<Record<string, 'ok' | 'needsAttention' | 'unreachable'>>({})
  const [failed, setFailed] = useState(false)
  const refresh = useCallback(async () => {
    try {
      const api = window.electronAPI
      const statuses = await Promise.all(BUILT_IN_TOOLS.map(({ id }) => api.searchKeyStatus(id, joinedId)))
      const server = statuses.some(entry => entry.served)
      // This computer's key health says nothing about the server's keys.
      const nextHealth = server ? {} : await api.keyHealthStatus()
      setStatus(Object.fromEntries(BUILT_IN_TOOLS.map(({ id }, index) => [id, statuses[index].stored])))
      setOnServer(server)
      setUnreachable(statuses.some(entry => entry.unreachable))
      setHealth(nextHealth)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [joinedId])
  useEffect(() => {
    void refresh()
    return window.electronAPI.onAuthChanged(() => void refresh())
  }, [refresh])
  return (
    <section className="external-tools-built-in" data-anchor="built-in-tools">
      <h3 className="external-tools-section-label">{t('externalTools:builtIn.title')}{served && onServer && <ServerMark server={served.serverName} />}</h3>
      <p className="external-tools-section-hint">
        <Trans ns="externalTools" i18nKey="builtIn.hint" components={{ code: <code /> }} />
      </p>
      {served && onServer && unreachable && <p data-served-unreachable className="external-tools-section-hint">{t('settings:serverSide.unreachable', { server: served.serverName })}</p>}
      {BUILT_IN_TOOLS.map(({ id, name, summary }) => (
        <ConnectionKeyRow
          key={id} id={id} name={t(name)} description={t(summary)}
          health={health[`${id}:api_key`]} stored={Boolean(status[id])}
          helpUrl={searchProviderById(id)?.keyUrl}
          onRetry={() => workspaceId ? refresh() : window.electronAPI.authRetry(id)}
          onSave={(key, requestId, skipCheck) => window.electronAPI.searchKeySet({ id, key, requestId, skipCheck, workspaceId })}
          onRemove={() => window.electronAPI.searchKeyClear(id, workspaceId)}
          onRefresh={refresh}
        />
      ))}
      {failed && <p role="alert" className="external-tools-field-error">{t('externalTools:errors.loadFailed')}</p>}
    </section>
  )
}
