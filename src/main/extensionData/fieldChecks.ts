// =============================================================================
// Checking values against what an extension declared (REQ-029.3). Pure: links
// are checked for shape here and for their target in links.ts.
// =============================================================================

import { RESERVED_FIELD_NAMES, type FieldDeclaration, type ListItemType, type RecordKindDeclaration } from '../../shared/extensionDeclaration'
import { RECORD_BODY_LIMIT_BYTES, refusal, type DataRefusal } from '../../shared/extensionData'
import { BRAND } from '../../shared/brand'
import { allowedChoice } from '../../shared/choices'
import { englishT } from '../../shared/i18n'
import { isDeepStrictEqual } from 'node:util'

export type Checked = { ok: true; value: unknown } | { ok: false; refusal: DataRefusal }

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/
export function isDateValue(value: unknown): value is string {
  return typeof value === 'string' && DATE_VALUE.test(value) && !Number.isNaN(Date.parse(value))
}

const good = (value: unknown): Checked => ({ ok: true, value })
const invalid = (field: string, reason: 'type' | 'not-allowed' | 'range', message: string, details: Record<string, unknown> = {}): Checked =>
  ({ ok: false, refusal: refusal('field-invalid', message, { field, reason, ...details }) })

const TYPE_WORDS: Record<string, string> = { text: 'text', markdown: 'text', number: 'a number', yesno: 'true or false', date: 'a date (ISO 8601, such as 2026-03-01)' }

function checkScalar(name: string, type: ListItemType | 'markdown', value: unknown, fromText: boolean): Checked {
  const wrong = () => invalid(name, 'type', `${name} must be ${TYPE_WORDS[type]}`)
  switch (type) {
    case 'text': case 'markdown': return typeof value === 'string' ? good(value) : wrong()
    case 'number': {
      const number = fromText && typeof value === 'string' && value.trim() !== '' ? Number(value) : value
      return typeof number === 'number' && Number.isFinite(number) ? good(number) : wrong()
    }
    case 'yesno': {
      if (fromText && (value === 'true' || value === 'false')) return good(value === 'true')
      return typeof value === 'boolean' ? good(value) : wrong()
    }
    case 'date': return isDateValue(value) ? good(value) : wrong()
  }
}

/** One value against its field. With `fromText` the value is text from a command line, read by the field's type. */
export function checkFieldValue(name: string, field: FieldDeclaration, value: unknown, fromText = false): Checked {
  switch (field.type) {
    case 'text': case 'markdown': case 'yesno': case 'date': return checkScalar(name, field.type, value, fromText)
    case 'number': {
      const checked = checkScalar(name, 'number', value, fromText)
      if (!checked.ok) return checked
      const number = checked.value as number
      const { min, max } = field
      if ((min !== undefined && number < min) || (max !== undefined && number > max)) {
        const bounds = min !== undefined && max !== undefined ? `between ${min} and ${max}` : min !== undefined ? `at least ${min}` : `at most ${max}`
        return invalid(name, 'range', `${name} must be ${bounds}`, { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) })
      }
      return checked
    }
    case 'choice': {
      const allowed = field.allowed ?? []
      if (typeof value !== 'string') return invalid(name, 'type', `${name} must be one of ${allowed.join(', ')}`, { allowed })
      const choice = allowedChoice(allowed, value)
      return choice !== undefined ? good(choice) : invalid(name, 'not-allowed', `${name} must be one of ${allowed.join(', ')}`, { allowed })
    }
    case 'list': {
      const of = field.of ?? 'text'
      const entries = fromText && typeof value === 'string' ? value.split(',').map(entry => entry.trim()).filter(entry => entry !== '') : value
      if (!Array.isArray(entries)) return invalid(name, 'type', `${name} must be a list of ${of}`)
      const values: unknown[] = []
      for (const entry of entries) {
        const checked = checkScalar(name, of, entry, fromText)
        if (!checked.ok) return invalid(name, 'type', `${name} must be a list of ${of}`)
        values.push(checked.value)
      }
      return good(values)
    }
    case 'link': return typeof value === 'string' && value.trim() !== '' ? good(value.trim()) : invalid(name, 'type', `${name} must be the id of a ${field.to?.kind ?? 'record'}`)
    case 'file': return typeof value === 'string' && value !== '' ? good(value) : invalid(name, 'type', `${name} must be the name of an attached file`)
  }
}

