import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
const grants = vi.hoisted(() => new Map<string, Record<string, string>>())
vi.mock(import('../../main/externalAttachmentGrants'), () => ({
  attachmentGrants: (actor: string) => grants.get(actor) ?? {},
  saveAttachmentGrants: (actor: string, files: Array<[string, string]>) => grants.set(actor, { ...grants.get(actor), ...Object.fromEntries(files) }),
}))
import { grantExternalAttachments, readExternalAttachment } from './externalAttachments'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))) })

test('allows only the attached file and actor, and rejects a replaced symlink', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cooperate-attachment-'))
  dirs.push(dir)
  const first = path.join(dir, 'first.txt')
  const second = path.join(dir, 'second.txt')
  await fs.writeFile(first, 'attached text')
  await fs.writeFile(second, 'private text')
  await grantExternalAttachments('actor-one', [first])
  await expect(readExternalAttachment('actor-one', first)).resolves.toMatchObject({ text: 'attached text' })
  await expect(readExternalAttachment('actor-two', first)).resolves.toBeNull()
  await expect(readExternalAttachment('actor-one', second)).resolves.toBeNull()
  await fs.unlink(first)
  await fs.symlink(second, first)
  await expect(readExternalAttachment('actor-one', first)).rejects.toThrow('changed location')
})

test('extracts an attached PDF by page', async () => {
  const pdf = path.resolve('src/runtime/extract/fixtures/workspace-two-pages.pdf')
  await grantExternalAttachments('pdf-actor', [pdf])
  const whole = await readExternalAttachment('pdf-actor', pdf)
  expect(whole?.format).toBe('pdf')
  expect(whole?.sections.length).toBeGreaterThan(1)
  const page = await readExternalAttachment('pdf-actor', pdf, whole!.sections[1].section)
  expect(page?.text).toContain('second page')
})
