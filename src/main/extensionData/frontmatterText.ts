import { isDeepStrictEqual } from 'node:util'
import { parse, stringify } from 'yaml'
import { SourceError } from '../sources/fileSafety'

// Long lines are never folded. Text the block form can't hold (its first line starts with a space or
// a tab) is written quoted, on one line.
const LAYOUTS = [{ lineWidth: 0 }, { lineWidth: 0, blockQuote: false, doubleQuotedMinMultiLineLength: Infinity }]
// A key with no value isn't written, so it isn't part of what is read back.
const written = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(written)
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, written(v)]))
}
function readsBack(text: string, front: Record<string, unknown>): boolean {
  try { return isDeepStrictEqual(parse(Buffer.from(text).toString()), front) } catch { /* Not YAML: it can't be read back. */ }
  return false
}

/** A record's frontmatter as YAML, read back before anyone writes it. `unheld` names the field, if
 *  any, whose value would read back as something else: that text is never written. */
export function frontmatterLayout(front: Record<string, unknown>): { text: string; unheld?: string } {
  const held = written(front) as Record<string, unknown>
  const texts = LAYOUTS.map(layout => stringify(held, layout))
  const text = texts.find(one => readsBack(one, held))
  if (text !== undefined) return { text }
  return { text: texts[1], unheld: Object.keys(held).find(name => !readsBack(stringify({ [name]: held[name] }, LAYOUTS[1]), { [name]: held[name] })) ?? Object.keys(held)[0] }
}

export const cantHold = (id: string, field: string) =>
  new SourceError('invalid-value', { key: 'sources:records.cantHold', params: { id, field } }, [{ id, field }])
