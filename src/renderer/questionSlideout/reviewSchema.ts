import type { ToolApproval } from '../../shared/externalTools/types'

export type ReviewGroup = 'goesTo' | 'content' | 'attachments' | 'details'
export type FieldType = 'string' | 'email' | 'uri' | 'date' | 'number' | 'boolean' | 'enum' | 'json' | 'file'

export interface ReviewField {
  key: string
  title: string
  type: FieldType
  choices?: unknown[]
  group: ReviewGroup
}

export function reviewSchema(approval: ToolApproval, values: Record<string, unknown>) {
  const groups: Record<ReviewGroup, ReviewField[]> = { goesTo: [], content: [], attachments: [], details: [] }
  const item = approval.items[0]
  const gmail = (approval.toolId === 'gmail' || approval.galleryId === 'gmail') && /\bsend\b/i.test(approval.action.replace(/[_-]/g, ' '))
  if (approval.catchAll) return { groups, gmail, unnamed: [] }
  const schemas = (item.schemaRef.properties ?? {}) as Record<string, Record<string, unknown>>
  const keys = [...new Set([...Object.keys(item.args), ...Object.keys(values)])]
  const unnamed = []
  for (const key of keys) {
    const schema = schemas[key] ?? {}
    const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase()
    const title = typeof schema.title === 'string' ? schema.title : words.charAt(0).toUpperCase() + words.slice(1)
    const binary = schema.format === 'binary' || schema.format === 'byte' || schema.contentEncoding === 'base64'
    const attachment = binary || /\b(attachment|attachments|file|files)\b/.test(words)
    const id = /\b(id|ids)\b/.test(words)
    const target = !id && /\b(to|from|cc|bcc|recipients?|channels?|repo|repository|account|url|link|address)\b/.test(words)
    const text = /\b(subject|body|content|description|message|text|title)\b/.test(words)
    const group: ReviewGroup = attachment ? 'attachments' : target ? 'goesTo' : text ? 'content' : 'details'
    if (id) unnamed.push(key)
    let type: FieldType
    if (binary) type = 'file'
    else if (Array.isArray(schema.enum)) type = 'enum'
    else if (schema.format === 'email' || schema.format === 'uri' || schema.format === 'date') type = schema.format
    else if (schema.type === 'integer' || schema.type === 'number' || typeof values[key] === 'number') type = 'number'
    else if (schema.type === 'boolean' || typeof values[key] === 'boolean') type = 'boolean'
    else if (values[key] != null && typeof values[key] === 'object') type = 'json'
    else type = 'string'
    groups[group].push({ key, title, group, type, choices: Array.isArray(schema.enum) ? schema.enum : undefined })
  }
  if (gmail) groups.content.sort((a, b) => Number(b.key === 'subject') - Number(a.key === 'subject'))
  return { groups, gmail, unnamed }
}
