import { ExternalToolMark } from '../ui/ExternalToolMark'
import { useState } from 'react'
import { BUILT_IN_TOOLS } from '../../shared/externalTools/builtIns'
import { useT } from '../i18n'
import { useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { SettingsLink } from './SettingsLink'
import { Toggle } from './SettingsComponents'
import { useExternalTools } from './useExternalTools'

export function WorkspaceExternalTools({ workspaceId }: { workspaceId: string }) {
  const t = useT()
  const { tools, failed } = useExternalTools(false)
  const snapshot = useWorkspaceConfigStore(state => state.workspaces[workspaceId])
  const [error, setError] = useState(false)
  const [pending, setPending] = useState<string[]>([])
  const entries = [
    ...tools.map(tool => ({ id: tool.id, name: tool.name, enabled: tool.enabled, galleryId: tool.galleryId, icon: tool.icon, builtIn: false,
      summary: t(tool.kind === 'web' ? 'externalTools:kind.web' : 'externalTools:kind.program') })),
    ...BUILT_IN_TOOLS.map(tool => ({ id: tool.id, name: t(tool.name), enabled: true, summary: t(tool.summary), galleryId: undefined, icon: undefined, builtIn: true })),
  ]

  async function change(id: string, checked: boolean) {
    setPending(current => [...current, id])
    setError(false)
    try {
      await window.electronAPI.externalTools.setWorkspaceOff(workspaceId, id, !checked)
    } catch {
      setError(true)
    } finally {
      setPending(current => current.filter(value => value !== id))
    }
  }

  return (
    <section className="external-tools-workspace" data-anchor="workspace-external-tools">
      <div className="external-tools-button-row">
        <h3 className="external-tools-section-label">{t('externalTools:workspace.fromGlobal')}</h3>
        <p className="external-tools-section-hint">{t('externalTools:workspace.hint')}</p>
      </div>
      {entries.map(tool => {
        const off = snapshot?.config.externalTools.off.includes(tool.id)
        return <div className="external-tools-list-row" data-off={!tool.enabled || off || undefined} key={tool.id}>
          <ExternalToolMark toolId={tool.id} service={tool.name} galleryId={tool.galleryId} icon={tool.icon} />
          <div className="external-tools-row-text">
            <strong>{tool.name}</strong>
            {tool.builtIn && <span className="external-tools-google-label">{t('externalTools:workspace.builtIn')}</span>}
            <p>{!tool.enabled ? t('externalTools:section.offGlobal') : off ? t('externalTools:workspace.off') : tool.summary}</p>
          </div>
          <Toggle label={t('externalTools:section.toolSwitch', { tool: tool.name })}
            checked={tool.enabled && !off}
            disabled={!tool.enabled || !snapshot?.editable || pending.includes(tool.id)}
            onChange={checked => void change(tool.id, checked)} />
        </div>
      })}
      {(error || failed) && <p role="alert" className="external-tools-field-error">{t(error ? 'workspaceConfig:saveFailed' : 'externalTools:errors.loadFailed')}</p>}
      <SettingsLink section="external-tools" className="external-tools-back">{t('externalTools:workspace.manage')}</SettingsLink>
    </section>
  )
}
