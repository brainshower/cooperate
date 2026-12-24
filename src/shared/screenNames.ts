// =============================================================================
// Screens named in a sentence (Always-On Server Fixes REQ-017, GAP-039): the
// computers' names as the control strip shows them, joined as a list ("Studio
// and Laptop"). Names are said as they are, never translated.
// =============================================================================

/** `names` (one or more, in order, each once) as one list in a sentence. */
export function screenList(names: readonly string[], locale = 'en'): string {
  const unique = [...new Set(names.filter(name => name.length > 0))]
  if (unique.length <= 1) return unique[0] ?? ''
  try {
    return new Intl.ListFormat(locale, { type: 'conjunction' }).format(unique)
  } catch {
    return unique.join(', ')
  }
}
