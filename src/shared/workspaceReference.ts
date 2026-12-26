import { formatLocator, isRuntimeLocator, parseLocator } from './runtimeLocator'

const absolute = /^(?:[/\\]|[a-z]:)/i
const slash = (value: string) => value.replace(/\\/g, '/')
const safe = (value: string) => !value.includes('\0') && !value.split('/').some(part => part === '..' || /^[a-z]:/i.test(part))

/** Only convert paths inside this root. Preserve foreign runtimes and external paths. */
export function storeReference(root: string, value: string): string {
  const base = parseLocator(root)
  const file = parseLocator(value)
  if (isRuntimeLocator(value) && base.runtimeId !== file.runtimeId) return value
  const prefix = slash(base.path).replace(/\/+$/, '')
  const target = slash(file.path)
  if (!prefix && base.path !== '/') return value
  if (target.replace(/\/+$/, '') === prefix) return '.'
  if (!target.startsWith(prefix + '/')) return value
  const relative = target.slice(prefix.length + 1)
  return safe(relative) && !absolute.test(relative) ? relative : value
}

export function resolveReference(root: string, value: string): string | undefined {
  if (!value || isRuntimeLocator(value) || absolute.test(value)) return value
  const relative = slash(value)
  if (!safe(relative)) return undefined
  const base = parseLocator(root)
  const sep = !isRuntimeLocator(root) && (/^[a-z]:/i.test(root) || root.includes('\\')) ? '\\' : '/'
  const path = relative === '.' ? base.path : base.path.replace(/[/\\]+$/, '') + sep + relative.split('/').join(sep)
  return formatLocator({ runtimeId: base.runtimeId, path })
}
