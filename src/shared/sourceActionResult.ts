import { t } from './i18n'

/** Text suitable for a panel notice or a compact activity row. */
export function sourceActionSummary(action: string, title: string, result: unknown, changed: string[]) {
  if (typeof result === 'string' && result.trim()) return result
  const row = result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string,unknown> : {}
  if (typeof row.summary === 'string' && row.summary.trim()) return row.summary
  const fields = row.fields && typeof row.fields === 'object' ? row.fields as Record<string,unknown> : {}
  const name = [fields.name, fields.title, row.name, row.title, row.id].find(v => typeof v === 'string' && v.trim())
  const key = action.split('-')[0]
  const verbs = ['add','create','remove','delete','rename','update','edit'] as const
  const verb = verbs.find(id => id === key)
  if (name && verb) return t(`extensions:sourceAction.${verb}`,{name:String(name)})
  if (name) return t('extensions:sourceAction.named',{title,name:String(name)})
  if (Array.isArray(result)) return t('extensions:sourceAction.results',{count:result.length})
  return changed.length ? t('extensions:sourceAction.changed',{title,count:changed.length}) : title
}
