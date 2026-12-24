import { createJsonStateFile } from './jsonStateFile'
import type { SettingsAttentionItem } from '../shared/settingsAttention'

export function createSettingsAttention(dir?: string) {
  const file = createJsonStateFile<Record<string, string[]>>({
    dir, filename: 'settings-attention.json', defaults: {},
    normalize(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      return Object.fromEntries(Object.entries(raw).filter(([, ids]) =>
        Array.isArray(ids) && ids.every(id => typeof id === 'string')))
    },
  })
  let dismissed = file.load()
  function save(section: string, ids: string[]) {
    const next = { ...dismissed, [section]: ids }
    file.setSync(next)
    dismissed = next
  }
  const active = new Map<string, SettingsAttentionItem>()
  const listeners = new Set<() => void>()
  const list = () => [...active.values()].filter(item => !dismissed[item.section]?.includes(item.id))
  const notify = () => { for (const listener of listeners) listener() }
  return {
    list,
    replace(section: string, items: SettingsAttentionItem[], retainWhileChecking?: (id: string) => boolean) {
      const previous = JSON.stringify(list())
      const nextIds = new Set(items.map(item => item.id))
      const saved = dismissed[section] ?? []
      const retained = saved.filter(id => nextIds.has(id) || retainWhileChecking?.(id))
      if (retained.length !== saved.length) save(section, retained)
      for (const [id, item] of active) if (item.section === section) active.delete(id)
      for (const item of items) if (item.section === section) active.set(item.id, item)
      if (JSON.stringify(list()) !== previous) notify()
    },
    dismiss(id: string) {
      const item = active.get(id)
      if (!item || dismissed[item.section]?.includes(id)) return
      save(item.section, [...dismissed[item.section] ?? [], id])
      notify()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
