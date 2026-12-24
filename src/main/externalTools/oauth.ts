import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import { OAuthTokensSchema, type OAuthClientInformationMixed, type OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { shell } from 'electron'
import { BRAND } from '../../shared/brand'
import { t, type MessageRef, englishT } from '../../shared/i18n'
import { isLoopback } from './health'

export interface OAuthSession {
  client: OAuthClientInformationMixed
  tokens: OAuthTokens
  returnTo: string
  expiresAt?: number
  discovery?: OAuthDiscoveryState
}

export interface OAuthOptions {
  url: string
  name: string
  client?: OAuthClientInformationMixed
  scopes?: readonly string[]
  issuer?: OAuthDiscoveryState
  google?: boolean
}

export class OAuthFailure extends Error {
  constructor(readonly ref: MessageRef, readonly reason: 'configuration' | 'client' | 'admin' | 'incomplete' | 'cancelled') {
    super(reason)
  }
}

export class OAuthRefreshHttpError extends Error {
  constructor(readonly status: number, cause: unknown) {
    super(cause instanceof Error && cause.message || `HTTP ${status}`, { cause })
  }
}

export const OAUTH_SESSION = 'oauthSession'
export const OAUTH_CLIENT_SECRET = 'oauthClientSecret'
const SIGN_IN_MS = 5 * 60 * 1000

export function readOAuthSession(value: string | undefined): OAuthSession | undefined {
  if (!value) return undefined
  try {
    const session = JSON.parse(value) as OAuthSession
    if (typeof session.client?.client_id === 'string' && typeof session.returnTo === 'string' &&
      OAuthTokensSchema.safeParse(session.tokens).success) return session
  } catch {
    return undefined
  }
}

export function oauthSecrets(session?: OAuthSession): string[] {
  if (!session) return []
  return [session.client.client_secret, session.tokens.access_token, session.tokens.refresh_token, session.tokens.id_token]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
}

function safeFetch(serverUrl: string, signal: AbortSignal): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(serverUrl) && isLoopback(url.href))) {
      throw new TypeError(englishT('externalTools:oauthConnection.insecureAddress'))
    }
    return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal })
  }
}

function oauthProvider(
  options: OAuthOptions,
  returnTo: string,
  state: string,
  redirect: (url: URL) => void | Promise<void>,
  previous?: OAuthSession,
) {
  let verifier = ''
  let client = previous?.client ?? options.client
  let tokens = previous?.tokens
  let discovery = previous?.discovery ?? options.issuer
  let expiresAt = previous?.expiresAt
  const provider: OAuthClientProvider = {
    redirectUrl: returnTo,
    clientMetadata: {
      client_name: BRAND.name,
      redirect_uris: [returnTo],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: client?.client_secret ? 'client_secret_post' : 'none',
      scope: options.scopes?.join(' '),
    },
    state: () => state,
    clientInformation: () => client,
    saveClientInformation: next => { client = next },
    tokens: () => tokens,
    saveTokens: next => {
      tokens = { ...next, refresh_token: next.refresh_token ?? tokens?.refresh_token }
      expiresAt = next.expires_in === undefined ? undefined : Date.now() + next.expires_in * 1000
    },
    redirectToAuthorization: redirect,
    saveCodeVerifier: next => { verifier = next },
    codeVerifier: () => verifier,
    discoveryState: () => discovery,
    saveDiscoveryState: next => { discovery = next },
    ...(options.google ? { validateResourceURL: async () => undefined } : {}),
  }

  return {
    provider,
    session(): OAuthSession {
      if (!client || !tokens) throw new Error(englishT('externalTools:oauthConnection.credentialsMissing'))
      return { client, tokens, returnTo, expiresAt, discovery }
    },
    verifyIssuer() {
      if (options.client?.issuer && discovery?.authorizationServerUrl !== options.client.issuer) throw new Error(englishT('externalTools:oauthConnection.issuerMismatch'))
    },
  }
}

interface SignInOptions {
  openBrowser?: (url: string) => Promise<void>
  callbackPort?: number
  signal?: AbortSignal
}

