import { t } from '../../../shared/i18n'
import { useSettingsStore } from '../../stores/settingsStore'
import { useAppStore } from '../../stores/appStore'
import { showTransientNotice } from '../../ui/transientNoticeStore'
import { noticeText } from '../../ui/noticeText'
import { capture } from '../capture'
import { liveReads } from '../liveReads'
import { useFlagStore } from './flagStore'

export function flagUnavailableNotice(server = false) {
  const lead = t('context:flag.unavailable')
  const what = t('context:flag.unavailableReason')
  const label = t('context:flag.openSettings')
  showTransientNotice({
    state: 'warning', lead, what, text: noticeText(lead, what),
    link: { label, target: { screen: 'global', section: 'advanced', anchor: server ? 'optimization-capture-server-folder' : 'optimization-capture-folder' } }
  })
}

function panelBounds(host: Element | undefined | null) {
  return (host?.closest('[data-node-id]') ?? host)?.getBoundingClientRect()
}

export async function flagThisMoment(): Promise<void> {
  const state = useFlagStore.getState()
  if (state.draft) { useFlagStore.setState({ focusRequest: state.focusRequest + 1 }); return }
  const local = useSettingsStore.getState().optimizationCapture?.enabled === true
  const status = local ? state.localStatus : state.server?.status
  if (status === 'paused') { flagUnavailableNotice(!local); return }
  if (status !== 'recording') return

  const focused = document.activeElement
  const focus = focused instanceof HTMLElement ? focused : undefined
  const focusedPanel = focus?.closest<HTMLElement>('[data-panel-host][data-workspace-id]')
  const panel = panelBounds(focusedPanel)
  const workspaceId = focusedPanel?.dataset.workspaceId ?? useAppStore.getState().selectedWorkspaceId
  const panelId = focusedPanel?.dataset.panelHost
  const record = await capture('flag', liveReads(panelId ? { workspaceId, panelId } : undefined))
  if (useFlagStore.getState().draft) return
  const id = record.envelope.rendering.panel?.id
  const bounds = panel ?? (id ? panelBounds(document.querySelector(`[data-panel-host="${CSS.escape(id)}"]`)) : undefined)
  useFlagStore.setState({ draft: { envelope: record.envelope, panel: bounds, focus, workspaceId, server: !local } })
}
