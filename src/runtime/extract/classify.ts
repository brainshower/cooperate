import { extname } from 'node:path'
export type FailureReason =
  'no-text-layer' | 'password-protected' | 'unsupported-format' | 'corrupt'
const office = new Set([
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
  '.odt',
  '.odp',
  '.ods',
  '.rtf',
  '.epub',
  '.csv',
  '.html',
  '.htm',
])
export function classifyDocument(
  path: string,
  source: Buffer
): 'office' | 'text' | 'binary' | 'unsupported' {
  const ext = extname(path).toLowerCase()
  if (office.has(ext)) return 'office'
  if (['.doc', '.xls', '.ppt'].includes(ext)) return 'unsupported'
  return source.includes(0) ? 'binary' : 'text'
}
export function failureReason(error: unknown): FailureReason {
  const value = error as {
    officeIssue?: { code?: string }
    code?: string
    message?: string
    name?: string
  } | null
  const code = value?.officeIssue?.code || value?.code || ''
  const message = `${code} ${value?.name || ''} ${value?.message || ''}`
  if (/PASSWORD|ENCRYPTED|password|encrypted/i.test(message))
    return 'password-protected'
  if (/PDF_NO_TEXT_EXTRACTED/.test(code)) return 'no-text-layer'
  if (/UNSUPPORTED|unsupported|not supported/i.test(message))
    return 'unsupported-format'
  return 'corrupt'
}
