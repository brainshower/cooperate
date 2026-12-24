// =============================================================================
// Optional Markdown normalisation for provider text (REQ-033).
//
// Providers return their text with presentational HTML in it — match highlights
// as `<strong>`, apostrophes as `&#x27;`. That is fine for picking a link out of
// a result list, but it is not fine when the results are captured into a
// document, which is what `--markdown` is for.
//
// It lives here rather than in an adapter because every provider has the same
// problem and REQ-010 forbids naming a provider outside `providers/`. Nothing in
// this file knows which provider produced the text.
//
// Deliberately NOT Turndown, which is what `browser read` uses: Turndown needs a
// DOM, `jsdom` is a devDependency, and search runs in the main process. Pulling a
// DOM into main to strip `<strong>` from a one-line snippet is the wrong trade.
// =============================================================================

/** The entities providers actually emit, plus the ones any HTML escaper emits.
 *  Anything unrecognised is left exactly as it was rather than guessed at. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    const key = body.toLowerCase()
    if (key.startsWith('#')) {
      const code = key.startsWith('#x')
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key.slice(1), 10)
      // Out-of-range code points make String.fromCodePoint throw. A malformed
      // entity is left as written; it is text, not an error.
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return NAMED_ENTITIES[key] ?? whole
  })
}

/** One fragment: emphasis to Markdown, every other tag dropped, then entities.
 *
 *  The order matters. Tags are removed BEFORE entities are decoded, so text that
 *  the provider escaped — `&lt;div&gt;`, a page discussing markup — survives as
 *  literal text instead of being decoded into a tag and then stripped away.
 *  Reversing these two lines silently deletes content. */
function normaliseFragment(text: string): string {
  const emphasised = text
    .replace(/<\s*(?:strong|b)(?:\s[^>]*)?>/gi, '**')
    .replace(/<\s*\/\s*(?:strong|b)\s*>/gi, '**')
    // `_` for italic, not `*`, so italic adjacent to bold cannot run together
    // into an ambiguous `***`.
    .replace(/<\s*(?:em|i)(?:\s[^>]*)?>/gi, '_')
    .replace(/<\s*\/\s*(?:em|i)\s*>/gi, '_')
  return decodeEntities(emphasised.replace(/<[^>]*>/g, ''))
}

/**
 * Normalise provider text to Markdown, leaving fenced code blocks untouched.
 *
 * The fence carve-out is not hypothetical. A provider that returns page content
 * in the same call returns Markdown that routinely contains fenced HTML
 * examples — the T-M-002 corpus found them on MDN and on the
 * WAI-ARIA spec, where `<li role="menuitem">` inside a fence is the subject of
 * the page. Stripping tags there would delete the very thing the page is about.
 *
 * Whitespace is deliberately left alone apart from trimming the ends: `content`
 * arrives as real Markdown, and collapsing runs would flatten its indentation
 * and its blank-line paragraph breaks.
 */
export function toSearchMarkdown(text: string): string {
  if (!text) return ''
  // Split on fence lines, keeping them. Odd-indexed segments are inside a fence.
  const segments = text.split(/(^[ \t]*```.*$)/m)
  let insideFence = false
  const out = segments.map((segment) => {
    if (/^[ \t]*```/.test(segment)) {
      insideFence = !insideFence
      return segment
    }
    return insideFence ? segment : normaliseFragment(segment)
  })
  return out.join('').trim()
}

/** Apply to the two text-bearing fields of a result, leaving title and url
 *  alone — a title is short and unmarked, and a url must not be rewritten. */
export function resultToMarkdown<T extends { snippet: string; content?: string }>(result: T): T {
  return {
    ...result,
    snippet: toSearchMarkdown(result.snippet),
    ...(typeof result.content === 'string' ? { content: toSearchMarkdown(result.content) } : {}),
  }
}
