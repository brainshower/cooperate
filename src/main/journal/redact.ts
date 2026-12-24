import { redact as redactKnownValues } from '../externalTools/redact'

const REDACTED = '[redacted]'
const UNREADABLE = '[unreadable]'
const MAX_DEPTH = 32

// `key=`/`token=`/`password=` pairs (REQ-007 AC2), including the name as the
// last part of a longer identifier (`GITHUB_TOKEN=`, `api_key=`, `apiKey=`,
// `--access-token=`) and JSON-style `"api_key": "…"`. The secret word must be
// the whole name or follow `_`, `-`, `.` or a camel-case capital, so names
// such as `monkey`, `hotkey` or `tokenizer_id` are left alone (REQ-007 AC4).
const SECRET_NAME = /(?:^|[_.-])(?:key|token|password|passwd|pwd|pass|secret)$/i
const CAMEL_SECRET_NAME = /[a-z0-9](?:Key|Token|Password|Passwd|Pwd|Pass|Secret)$/
// A pair's name and its `=`; the value is measured by `secretPairs`.
const SECRET_ASSIGNMENT = /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)=/g
// A quoted value runs to its closing quote, or with none to whitespace. An
// unquoted one runs to whitespace or the end, so `#`, `;`, `,` or a quote
// inside a secret can't leave its tail behind; it stops at a quote only when
// that quote opened just before the pair's name (`"DB_PASSWORD=x"`), and leaves
// quotes that end the run (`sh -c "export TOKEN=x"`). Only in a
// URL query (the pair follows `?` or `&`) does it stop at the next `&` or `#`.
const QUOTED_VALUE = /"[^"]*"|'[^']*'|`[^`]*`/y
const PLAIN_VALUE = /\S*/y
const QUERY_VALUE = /[^\s&#]*/y
const QUOTES = '"\'`'
const SECRET_JSON_PAIR = /"([A-Za-z0-9_.-]+)"(\s*:\s*)"(?:[^"\\]|\\.)*"/g

function secretName(name: string): boolean {
  return SECRET_NAME.test(name) || CAMEL_SECRET_NAME.test(name)
}

// One pass over the text: a pair whose name is not a secret is kept and the
// scan goes on inside its value, so `a=1&token=x` still finds `token`; a
// secret pair's value is skipped whole once it is redacted.
function secretPairs(text: string): string {
  let output = ''
  let copied = 0
  // A quote with no closing one after some point has none after any later point either, so
  // each quote is searched to the end at most once and the pass stays linear.
  const unclosed = new Set<string>()
  SECRET_ASSIGNMENT.lastIndex = 0
  for (let pair = SECRET_ASSIGNMENT.exec(text); pair; pair = SECRET_ASSIGNMENT.exec(text)) {
    const name = pair[1]
    if (!secretName(name)) continue
    const valueStart = pair.index + pair[0].length
    const valueEnd = secretValueEnd(text, valueStart, text[pair.index - 1], unclosed)
    if (valueEnd === valueStart) continue
    output += text.slice(copied, pair.index) + `${name}=${REDACTED}`
    copied = valueEnd
    SECRET_ASSIGNMENT.lastIndex = valueEnd
  }
  return output + text.slice(copied)
}

function secretValueEnd(text: string, start: number, before: string | undefined, unclosed: Set<string>): number {
  const measure = (shape: RegExp) => { shape.lastIndex = start; return shape.test(text) ? shape.lastIndex : start }
  const opening = text[start]
  if (opening && QUOTES.includes(opening) && !unclosed.has(opening)) {
    const quoted = measure(QUOTED_VALUE)
    // Text glued to the closing quote is part of the same value (`KEY="abc"def` is `abcdef`).
    if (quoted > start) return gluedValueEnd(text, quoted)
    unclosed.add(opening)
  }
  if (before === '?' || before === '&') return measure(QUERY_VALUE)
  let end = measure(PLAIN_VALUE)
  const closing = before && QUOTES.includes(before) ? text.slice(start, end).indexOf(before) : -1
  if (closing >= 0) return start + closing
  // Quotes at the very end close something opened earlier (`sh -c "export TOKEN=abc"`).
  while (end > start + 1 && QUOTES.includes(text[end - 1])) end--
  return end
}

