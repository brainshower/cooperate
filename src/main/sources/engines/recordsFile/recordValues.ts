import Decimal from 'decimal.js'
import {parseDocument, isScalar, Scalar, type Document} from 'yaml'
import {SourceError} from '../../fileSafety'

type Bag = Record<string,unknown>

// A number in the file that a JavaScript number can't hold exactly, such as an id beyond 2^53.
// It's kept as the file's text, so it's compared, kept and written exactly.
export class Exact { constructor(readonly text: string) { Object.freeze(this) } }
// A parser token that denotes another exact decimal must not silently become the
// nearest IEEE-754 number. YAML also accepts named nondecimal literals.
export function holdsExactly(source: string, value: number) {
  try {
    const exact = new Decimal(source.replaceAll('_', ''))
    return exact.isFinite() && exact.equals(value)
  }
  catch { return true }
}
export const exactOut = (_key: string, v: unknown) => (v instanceof Exact ? (JSON as typeof JSON & {rawJSON(text:string):unknown}).rawJSON(v.text) : v)

export const isObj = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Exact)
export const hasOwn = (o: unknown, k: string) => Object.prototype.hasOwnProperty.call(o, k)
// Sets a key as the object's own, even "__proto__".
export const put = (o: Bag, k: string, v: unknown) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); return o }
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a instanceof Exact || b instanceof Exact) return a instanceof Exact && b instanceof Exact && a.text === b.text
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]))
  if (isObj(a)) {
    if (!isObj(b)) return false
    const ka = Object.keys(a); const kb = Object.keys(b)
    return ka.length === kb.length && ka.every(k => hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return Number.isNaN(a) && Number.isNaN(b)
}
export function clone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clone)
  if (isObj(v)) { const o = {}; for (const k of Object.keys(v)) put(o, k, clone(v[k])); return o }
  return v
}
// Math.round chooses the higher value at an exact half. Round the decimal itself
// so shifting very large magnitudes cannot overflow or introduce a second round.
export function round(value: number, places: number) {
  const decimal = new Decimal(value)
  const rounded = places >= decimal.decimalPlaces() ? decimal : decimal.toDecimalPlaces(places, Decimal.ROUND_HALF_CEIL)
  return rounded.isZero() ? 0 : rounded.toNumber()
}
// Which old item each new item is (the first equal one not yet used), or -1.
export function matchItems(old: unknown[], now: unknown[]) {
  const used = new Set<number>()
  return now.map(value => {
    const index = old.findIndex((previous, i) => !used.has(i) && deepEqual(previous, value))
    used.add(index)  // findIndex never visits -1.
    return index
  })
}

// Convert exact integer tokens to YAML without rounding them to JavaScript numbers.
export function toYaml(v: unknown): unknown {
      if (v instanceof Exact) { if (/^-?\d+$/.test(v.text)) return BigInt(v.text); throw new SourceError('contract', { key: 'engines:records.inexactNumber', params: { number: v.text } }) }
      if (Array.isArray(v)) return v.map(toYaml)
      if (isObj(v)) { const o = {}; for (const k of Object.keys(v)) put(o, k, toYaml(v[k])); return o }
      return v
    }
// What a YAML 1.1 reader would make of plain text, when it isn't that text: a yes/no word, a
// null, a date, a number (sexagesimal 12:30 and octal 0123 included), or anything else.
export function misreadAs(s: unknown) {
  if (typeof s !== 'string' || !s || s.includes('\n')) return null
  if (/^(?:y|n|yes|no|on|off|true|false)$/i.test(s)) return 'bool'
  if (/^\d{4}-\d{1,2}-\d{1,2}(?:[Tt \t]|$)/.test(s)) return 'date'
  // These spellings have special meanings as keys or numeric values in other
  // YAML readers even when this library returns a scalar string.
  if (s === '<<' || s === '=' || /^[+-]\.(?:nan|inf)$/i.test(s)) return 'other'
  for (const version of ['1.1','1.2'] as const) {
    const probe: Document = parseDocument(s, {version})
    if (probe.errors.length || !isScalar(probe.contents) || probe.contents.value !== s) return 'other'
  }
  return null
}
export const isPlain = (n: Scalar) => !n.type || n.type === Scalar.PLAIN

