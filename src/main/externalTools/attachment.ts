import { mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { shell } from 'electron'
import type { ToolApproval } from '../../shared/externalTools/types'
import { appTempFolder } from '../../shared/appTempFolder'

const extensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'text/plain': 'txt',
}

export function toolAttachment(approval: ToolApproval, name: string, index: number) {
  const item = approval.items[0]
  const fields = item.schemaRef.properties as Record<string, Record<string, unknown>> | undefined
  const field = fields && Object.hasOwn(fields, name) ? fields[name] : undefined
  if (!field || (field.format !== 'binary' && field.format !== 'byte' && field.contentEncoding !== 'base64')) return
  const value = Object.hasOwn(item.args, name) ? item.args[name] : undefined
  const entry = (Array.isArray(value) ? value : [value])[index]
  const data = typeof entry === 'string' ? entry : (entry as { data?: unknown } | null)?.data
  if (typeof data !== 'string') return
  const uri = /^data:([^;,]+);base64,(.+)$/s.exec(data)
  const content = uri?.[2] ?? data
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content)) return
  const mime = uri?.[1] ?? (entry as { mimeType?: unknown } | null)?.mimeType ?? field.contentMediaType
  const ext = typeof mime === 'string' && Object.hasOwn(extensions, mime) ? extensions[mime] : 'bin'
  return { content: Buffer.from(content, 'base64'), ext }
}

export async function openToolAttachment(approval: ToolApproval, name: string, index: number): Promise<boolean> {
  const attachment = toolAttachment(approval, name, index)
  if (!attachment) return false
  const folder = await mkdtemp(path.join(appTempFolder(), 'attachment-'))
  const file = path.join(folder, `attachment.${attachment.ext}`)
  await writeFile(file, attachment.content, { mode: 0o600 })
  return (await shell.openPath(file)) === ''
}