/** What a stored value says: a choice in its allowed spelling, anything else as it is. */
export function heldValue(field: FieldDeclaration | undefined, value: unknown): unknown {
  return field?.type === 'choice' && typeof value === 'string' ? allowedChoice(field.allowed ?? [], value) ?? value : value
}

/** A date field holds a day: a time of day isn't written into one (Extension Sources REQ-010). */
export function dayRefusal(name: string, field: FieldDeclaration, value: unknown): DataRefusal | null {
  if (field.type !== 'date' || typeof value !== 'string' || value.length === 10) return null
  return refusal('field-invalid', englishT('extensions:dayField', { field: name }), { field: name, reason: 'type' })
}

/** Why a named field can't be given at all: not declared, or set by CoOperate. */
export function fieldNameRefusal(name: string, fields: Record<string, FieldDeclaration>, what: string): DataRefusal | null {
  if ((RESERVED_FIELD_NAMES as readonly string[]).includes(name) || fields[name]?.setBy === 'cate') {
    return refusal('field-not-changeable', englishT('extensions:recordFields.hostField', { field: String(name), appName: String(BRAND.name) }), { field: name })
  }
  if (!fields[name]) {
    const declared = Object.keys(fields)
    return refusal('unknown-field', englishT('extensions:recordFields.undeclaredField', { kind: String(what), field: String(name), detail: String(declared.length > 0 ? ` (it has ${declared.join(', ')})` : '') }), { field: name })
  }
  return null
}

/** The body against its declaration and the size bound. */
export function bodyRefusal(kind: RecordKindDeclaration, body: string): DataRefusal | null {
  if (Buffer.byteLength(body, 'utf8') > RECORD_BODY_LIMIT_BYTES) {
    return refusal('field-invalid', englishT('extensions:recordFields.bodySize'), { field: 'body', reason: 'range', max: RECORD_BODY_LIMIT_BYTES })
  }
  if (kind.body?.required && body.trim() === '') return refusal('field-required', englishT('extensions:recordFields.bodyRequired', { detail: String(kind.body.meaning || 'the text') }), { field: 'body' })
  return null
}

/** The first thing wrong with a record as it is stored, or null (REQ-029.7). What was already wrong in `before`, and is as it was, stops no change (Extension Sources REQ-012). */
export function storedRecordRefusal(kind: RecordKindDeclaration, kindName: string, fields: Record<string, unknown>, body: string, before?: { fields: Record<string, unknown>; body: string }): DataRefusal | null {
  for (const [name, value] of Object.entries(fields)) {
    if (before && isDeepStrictEqual(before.fields[name], value)) continue
    const field = kind.fields[name]
    if (!field) return refusal('unknown-field', englishT('extensions:recordFields.missingField', { kind: String(kindName), field: String(name) }), { field: name })
    const checked = checkFieldValue(name, field, value)
    if (!checked.ok) return checked.refusal
  }
  for (const [name, field] of Object.entries(kind.fields)) {
    if (field.required && fields[name] === undefined && (!before || before.fields[name] !== undefined)) return refusal('field-required', englishT('extensions:recordFields.requiredField', { field: String(name), detail: String(field.meaning || name) }), { field: name })
  }
  return before && before.body === body ? null : bodyRefusal(kind, body)
}

/** Every field of a stored record that breaks the declaration, for readers (`invalid: […]`). */
export function invalidFields(kind: RecordKindDeclaration, fields: Record<string, unknown>, body: string): string[] {
  const names: string[] = []
  for (const [name, value] of Object.entries(fields)) {
    const field = kind.fields[name]
    if (!field || !checkFieldValue(name, field, value).ok) names.push(name)
  }
  for (const [name, field] of Object.entries(kind.fields)) if (field.required && fields[name] === undefined) names.push(name)
  if (bodyRefusal(kind, body)) names.push('body')
  return names
}
