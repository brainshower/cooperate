// Test Plan: external-tools §4.2.1
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createGallerySetup } from './gallerySetup'
import { OAUTH_SESSION, signInOAuth } from './oauth'
import { createToolHost } from './toolHost'
import { createToolSecrets } from './toolSecrets'
import { createToolStore } from './toolStore'
import { completeFakeSignIn, fakeOAuthClient, startFakeOAuthMcp } from './testServers/oauth'
import type { JournalInput } from '../journal/envelope'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from([...value].reverse().join('')),
    decryptString: (value: Buffer) => [...value.toString()].reverse().join(''),
  },
}))
vi.mock('../logger', () => ({ default: { warn: vi.fn(), error: vi.fn() } }))
const capture = vi.hoisted(() => ({ active: false, write: vi.fn<(event: JournalInput, details?: unknown) => boolean>() }))
vi.mock('../journal/captureRuntime', () => ({ optimizationCaptureActive: () => capture.active, recordJournalEvent: capture.write }))

let dir: string
let server: Awaited<ReturnType<typeof startFakeOAuthMcp>>
let host: ReturnType<typeof createToolHost>
let secrets: ReturnType<typeof createToolSecrets>

beforeEach(async () => {
  capture.active = false
  capture.write.mockReset()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oauth-tool-'))
  secrets = createToolSecrets(dir)
  host = createToolHost(createToolStore(dir), secrets)
})
afterEach(async () => {
  vi.useRealTimers()
  await host.dispose()
  await server?.close()
  await fs.rm(dir, { recursive: true, force: true })
})

test('T-I-21a.2.01 registers dynamically, uses PKCE and loopback, and stores the token encrypted', async () => {
  server = await startFakeOAuthMcp()
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser: completeFakeSignIn })
  const result = await gallery.connectGallery('linear')

  expect(result.health).toStrictEqual({ status: 'connected', account: 'fixture@example.invalid', actionCount: 2 })
  expect(server.registrations).toBe(1)
  const [authorization] = server.authorizeUrls
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
  expect(authorization.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/)
  await expect(secrets.status('linear')).resolves.toStrictEqual({ [OAUTH_SESSION]: { stored: true } })
  const credential = await host.savedOAuth('linear')
  expect(credential?.tokens.refresh_token).toMatch(/^fake-refresh-/)
  await expect(fs.readFile(path.join(dir, 'external-tools-secrets.json'), 'utf8')).resolves.not.toContain(credential!.tokens.access_token)
  await expect(fs.readFile(path.join(dir, 'external-tools.json'), 'utf8')).resolves.not.toContain(credential!.tokens.access_token)
})

test('T-I-21a.2.02 uses a pre-registered client ID and secret with no DCR', async () => {
  server = await startFakeOAuthMcp({ dynamic: false })
  const session = await signInOAuth({ url: server.url, name: 'Sample', client: fakeOAuthClient }, { openBrowser: completeFakeSignIn })
  expect(session.client.client_id).toBe(fakeOAuthClient.client_id)
  expect(session.tokens.access_token).toMatch(/^fake-access-/)
  expect(server.registrations).toBe(0)
})

test('T-I-21a.2.03 and T-I-24.1.26 refresh an expired token and record an authentication rejection', async () => {
  server = await startFakeOAuthMcp({ tokenLifetime: 20 })
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser: completeFakeSignIn })
  await gallery.connectGallery('linear')
  const initial = await host.savedOAuth('linear')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(initial!.expiresAt! + 10)

  await host.call('linear', 'read_sample', {}, () => {})
  const refreshed = await host.savedOAuth('linear')
  expect(refreshed?.tokens.access_token).not.toBe(initial?.tokens.access_token)
  expect(server.refreshes).toBe(1)

  server.rejectRefresh()
  capture.active = true
  vi.setSystemTime(refreshed!.expiresAt! + 10)
  await expect(host.call('linear', 'read_sample', {}, () => {})).rejects.toThrow('needs-sign-in')
  expect(host.health('linear')?.status).toBe('needs-sign-in')
  expect(capture.write).toHaveBeenCalledWith(expect.objectContaining({ kind: 'mcp.fail', data: expect.objectContaining({
    phase: 'refresh', error: expect.objectContaining({
      layer: 'auth', upstream: expect.objectContaining({ httpStatus: 400, providerCode: 'invalid_grant' }),
      connection: expect.objectContaining({ healthAfter: 'needs-sign-in' }),
    }),
  }) }), expect.any(Object))
  expect(JSON.stringify(capture.write.mock.calls)).not.toContain(refreshed!.tokens.access_token)
})

