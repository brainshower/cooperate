import {
  GALLERY, GITHUB_CLIENT_ID, GOOGLE_SERVICES, type GoogleServiceId,
} from '../../shared/externalTools/gallery'
import type { GoogleSetupInput, GoogleSetupResult, ToolHealth, ToolRecord, ToolTestResult } from '../../shared/externalTools/types'
import { t } from '../../shared/i18n'
import { MessageError, refOf } from '../../shared/i18n/messageError'
import { OAUTH_CLIENT_SECRET, OAUTH_SESSION, OAuthFailure, signInOAuth, type OAuthOptions, type OAuthSession } from './oauth'
import { externalToolHost } from './toolHost'
import { readToolRecord } from './toolStore'

type Host = typeof externalToolHost

interface SetupOptions {
  signIn?: typeof signInOAuth
  serviceUrl?: (id: string, url: string) => string
  openBrowser?: (url: string) => Promise<void>
  /** OAuth discovery comes from Google's documented issuer for its desktop client. */
  googleIssuer?: OAuthOptions['issuer']
}

const googleIssuer: NonNullable<OAuthOptions['issuer']> = {
  authorizationServerUrl: 'https://accounts.google.com',
  authorizationServerMetadata: {
    issuer: 'https://accounts.google.com',
    authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token',
    response_types_supported: ['code'],
    token_endpoint_auth_methods_supported: ['client_secret_post'],
    code_challenge_methods_supported: ['S256'],
  },
}

function signInFailure(error: unknown): ToolHealth {
  const reason = error instanceof OAuthFailure ? error.ref : refOf(error) ?? { key: 'externalTools:errors.saveFailed' }
  return { status: 'not-working', reason }
}

function googleScopes(services: readonly GoogleServiceId[]) {
  return [...new Set(services.flatMap(service => GOOGLE_SERVICES[service].scopes))]
    .map(scope => `https://www.googleapis.com/auth/${scope}`)
}

