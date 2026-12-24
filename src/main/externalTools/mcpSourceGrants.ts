import { createJsonStateFile } from '../jsonStateFile'
import { isMcpBinding, type McpSourceBinding } from '../../shared/extensionData'
const grants = createJsonStateFile<Record<string, McpSourceBinding>>({
  filename: 'extension-server-grants.json', defaults: {},
  normalize: raw => Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([, value]) => isMcpBinding(value))),
})
export function workspaceMcpGrants(workspace: string) {
  const key = (extension: string, item: string, source: string) => JSON.stringify([workspace, extension, item, source])
  return {
    get(extension: string, item: string, source: string) { return grants.get()[key(extension, item, source)] },
    set(extension: string, item: string, source: string, binding?: McpSourceBinding) {
      const next = { ...grants.get() }
      if (binding) next[key(extension, item, source)] = binding
      else delete next[key(extension, item, source)]
      grants.set(next)
      grants.flushPendingWritesSync()
    },
    /** A deleted item, or one whose extension is gone, keeps no server permission. */
    forgetItem(item: string) {
      const kept = Object.entries(grants.get()).filter(([key]) => {
        const [space, , owner] = JSON.parse(key) as string[]
        return space !== workspace || owner !== item
      })
      if (kept.length === Object.keys(grants.get()).length) return
      grants.set(Object.fromEntries(kept))
      grants.flushPendingWritesSync()
    },
  }
}
