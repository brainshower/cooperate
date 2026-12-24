/** Item routes under Global External tools have values from the tool store or current proposals. */
export function parseExternalToolsAnchor(anchor?: string) {
  if (!anchor) return
  const match = /^(tool|proposal):([a-z0-9][a-z0-9_-]*)(?:\?(.*))?$/.exec(anchor)
  if (match) return { type: match[1], id: match[2], params: new URLSearchParams(match[3]) }
}
