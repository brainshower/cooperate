// Companion to the spreadsheet contract: the builder records fields the user
// chose to keep with the item. The physical engine only sees the sheet contract.
import { checkText } from './extensionCheckText'

const kinds = ['text', 'number', 'date', 'yesno', 'choice', 'list'] as const
type FieldKind = typeof kinds[number]
export interface SideFieldChoice { type: FieldKind; meaning: string; allowed?: string[] }
export interface SideFieldChoices { identifier: string; fields: Record<string, SideFieldChoice> }
export const sideFieldDeclaration = (source: string) => 'sources/' + source + '.side-fields.json'
const dict = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const fieldName = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-zA-Z0-9_-]*$/.test(v) && !Object.hasOwn(Object.prototype, v)

export function parseSideFieldChoices(text: string, contract: { identifier?: unknown; fields?: unknown }): SideFieldChoices {
  const raw: unknown = JSON.parse(text)
  if (!dict(raw) || Object.keys(raw).some(k => !['identifier','fields'].includes(k)) || !fieldName(raw.identifier)
    || raw.identifier !== contract.identifier || !dict(raw.fields) || !Object.keys(raw.fields).length) throw new Error(checkText('sideFields.identifier'))
  const fields: Record<string, SideFieldChoice> = Object.create(null)
  for (const [id, def] of Object.entries(raw.fields)) {
    if (!fieldName(id) || id === raw.identifier || (dict(contract.fields) && Object.hasOwn(contract.fields, id))) throw new Error(checkText('sideFields.separate', { field: id }))
    if (!dict(def) || Object.keys(def).some(k => !['type','meaning','allowed'].includes(k)) || !kinds.includes(def.type as FieldKind)
      || typeof def.meaning !== 'string' || !def.meaning.trim()) throw new Error(checkText('sideFields.typeAndMeaning', { field: id }))
    if (def.type === 'choice' ? !Array.isArray(def.allowed) || !def.allowed.length || def.allowed.some(v => typeof v !== 'string') : def.allowed !== undefined) throw new Error(checkText('sideFields.allowedOnlyChoice'))
    fields[id] = { type: def.type as FieldKind, meaning: def.meaning, ...(Array.isArray(def.allowed) ? { allowed: def.allowed as string[] } : {}) }
  }
  return { identifier: raw.identifier, fields }
}