export function createGallerySetup(host: Host, options: SetupOptions = {}) {
  const pending = new Map<string, { abort: AbortController; task: Promise<unknown> }>()
  const signIn = options.signIn ?? signInOAuth
  const urlFor = options.serviceUrl ?? ((_id, url) => url)

  function oneFlow<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const previous = pending.get(id)
    if (previous) return previous.task as Promise<T>
    const abort = new AbortController()
    const task = Promise.resolve().then(() => work(abort.signal))
    pending.set(id, { abort, task })
    const done = () => { if (pending.get(id)?.task === task) pending.delete(id) }
    void task.then(done, done)
    return task
  }

  async function testConnection(tool: ToolRecord, session?: OAuthSession, credentials?: Record<string, string>) {
    return host.test(tool, { ...credentials, ...(session ? { [OAUTH_SESSION]: JSON.stringify(session) } : {}) })
  }

  async function addConnected(tool: ToolRecord, signal: AbortSignal, oauth?: OAuthSession, existing = false): Promise<ToolTestResult> {
    const result = await testConnection(tool, oauth)
    signal.throwIfAborted()
    if (result.health.status === 'connected') await host.saveConnected(tool, result, oauth, signal, existing)
    return result
  }

  async function authorize(tool: ToolRecord, signal: AbortSignal, clientSecretInput?: string) {
    const entry = GALLERY.find(entry => entry.id === tool.galleryId)
    if (!tool.oauthClient && entry?.id === 'github' && entry.oauth?.clientId === GITHUB_CLIENT_ID && GITHUB_CLIENT_ID.endsWith('_PENDING')) {
      throw new OAuthFailure({ key: 'externalTools:health.oauthUnconfigured' }, 'configuration')
    }
    const clientId = tool.oauthClient?.clientId ?? entry?.oauth?.clientId
    const clientSecret = clientSecretInput ?? (clientId ? await host.oauthClientSecret(tool.id) : null)
    const google = tool.addedBy === 'google-workspace' && Object.hasOwn(GOOGLE_SERVICES, tool.galleryId ?? tool.id)
    const issuer = google ? options.googleIssuer ?? googleIssuer : undefined
    const scopes = google ? googleScopes([(tool.galleryId ?? tool.id) as GoogleServiceId]) : entry?.oauth?.scopes
    return signIn({
      url: tool.url!, name: tool.name,
      client: clientId ? { client_id: clientId, client_secret: clientSecret ?? undefined, issuer: issuer?.authorizationServerUrl } : undefined,
      scopes, google, issuer,
    }, { signal, openBrowser: options.openBrowser })
  }

  function signInSaved(id: string) {
    return oneFlow<ToolTestResult>(id, async signal => {
      const tool = host.get(id)
      if (tool?.kind !== 'web' || tool.signIn !== 'browser') throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      if (!tool.enabled) return { health: { status: 'off' } }
      const previous = host.health(id) ?? { status: 'needs-sign-in' }
      host.publishHealth(id, { status: 'connecting' })
      try {
        const session = await authorize(tool, signal)
        const result = await addConnected(tool, signal, session, true)
        if (result.health.status !== 'connected') host.publishHealth(id, result.health)
        return result
      } catch (error) {
        const health = signal.aborted ? previous : signInFailure(error)
        if (host.get(id)) host.publishHealth(id, health)
        return { health }
      }
    })
  }

  return {
    cancelProposal(id: string) { pending.get(`proposal:${id}`)?.abort.abort() },
    addProposal(id: string, tool: ToolRecord, credentials: Record<string, string>) {
      return oneFlow<ToolTestResult>(`proposal:${id}`, async signal => {
        try {
          if (host.get(tool.id)) return { health: { status: 'not-working', reason: { key: 'externalTools:form.duplicateName' } } }
          const session = tool.signIn === 'browser' ? await authorize(tool, signal) : undefined
          const result = await testConnection(tool, session, credentials)
          signal.throwIfAborted()
          if (result.health.status === 'connected') {
            await host.addDrafts([{ record: { ...tool, knownActions: result.actions }, credentials: {
              ...credentials, ...(session ? { [OAUTH_SESSION]: JSON.stringify(session) } : {}),
            } }])
            host.publishHealth(tool.id, result.health)
          }
          return result
        } catch (error) {
          return { health: signInFailure(error) }
        }
      })
    },
    connectGallery(id: string) {
      return oneFlow<ToolTestResult>(id, async signal => {
        const entry = GALLERY.find(entry => entry.id === id)
        if (!entry?.url) throw new MessageError({ key: 'externalTools:errors.invalidTool' })
        const current = host.list().find(tool => tool.galleryId === id)
        if (current) return { health: host.health(current.id) ?? { status: 'off' }, actions: current.knownActions }
        const tool: ToolRecord = {
          id, name: t(entry.name), kind: 'web', enabled: true, url: urlFor(id, entry.url),
          signIn: entry.signIn, galleryId: id, addedBy: 'gallery', actions: {},
        }
        try {
          const session = tool.signIn === 'browser' ? await authorize(tool, signal) : undefined
          const result = await addConnected(tool, signal, session)
          if (result.health.status === 'not-working' && id === 'figma') {
            return { health: { status: 'not-working', reason: { key: 'externalTools:gallery.figma.closed' } } }
          }
          if (result.health.reason?.key === 'externalTools:health.addressUnavailable') {
            return { health: { status: 'not-working', reason: { key: 'externalTools:health.serviceUnavailable', params: { service: tool.name } } } }
          }
          return result
        } catch (error) {
          return { health: signInFailure(error) }
        }
      })
    },

    googleSetup(input: GoogleSetupInput) {
      return oneFlow<GoogleSetupResult>('google-workspace', async signal => {
        const { clientId, clientSecret, services } = input
        if (typeof clientId !== 'string' || typeof clientSecret !== 'string' || !clientId.trim() || !clientSecret.trim() ||
          !Array.isArray(services) || !services.length || services.some(id => !Object.hasOwn(GOOGLE_SERVICES, id))) {
          throw new MessageError({ key: 'externalTools:errors.invalidTool' })
        }
        const selected = [...new Set(services)]
        const result: GoogleSetupResult = { added: [], failed: [] }
        const first = selected[0]
        const issuer = options.googleIssuer ?? googleIssuer
        let session: OAuthSession
        try {
          session = await signIn({
            url: urlFor(first, GOOGLE_SERVICES[first].url),
            name: t('externalTools:gallery.google.name'),
            client: { client_id: clientId.trim(), client_secret: clientSecret.trim(), issuer: issuer.authorizationServerUrl },
            scopes: googleScopes(selected), issuer, google: true,
          }, { signal, openBrowser: options.openBrowser })
        } catch (error) {
          const health = signInFailure(error)
          return { ...result, error: { step: error instanceof OAuthFailure && error.reason === 'client' ? 'client' : 'admin', reason: health.reason! } }
        }
        for (const id of selected) {
          if (signal.aborted) break
          const service = GOOGLE_SERVICES[id]
          const tool: ToolRecord = {
            id, name: t(service.name), kind: 'web', enabled: true, url: urlFor(id, service.url),
            signIn: 'browser', addedBy: 'google-workspace', actions: {},
            oauthClient: { clientId: clientId.trim(), hasSecret: true },
          }
          try {
            const tested = await addConnected(tool, signal, session)
            if (tested.health.status === 'connected') result.added.push(host.get(id)!)
            else result.failed.push({ service: id, health: tested.health })
          } catch (error) {
            result.failed.push({ service: id, health: signInFailure(error) })
          }
        }
        return result
      })
    },

    signIn: signInSaved,

    async signOut(id: string) {
      const active = pending.get(id)
      active?.abort.abort()
      await active?.task.catch(() => {})
      await host.clearSecret(id, OAUTH_SESSION)
      host.publishHealth(id, { status: 'needs-sign-in' })
    },

    cancelSignIn(id: string) {
      pending.get(id)?.abort.abort()
      host.cancelTest(id)
    },

    async test(input: ToolRecord, credentials?: Record<string, string>, saved?: boolean) {
      const tool = readToolRecord(input)
      if (tool.signIn !== 'browser') return host.test(tool, credentials, saved)
      if (saved) {
        const current = host.get(tool.id)
        if (!current?.enabled || await host.savedOAuth(tool.id)) return host.test(tool, credentials, true)
        return signInSaved(tool.id)
      }
      return oneFlow<ToolTestResult>(tool.id, async signal => {
        try {
          const session = await authorize(tool, signal, credentials?.[OAUTH_CLIENT_SECRET])
          signal.throwIfAborted()
          return await testConnection(tool, session, credentials)
        } catch (error) {
          return { health: signInFailure(error) }
        }
      })
    },
  }
}

function fixtureOptions(): SetupOptions {
  if (process.env.CATE_E2E !== '1' || !process.env.CATE_E2E_MCP_ENDPOINTS) return {}
  const endpoints = JSON.parse(process.env.CATE_E2E_MCP_ENDPOINTS) as Record<string, string>
  const localUrl = (url: string) => {
    const parsed = new URL(url)
    // eslint-disable-next-line messages/no-hardcoded-message -- this test hook asserts the fixture uses loopback
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') throw new Error('Expected a loopback fixture')
    return parsed
  }
  const origin = endpoints['google-oauth'] && localUrl(endpoints['google-oauth']).origin
  return {
    serviceUrl(id, actual) { return endpoints[id] ? localUrl(endpoints[id]).href : actual },
    ...(origin ? { googleIssuer: {
      authorizationServerUrl: origin,
      authorizationServerMetadata: {
        ...googleIssuer.authorizationServerMetadata!,
        issuer: origin,
        authorization_endpoint: origin + '/authorize',
        token_endpoint: origin + '/token',
      },
    } } : {}),
  }
}

export const gallerySetup = createGallerySetup(externalToolHost, fixtureOptions())
