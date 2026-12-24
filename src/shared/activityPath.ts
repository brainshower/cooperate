import { parseLocator, formatLocator, isRuntimeLocator } from './runtimeLocator'

/** Renderer-safe path handling; file identities retain their owning runtime. */
function normalizeBarePath(value: string): string {
  const path = value.replace(/\\/g, '/')
  const prefix = path.startsWith('/') ? '/' : /^[A-Za-z]:\//.test(path) ? path.slice(0, 3) : ''
  const parts: string[] = []
  for (const part of path.slice(prefix.length).split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else if (part !== '..' || !prefix) parts.push(part)
  }
  return prefix + parts.join('/')
}
export function normalizeActivityPath(value: string): string {
  const locator = parseLocator(value)
  return formatLocator({ ...locator, path: normalizeBarePath(locator.path) })
}

export function activityPath(value: string, root = '', home = '') {
  const base = parseLocator(root), input = parseLocator(value)
  const workspace = normalizeBarePath(base.path).replace(/\/$/, '')
  const homePath = normalizeBarePath(parseLocator(home).path).replace(/\/$/, '')
  const tilde = input.path === '~' || input.path.startsWith('~/')
  const expanded = homePath && tilde ? homePath + input.path.slice(1) : input.path
  const absolute = /^(?:\/|[A-Za-z]:[\\/])/.test(expanded)
  const path = normalizeBarePath(!absolute && !tilde && workspace ? `${workspace}/${expanded}` : expanded)
  const fullPath = tilde && !homePath ? value : formatLocator({ runtimeId: isRuntimeLocator(value) ? input.runtimeId : base.runtimeId, path })
  const at = path.lastIndexOf('/')
  const filename = path.slice(at + 1)
  let folder = path.slice(0, Math.max(0, at))
  if (workspace && (folder === workspace || folder.startsWith(workspace + '/'))) folder = folder.slice(workspace.length).replace(/^\//, '')
  else if (homePath && (folder === homePath || folder.startsWith(homePath + '/'))) folder = '~' + folder.slice(homePath.length)
  return { fullPath, filename, folder, skillName: filename === 'SKILL.md' ? path.slice(0, at).split('/').pop() : undefined }
}
