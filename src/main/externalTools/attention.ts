import type { SettingsAttentionItem } from '../../shared/settingsAttention'
import { createSettingsAttention } from '../settingsAttention'
import type { externalToolHost } from './toolHost'

const SECTION = 'external-tools'

export function createToolAttention(host: typeof externalToolHost) {
  const settings = createSettingsAttention()
  let version = 0
  async function refresh() {
    const revision = ++version
    const checking = new Set<string>()
    const rows = await Promise.all(host.list().filter(tool => tool.enabled).map(async tool => {
      const items: SettingsAttentionItem[] = []
      const names = tool.knownActions?.filter(action => tool.actions[action.name]?.isNew).map(action => action.name).sort() ?? []
      if (names.length) items.push({ id: JSON.stringify([tool.id, names]), section: SECTION, item: tool.id, reason: 'new-actions',
        message: { key: 'externalTools:attention.actions', params: { service: tool.name, count: names.length } } })
      const health = await host.inspectHealth(tool.id).catch(() => undefined)
      const status = health?.status
      if (status === 'connecting') checking.add(tool.id)
      if (status === 'needs-sign-in' || status === 'needs-key' || status === 'not-working') {
        const key = status === 'needs-sign-in' ? 'externalTools:attention.signIn'
          : status === 'needs-key' ? 'externalTools:attention.key' : 'externalTools:attention.failed'
        items.push({ id: JSON.stringify([tool.id, status, health?.reason?.key]), section: SECTION, item: tool.id,
          reason: status, message: { key, params: { service: tool.name } } })
      }
      return items
    }))
    if (revision === version) settings.replace(SECTION, rows.flat(), id => [...checking].some(toolId => id.startsWith(JSON.stringify([toolId]).slice(0, -1) + ',')))

  }
  return {
    list: settings.list,
    subscribe: settings.subscribe,
    refresh,
    async dismiss(id: string) {
      const item = settings.list().find(row => row.id === id)
      if (item?.reason === 'new-actions') {
        await host.dismissNewActions(item.item)
        await refresh()
      } else settings.dismiss(id)
    },
  }
}
