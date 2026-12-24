export function journalBrowserHost(url: string | undefined): string {
  try {
    const page = new URL(url ?? 'about:blank')
    if (page.protocol === 'http:' || page.protocol === 'https:') return page.hostname
    return page.protocol
  } catch {
    return 'about:'
  }
}

// An address runs from its scheme to the next whitespace: a path may hold `(`,
// `)`, `'` or `]`, and a `data:` or `javascript:` body may hold `<` or quotes,
// so stopping at any of them would leave the rest of the path in the text.
// A match starts only where a run of scheme characters starts (linear time on long
// runs). A run may lead with digits or `+ . -` (a diff line, a numbered list, `link-`
// stays a scheme of its own): the lead is kept and the address after it is reduced.
const URL_IN_TEXT = /(?<![a-z0-9+.-])([0-9+.-]*)(?:([a-z][a-z0-9+.-]*):\/\/\S*|(about|data|blob|javascript|mailto|file|view-source):\S*)/gi
// Closing punctuation after an address (`"…": …`, `(…)`, `…,`) belongs to the
// sentence around it and is kept; it can't carry any of the address.
const TRAILING_PUNCTUATION = /["'`)\]}>.,;:!?]+$/

// REQ-028: a page's path and query are never written. Free text that reaches
// the journal from elsewhere (main.log lines, error messages) keeps only the
// host of an http(s) address and only the scheme of any other.
export function journalHostOnlyText(text: string): string {
  return text.replace(URL_IN_TEXT, (match, lead: string, hierarchical: string | undefined, opaque: string | undefined) => {
    const run = match.slice(lead.length)
    const trailing = TRAILING_PUNCTUATION.exec(run)?.[0] ?? ''
    const scheme = (hierarchical ?? opaque ?? '').toLowerCase() + ':'
    if (scheme !== 'http:' && scheme !== 'https:') return lead + scheme + trailing
    const host = journalBrowserHost(run.slice(0, run.length - trailing.length))
    return lead + (host.endsWith(':') ? scheme + trailing : `${scheme}//${host}${trailing}`)
  })
}