test('T-I-21a.2.04 a sign-in that does not finish within five minutes saves nothing', async () => {
  server = await startFakeOAuthMcp()
  let notify!: () => void
  const opened = new Promise<void>(resolve => { notify = resolve })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser: async () => notify() })
  let settled = false
  const call = gallery.connectGallery('notion').then(result => { settled = true; return result })
  await opened
  await vi.advanceTimersByTimeAsync(299_999)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await expect(call).resolves.toStrictEqual({
    health: { status: 'not-working', reason: { key: 'externalTools:health.oauthIncomplete', params: { service: 'Notion' } } },
  })
  expect(host.list()).toStrictEqual([])
  await expect(secrets.status('notion')).resolves.toStrictEqual({})
})

test('T-I-21a.2.05 uses another callback port when the requested port is occupied', async () => {
  server = await startFakeOAuthMcp()
  const occupied = createServer()
  await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve))
  try {
    const address = occupied.address()
    if (!address || typeof address === 'string') throw new Error('No occupied port')
    const session = await signInOAuth({ url: server.url, name: 'Sample' }, { callbackPort: address.port, openBrowser: completeFakeSignIn })
    expect(Number(new URL(session.returnTo).port)).not.toBe(address.port)
  } finally {
    occupied.close()
  }
})

test('T-I-21a.2.06 a server without DCR or configured credentials reports the setup reason', async () => {
  server = await startFakeOAuthMcp({ dynamic: false })
  const openBrowser = vi.fn()
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser })
  const result = await gallery.connectGallery('notion')
  expect(result.health).toStrictEqual({ status: 'not-working', reason: { key: 'externalTools:health.oauthUnconfigured' } })
  expect(openBrowser).not.toHaveBeenCalled()
  expect(host.list()).toStrictEqual([])
})

test('sign out clears the token and changes the saved tool to Needs sign-in', async () => {
  server = await startFakeOAuthMcp()
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser: completeFakeSignIn })
  await gallery.connectGallery('linear')
  await gallery.signOut('linear')
  expect(host.health('linear')).toStrictEqual({ status: 'needs-sign-in' })
  await expect(host.savedOAuth('linear')).resolves.toBeUndefined()
  expect(host.get('linear')).toBeDefined()
})

test('restores the account and action count from an encrypted sign-in after restart', async () => {
  server = await startFakeOAuthMcp()
  const gallery = createGallerySetup(host, { serviceUrl: () => server.url, openBrowser: completeFakeSignIn })
  await gallery.connectGallery('linear')
  await host.dispose()

  host = createToolHost(createToolStore(dir), createToolSecrets(dir))

  await expect(host.inspectHealth('linear')).resolves.toStrictEqual({ status: 'connected', account: 'fixture@example.invalid', actionCount: 2 })
  expect(server.authorizeUrls).toHaveLength(1)
})

test('T-I-21a.2.11 a missing dynamic registration can be fixed with a registered client and encrypted secret', async () => {
  server = await startFakeOAuthMcp({ dynamic: false })
  const gallery = createGallerySetup(host, { openBrowser: completeFakeSignIn })
  const tool = await host.save({
    id: 'sample', name: 'Sample', kind: 'web', url: server.url, enabled: true, signIn: 'browser', actions: {},
  })
  expect((await gallery.signIn('sample')).health.reason?.key).toBe('externalTools:health.oauthUnconfigured')

  await host.saveDraft({ ...tool, oauthClient: { clientId: fakeOAuthClient.client_id, hasSecret: true } },
    { oauthClientSecret: fakeOAuthClient.client_secret }, [], true)

  expect((await gallery.signIn('sample')).health.status).toBe('connected')
  await expect(secrets.status('sample')).resolves.toHaveProperty('oauthClientSecret', { stored: true })
  await expect(fs.readFile(path.join(dir, 'external-tools.json'), 'utf8')).resolves.not.toContain(fakeOAuthClient.client_secret)
})
