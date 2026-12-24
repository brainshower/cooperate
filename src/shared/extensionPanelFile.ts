/** The file a panel's console message or failed load names, relative to the extension's own
 *  folder (`index.js`), as `extension logs` and the screenshot report give it (REQ-027.1). The
 *  panel's address carries its route on the proxy, which is never part of what the agent reads.
 *  A file from anywhere else keeps its address. */
export function panelFile(source: string | undefined, panelUrl: string): string | undefined {
  if (!source) return undefined
  try {
    const base = new URL(panelUrl)
    const file = new URL(source)
    const root = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1)
    return file.origin === base.origin && file.pathname.startsWith(root) ? decodeURIComponent(file.pathname.slice(root.length)) || undefined : source
  } catch { return source }
}
