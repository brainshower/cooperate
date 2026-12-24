import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import { startFakeHttpMcp } from './http'

export const fakeOAuthClient = { client_id: 'fixture-desktop', client_secret: 'fixture-desktop-secret' }

async function readBody(req: IncomingMessage) {
  let raw = ''
  for await (const chunk of req) raw += String(chunk)
  return raw
}

function json(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

interface FakeOAuthOptions {
  mcp?: Pick<NonNullable<Parameters<typeof startFakeHttpMcp>[0]>, 'resources' | 'tools' | 'onCall'>
  dynamic?: boolean
  tokenLifetime?: number
  google?: boolean
}

export async function startFakeOAuthMcp(options: FakeOAuthOptions = {}) {
  let registrations = 0
  let refreshes = 0
  let rejectRefresh = false
  let rejectClient = false
  const clients = new Set([fakeOAuthClient.client_id])
  const codes = new Map<string, URLSearchParams>()
  const validTokens = new Set<string>()
  const authorizeUrls: URL[] = []

  function metadata(origin: string) {
    return {
      issuer: origin,
      authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      ...(options.dynamic === false ? {} : { registration_endpoint: origin + '/register' }),
    }
  }

  const mcp = await startFakeHttpMcp({
    tools: [
      { name: 'read_sample', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      { name: 'send_email', inputSchema: { type: 'object' } },
    ],
    ...options.mcp,
    async handleExtra(req, res, url) {
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        json(res, 200, { resource: url.origin + '/mcp', authorization_servers: [url.origin] })
      } else if (url.pathname.startsWith('/.well-known/')) {
        json(res, 200, metadata(url.origin))
      } else if (url.pathname === '/register' && options.dynamic !== false) {
        registrations++
        const client_id = `dynamic-client-${registrations}`
        clients.add(client_id)
        json(res, 201, { ...JSON.parse(await readBody(req)), client_id })
      } else if (url.pathname === '/authorize') {
        authorizeUrls.push(url)
        const code = randomUUID()
        codes.set(code, url.searchParams)
        const redirect = new URL(url.searchParams.get('redirect_uri')!)
        redirect.searchParams.set('code', code)
        redirect.searchParams.set('state', url.searchParams.get('state')!)
        res.writeHead(302, { location: redirect.href }).end()
      } else if (url.pathname === '/token') {
        const params = new URLSearchParams(await readBody(req))
        const clientId = params.get('client_id') ?? ''
        if (rejectClient || !clients.has(clientId) ||
          (clientId === fakeOAuthClient.client_id && params.get('client_secret') !== fakeOAuthClient.client_secret)) {
          json(res, 400, { error: 'invalid_client' })
        } else if (params.get('grant_type') === 'refresh_token') {
          refreshes++
          if (rejectRefresh) json(res, 400, { error: 'invalid_grant' })
          else issueToken(res)
        } else {
          const code = params.get('code') ?? ''
          const authorization = codes.get(code)
          const verifier = params.get('code_verifier') ?? ''
          const challenge = createHash('sha256').update(verifier).digest('base64url')
          if (!authorization || !verifier || authorization.get('code_challenge') !== challenge ||
            authorization.get('code_challenge_method') !== 'S256' ||
            authorization.get('redirect_uri') !== params.get('redirect_uri')) {
            json(res, 400, { error: 'invalid_grant' })
          } else {
            codes.delete(code)
            issueToken(res)
          }
        }
      } else if (url.pathname === '/mcp') {
        const header = req.headers.authorization
        if (header && validTokens.has(header)) return false
        res.writeHead(401).end()
      } else {
        res.writeHead(404).end()
      }
      return true
    },
  })

  function issueToken(res: ServerResponse) {
    const access_token = `fake-access-${randomUUID()}`
    validTokens.add(`Bearer ${access_token}`)
    const info = Buffer.from(JSON.stringify({ email: 'fixture@example.invalid' })).toString('base64url')
    json(res, 200, {
      access_token, refresh_token: `fake-refresh-${randomUUID()}`, token_type: 'Bearer',
      expires_in: options.tokenLifetime ?? 60, id_token: `header.${info}.signature`,
    })
  }

  const origin = new URL(mcp.url).origin
  const issuer: OAuthDiscoveryState = {
    authorizationServerUrl: origin,
    authorizationServerMetadata: metadata(origin),
  }

  return {
    url: mcp.url,
    close: mcp.close,
    issuer,
    authorizeUrls,
    get registrations() { return registrations },
    get refreshes() { return refreshes },
    revoke() { validTokens.clear(); rejectRefresh = true },
    rejectRefresh() { rejectRefresh = true },
    rejectClient() { rejectClient = true },
  }
}

export async function completeFakeSignIn(authorization: string): Promise<void> {
  const url = new URL(authorization)
  if (url.hostname !== '127.0.0.1') throw new Error('Expected fake browser sign-in on loopback')
  const response = await fetch(url, { redirect: 'manual' })
  const location = new URL(response.headers.get('location')!)
  if (location.hostname !== '127.0.0.1') throw new Error('Expected loopback sign-in callback')
  const callback = await fetch(location)
  if (!callback.ok) throw new Error('OAuth callback failed')
  await callback.text()
}
