export function resolveTabId(
  tabs: readonly { id: string }[],
  requested: string,
): { tabId: string } | { error: 'no-such-tab' | 'ambiguous-tab' } {
  if (tabs.some(tab => tab.id === requested)) return { tabId: requested }
  const matches = tabs.filter(tab => tab.id.startsWith(requested))
  if (matches.length === 1) return { tabId: matches[0].id }
  return { error: matches.length > 1 ? 'ambiguous-tab' : 'no-such-tab' }
}
