import type { Interrupt } from '../types'
import type { ToolQuestionField } from './types'

export function toolQuestionAnswer(fields: ToolQuestionField[], reply: Interrupt['answer']): Record<string, string | number | boolean> | undefined {
  if (!reply || reply.choices?.length !== fields.length || reply.notes?.length !== fields.length) return
  const entries: [string, string | number | boolean][] = []
  for (const [index, field] of fields.entries()) {
    const selected = reply.choices[index]
    const text = reply.notes[index]
    if (field.choices?.length) {
      if (selected.length === 0 && !field.required) continue
      if (selected.length !== 1 || !field.choices.includes(selected[0]) || text) return
      entries.push([field.key, field.kind === 'boolean' ? selected[0] === 'true' : selected[0]])
      continue
    }
    if (selected.length) return
    if (!text.trim()) {
      if (field.required) return
      continue
    }
    if (field.kind === 'integer' || field.kind === 'number') {
      const value = Number(text)
      if (!Number.isFinite(value) || (field.kind === 'integer' && !Number.isInteger(value))
        || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) return
      entries.push([field.key, value])
    } else {
      if ((field.minLength !== undefined && text.length < field.minLength) || (field.maxLength !== undefined && text.length > field.maxLength)) return
      entries.push([field.key, text])
    }
  }
  return Object.fromEntries(entries)
}
