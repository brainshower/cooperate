import { englishT } from '../../shared/i18n'
import fs from 'node:fs/promises'
import path from 'node:path'
import { extractDocument } from '../../runtime/extract'

export async function grantExternalAttachments(actorId: string, files: string[]): Promise<void> {
  const checked: Array<[string, string]> = []
  for (const file of files) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error(englishT('agent:externalAttachments.pathMissing'))
    const resolved = path.resolve(file)
    const real = await fs.realpath(resolved)
    if (!(await fs.stat(real)).isFile()) throw new Error(englishT('agent:externalAttachments.notFile', { file: String(file) }))
    checked.push([resolved, real])
  }
  const { saveAttachmentGrants } = await import('../../main/externalAttachmentGrants')
  saveAttachmentGrants(actorId, checked)
}

export async function readExternalAttachment(actorId: string | undefined, file: string, section?: string) {
  const { attachmentGrants } = await import('../../main/externalAttachmentGrants')
  const expected = actorId && attachmentGrants(actorId)[path.resolve(file)]
  if (!expected) return null
  const real = await fs.realpath(file)
  if (real !== expected) throw new Error(englishT('agent:externalAttachments.locationChanged'))
  const stat = await fs.stat(real)
  if (!stat.isFile() || stat.size > 50 * 1024 * 1024) throw new Error(englishT('agent:externalAttachments.unreadableOrTooLarge'))
  const result = await extractDocument(real)
  if (result.state !== 'indexed') throw new Error(result.state === 'failed' ? result.reason : englishT('agent:externalAttachments.formatUnsupported'))
  const sections = section === undefined ? result.sections : result.sections.filter(row => row.section === section)
  if (section !== undefined && !sections.length) throw new Error(englishT('agent:externalAttachments.unknownSection', { section: String(section) }))
  return { sourcePath: file, format: result.format, text: section === undefined ? result.text : sections[0].text, sections }
}