export async function signInOAuth(options: OAuthOptions, settings: SignInOptions = {}): Promise<OAuthSession> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SIGN_IN_MS)
  const signal = settings.signal ? AbortSignal.any([settings.signal, controller.signal]) : controller.signal
  const nonce = randomBytes(24).toString('hex')
  const callbackPath = '/oauth/callback'
  let callback: { code: string } | { error: string } | undefined
  let receive!: (result: typeof callback) => void
  const redirected = new Promise<typeof callback>(resolve => { receive = resolve })
  const onAbort = () => receive(undefined)
  signal.addEventListener('abort', onAbort, { once: true })
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const code = url.searchParams.get('code')
    const error = url.searchParams.get('error')
    const valid = !callback && !signal.aborted && req.method === 'GET' && url.pathname === callbackPath &&
      url.searchParams.get('state') === nonce && !!(code || error)
    res.writeHead(valid ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end(t(valid ? 'externalTools:oauth.finished' : 'externalTools:oauth.invalidCallback'))
    if (!valid) return
    callback = error ? { error } : { code: code! }
    receive(callback)
  })

  function listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const failed = (err: Error) => reject(err)
      server.once('error', failed)
      server.listen(port, '127.0.0.1', () => { server.off('error', failed); resolve() })
    })
  }

  const incomplete = () => new OAuthFailure(
    { key: 'externalTools:health.oauthIncomplete', params: { service: options.name } },
    settings.signal?.aborted ? 'cancelled' : 'incomplete',
  )
  try {
    try {
      await listen(settings.callbackPort ?? 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      await listen(0)
    }
    signal.throwIfAborted()
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error(englishT('externalTools:oauthConnection.loopbackMissing'))
    const returnTo = `http://127.0.0.1:${address.port}${callbackPath}`
    const state = oauthProvider(options, returnTo, nonce, async url => {
      signal.throwIfAborted()
      if (url.protocol !== 'https:' && !(isLoopback(options.url) && isLoopback(url.href) && url.protocol === 'http:')) {
        throw new Error(englishT('externalTools:oauthConnection.unexpectedAddress'))
      }
      if (options.google) {
        url.searchParams.set('access_type', 'offline')
        url.searchParams.set('prompt', 'consent')
      }
      await (settings.openBrowser ?? shell.openExternal)(url.href)
    })
    const fetchFn = safeFetch(options.url, signal)
    const authOptions = { serverUrl: options.url, scope: options.scopes?.join(' '), fetchFn }
    await auth(state.provider, authOptions)
    state.verifyIssuer()
    const result = await redirected
    if (!result) throw incomplete()
    if ('error' in result) {
      if (options.google && ['access_denied', 'admin_policy_enforced', 'org_internal'].includes(result.error)) {
        throw new OAuthFailure({ key: 'externalTools:google.adminRejected' }, 'admin')
      }
      throw incomplete()
    }
    signal.throwIfAborted()
    await auth(state.provider, { ...authOptions, authorizationCode: result.code })
    signal.throwIfAborted()
    return state.session()
  } catch (error) {
    if (error instanceof OAuthFailure) throw error
    if (signal.aborted) throw incomplete()
    const code = (error as { errorCode?: string; error?: string }).errorCode ?? (error as { error?: string }).error
    if (options.google && ['invalid_client', 'unauthorized_client'].includes(code ?? '')) {
      throw new OAuthFailure({ key: 'externalTools:google.clientRejected' }, 'client')
    }
    const networkCode = (error as { cause?: { code?: string } })?.cause?.code
    if (networkCode && ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET'].includes(networkCode)) {
      throw new OAuthFailure({ key: 'externalTools:health.serviceUnavailable', params: { service: options.name } }, 'incomplete')
    }
    if (!options.client && /does not support dynamic client registration/.test(String(error))) {
      throw new OAuthFailure({ key: 'externalTools:health.oauthUnconfigured' }, 'configuration')
    }
    throw incomplete()
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    server.closeAllConnections()
    if (server.listening) server.close()
  }
}

/** Use the SDK's refresh path with a cached client and its original issuer.
 * The provider cannot open a browser in response to a background request. */
export async function refreshOAuth(options: OAuthOptions, session: OAuthSession, signal: AbortSignal): Promise<OAuthSession> {
  const state = oauthProvider(options, session.returnTo, '', () => { throw new Error(englishT('externalTools:oauthConnection.signInRequired')) }, session)
  const request = safeFetch(options.url, signal)
  let refreshStatus: number | undefined
  const fetchFn: typeof fetch = async (input, init) => {
    const response = await request(input, init)
    if (init?.body instanceof URLSearchParams && init.body.get('grant_type') === 'refresh_token') {
      refreshStatus = response.status >= 400 ? response.status : undefined
    }
    return response
  }
  try {
    const result = await auth(state.provider, { serverUrl: options.url, fetchFn })
    if (result !== 'AUTHORIZED') throw new Error(englishT('externalTools:oauthConnection.signInRequired'))
    return state.session()
  } catch (error) {
    if (refreshStatus !== undefined && !signal.aborted) throw new OAuthRefreshHttpError(refreshStatus, error)
    throw error
  }
}

export function oauthAccount(session: OAuthSession): string | undefined {
  const identifier = session.tokens.id_token
  // Only a provider-returned token is used for this display label. No chat or
  // authorization decision consumes its claims.
  if (!identifier) return undefined
  try {
    const content = JSON.parse(Buffer.from(identifier.split('.')[1], 'base64url').toString())
    return typeof content.email === 'string' ? content.email : typeof content.name === 'string' ? content.name : undefined
  } catch {
    return undefined
  }
}
