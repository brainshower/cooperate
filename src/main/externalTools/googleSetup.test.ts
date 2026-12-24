// Test Plan: external-tools §4.2.3
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import type { GoogleSetupInput } from '../../shared/externalTools/types'
import { createGallerySetup } from './gallerySetup'
import { createToolHost } from './toolHost'
import { createToolSecrets } from './toolSecrets'
import { createToolStore } from './toolStore'
import { completeFakeSignIn, fakeOAuthClient, startFakeOAuthMcp } from './testServers/oauth'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from([...value].reverse().join('')),
    decryptString: (value: Buffer) => [...value.toString()].reverse().join(''),
  },
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }))

const input: GoogleSetupInput = {
  clientId: fakeOAuthClient.client_id,
  clientSecret: fakeOAuthClient.client_secret,
  services: ['gmail', 'google-calendar', 'google-drive'],
}
let dir: string
let server: Awaited<ReturnType<typeof startFakeOAuthMcp>>
let host: ReturnType<typeof createToolHost>

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'google-setup-'))
  server = await startFakeOAuthMcp({ dynamic: false })
  host = createToolHost(createToolStore(dir), createToolSecrets(dir))
})
afterEach(async () => {
  await host.dispose()
  await server.close()
  await fs.rm(dir, { recursive: true, force: true })
})

function setup(serviceUrl: (id: string) => string = () => server.url) {
  return createGallerySetup(host, { serviceUrl, googleIssuer: server.issuer, openBrowser: completeFakeSignIn })
}

test('T-I-21a.2.07 signs in once with the selected scopes and adds all three tools', async () => {
  const result = await setup().googleSetup(input)
  expect(result.error).toBeUndefined()
  expect(result.added.map(tool => tool.id)).toStrictEqual(input.services)
  expect(result.failed).toStrictEqual([])
  expect(server.authorizeUrls).toHaveLength(1)
  expect(server.authorizeUrls[0].searchParams.get('scope')).toContain('https://www.googleapis.com/auth/drive.file')
  expect(server.authorizeUrls[0].searchParams.get('access_type')).toBe('offline')
  expect(result.added.every(tool => tool.addedBy === 'google-workspace')).toBe(true)
  const gmail = result.added[0]
  expect(actionPolicy(gmail, gmail.knownActions!.find(action => action.name === 'send_email')!)).toMatchObject({ group: 'sends', setting: 'ask' })
  await expect(fs.readFile(path.join(dir, 'external-tools.json'), 'utf8')).resolves.not.toContain(input.clientSecret)
})

test('T-I-21a.2.08 reports the failing service and adds the other selected services', async () => {
  const result = await setup(id => id === 'google-drive' ? 'http://127.0.0.1:1/mcp' : server.url).googleSetup(input)
  expect(result.added.map(tool => tool.id)).toStrictEqual(['gmail', 'google-calendar'])
  expect(result.failed).toMatchObject([{ service: 'google-drive', health: { status: 'not-working' } }])
  expect(host.get('google-drive')).toBeUndefined()
})

test('T-I-21a.2.09 rejected OAuth client details identify their step and add nothing', async () => {
  server.rejectClient()
  const result = await setup().googleSetup(input)
  expect(result).toStrictEqual({
    added: [], failed: [],
    error: { step: 'client', reason: { key: 'externalTools:google.clientRejected' } },
  })
  expect(host.list()).toStrictEqual([])
  await expect(fs.access(path.join(dir, 'external-tools-secrets.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})