// Every pattern below starts only where its run of characters starts (a left
// anchor), never inside the run: a long unbroken run in a reply or a stack
// would otherwise be scanned again from each of its positions, which is
// quadratic and stalls the main process on a 40 KB string.

// An address's query (REQ-007 AC3): a run of address characters that ends in
// `?`, whose part before the `?` holds `scheme://`, keeps only that part.
// An unquoted part glued to a quoted one, up to whitespace or the next quote.
const GLUED_TAIL = /[^\s"'`]+/y

// A shell joins glued parts into one value (`KEY="abc"def`, `KEY="a"'b'`), so the value
// runs on through unquoted text and further quoted parts with no whitespace in them.
// Each step moves forward, so this stays linear.
function gluedValueEnd(text: string, from: number): number {
  let end = from
  while (end < text.length && !/\s/.test(text[end])) {
    const shape = QUOTES.includes(text[end]) ? QUOTED_VALUE : GLUED_TAIL
    shape.lastIndex = end
    if (!shape.test(text)) break
    // A quoted part that holds whitespace is not glued to the value: it is the quote that
    // closes an enclosing command (`sh -c 'export TOKEN="abc"' && echo 'done'`).
    if (shape === QUOTED_VALUE && /\s/.test(text.slice(end, shape.lastIndex))) break
    end = shape.lastIndex
  }
  return end
}
const QUERY_RUN = /(?<![^\s?#"'<>])([^\s?#"'<>]+)\?[^\s#"'<>]*/g
const SCHEME_CHARACTER = /[a-z0-9+.-]/i
const LETTER = /[a-z]/i

function hasScheme(address: string): boolean {
  for (let at = address.indexOf('://'); at > 0; at = address.indexOf('://', at + 3)) {
    let start = at
    while (start > 0 && SCHEME_CHARACTER.test(address[start - 1])) start--
    for (let i = start; i < at; i++) if (LETTER.test(address[i])) return true
  }
  return false
}

const EMAIL = /(?<![\w.+-])[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi

interface RedactionOptions {
  home: string
  secrets: readonly string[]
}

export function createJournalRedactor({ home, secrets }: RedactionOptions) {
  const roots = new Set([home, home.replaceAll('\\', '/'), home.replaceAll('/', '\\')])
  const escaped = [...roots].filter(root => root.length > 1).map(root => root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const homePattern = escaped.length
    ? new RegExp(`(?:${escaped.join('|')})(?=$|[\\\\/\\s"'\`,:;?#)\\]])`, /^[a-z]:/i.test(home) ? 'gi' : 'g')
    : null

  function text(input: string): string {
    let result = secretPairs(redactKnownValues(input, secrets)
      .replace(QUERY_RUN, (run, address: string) => hasScheme(address) ? address : run)
      .replace(/\b(sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,})\b/g, REDACTED)
      .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1' + REDACTED)
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, REDACTED))
      .replace(SECRET_JSON_PAIR, (pair, name: string, colon: string) => secretName(name) ? `"${name}"${colon}"${REDACTED}"` : pair)
      .replace(EMAIL, REDACTED)
    if (homePattern) result = result.replace(homePattern, '~')
    return result
  }

  return (input: unknown): unknown => {
    const seen = new Set<object>()
    function visit(value: unknown, depth: number): unknown {
      try {
        if (typeof value === 'string') return text(value)
        if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
        if (typeof value !== 'object' || depth >= MAX_DEPTH || seen.has(value)) return UNREADABLE
        seen.add(value)
        try {
          const read = (key: string | number) => {
            try { return visit(Reflect.get(value, key), depth + 1) }
            catch { return UNREADABLE }
          }
          if (Array.isArray(value)) return Array.from({ length: value.length }, (_, i) => read(i))
          return Object.fromEntries(Object.keys(value).map(key => [text(key), read(key)]))
        } finally {
          seen.delete(value)
        }
      } catch {
        return UNREADABLE
      }
    }
    return visit(input, 0)
  }
}
