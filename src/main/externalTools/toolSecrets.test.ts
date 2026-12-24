// Test Plans: external-tools §4.1.3, optimization-capture §4.2.12
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { safeStorage } from 'electron'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createToolSecrets } from './toolSecrets'
import { OAUTH_SESSION } from './oauth'
import { exceptionRecord } from '../journal/errorRecord'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: vi.fn(),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
}))

let dir: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'external-tools-secrets-'))
  file = path.join(dir, 'external-tools-secrets.json')
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
  vi.mocked(safeStorage.encryptString).mockImplementation(value => Buffer.from([...value].reverse().join('')))
  vi.mocked(safeStorage.decryptString).mockImplementation(value => [...value.toString()].reverse().join(''))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

test('T-U-21a.1.05 stores an encrypted secret with mode 0600 and supports status and clear', async () => {
  const secrets = createToolSecrets(dir)
  await secrets.set('sample', 'header:Authorization', 'test-only-key')
  await expect(fs.readFile(file, 'utf8')).resolves.not.toContain('test-only-key')
  await expect(fs.readFile(file, 'utf8')).resolves.toContain(Buffer.from('yek-ylno-tset').toString('base64'))
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
  await expect(secrets.status('sample')).resolves.toStrictEqual({ 'header:Authorization': { stored: true } })
  await secrets.clear('sample', 'header:Authorization')
  await expect(secrets.get('sample', 'header:Authorization')).resolves.toBeNull()
})

test('T-U-21a.1.06 leaves no file when encryption is unavailable', async () => {
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false)
  await expect(createToolSecrets(dir).set('sample', 'key', 'test-only-key')).rejects.toThrow()
  await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('T-U-21a.1.07 removes all credentials for one tool and keeps the other tools', async () => {
  const secrets = createToolSecrets(dir)
  await Promise.all([secrets.set('sample', 'key', 'one'), secrets.set('sample', 'oauthTokens', 'two'), secrets.set('other', 'key', 'three')])
  await secrets.remove('sample')
  await expect(secrets.status('sample')).resolves.toStrictEqual({})
  await expect(secrets.get('other', 'key')).resolves.toBe('three')
})

test('T-U-21a.1.08 reports an undecryptable key as missing', async () => {
  const secrets = createToolSecrets(dir)
  await secrets.set('sample', 'key', 'test-only-key')
  vi.mocked(safeStorage.decryptString).mockImplementation(() => { throw new Error('keychain reset') })
  await expect(secrets.get('sample', 'key')).resolves.toBeNull()
  await expect(secrets.status('sample')).resolves.toStrictEqual({ key: { stored: false } })
})

test('supplies current external-tool redaction values without keeping a subscription after capture stops', async () => {
  const secrets = createToolSecrets(dir)
  await secrets.set('first', 'header:Authorization', 'plain-synthetic-secret')
  const session = JSON.stringify({
    client: { client_id: 'fixture', client_secret: 'synthetic-client-secret' },
    tokens: { token_type: 'bearer', access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' },
    returnTo: 'https://example.invalid/',
  })
  await secrets.set('second', OAUTH_SESSION, session)
  const listener = vi.fn()
  const unsubscribe = await secrets.observeRedactionValues(listener)
  expect(listener).toHaveBeenLastCalledWith([
    'plain-synthetic-secret', session, 'synthetic-client-secret', 'synthetic-access', 'synthetic-refresh',
  ])
  await secrets.set('first', 'header:Authorization', 'replacement-synthetic-secret')
  expect(listener).toHaveBeenLastCalledWith([
    'replacement-synthetic-secret', session, 'synthetic-client-secret', 'synthetic-access', 'synthetic-refresh',
  ])
  await secrets.remove('second')
  expect(listener).toHaveBeenLastCalledWith(['replacement-synthetic-secret'])
  unsubscribe()
  await secrets.clear('first', 'header:Authorization')
  expect(listener).toHaveBeenCalledTimes(3)
})

test('T-U-24.1.56 keeps the system failure as the cause when a secret cannot be encrypted or written', async () => {
  vi.mocked(safeStorage.encryptString).mockImplementationOnce(() => { throw Object.assign(new Error('Keychain refused'), { code: 'ERR_KEYCHAIN' }) })
  const refused = await createToolSecrets(dir).set('sample', 'key', 'test-only-key').catch(caught => caught)
  expect(exceptionRecord(refused).causes).toStrictEqual([expect.objectContaining({ message: 'Keychain refused', code: 'ERR_KEYCHAIN' })])
  await fs.writeFile(path.join(dir, 'blocker'), '')
  const unwritable = await createToolSecrets(path.join(dir, 'blocker')).set('sample', 'key', 'test-only-key').catch(caught => caught)
  expect(unwritable).toBeInstanceOf(Error)
  expect(exceptionRecord(unwritable).causes?.[0]).toMatchObject({ code: expect.stringMatching(/^E/) })
})
