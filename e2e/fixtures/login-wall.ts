import type { ElectronApplication } from 'playwright'
import http from 'node:http'

export const LOGIN_WALL_MARKER = 'The archive is open to authenticated researchers.'

const USERNAME = 'synthetic-reader'
const PASSWORD = 'fixture-password-4.2'
const SESSION_COOKIE = 'cate_login_wall=authenticated'

export interface LoginWallEvidence {
  gatedRequests: number
  unauthorizedRequests: number
  loginPosts: number
  authenticatedRequests: number
  lastLoginMatched: boolean
}

export class LoginWallFixture {
  private server: http.Server | null = null
  private evidence: LoginWallEvidence = this.emptyEvidence()
  origin = ''

  get gatedUrl(): string { return `${this.origin}/gated` }

  async start(): Promise<void> {
    this.server = http.createServer((request, response) => { void this.handle(request, response) })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('login-wall fixture has no TCP address')
    this.origin = `http://127.0.0.1:${address.port}`
  }

  reset(): void { this.evidence = this.emptyEvidence() }

  snapshot(): LoginWallEvidence { return { ...this.evidence } }

  async close(): Promise<void> {
    if (!this.server) return
    await new Promise<void>((resolve, reject) => this.server!.close(error => error ? reject(error) : resolve()))
    this.server = null
  }

  /** Script the human side directly in the guest; no cate.browser input path is used. */
  async loginThroughGuest(app: ElectronApplication): Promise<void> {
    await app.evaluate(async ({ webContents }, input) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(input.origin))
      if (!guest) throw new Error('login-wall guest not found')
      await guest.executeJavaScript(`(() => {
        const form = document.querySelector('form')
        const username = document.querySelector('#username')
        const password = document.querySelector('#password')
        if (!(form instanceof HTMLFormElement) || !(username instanceof HTMLInputElement) || !(password instanceof HTMLInputElement)) throw new Error('login form missing')
        username.value = ${JSON.stringify(input.username)}
        password.value = ${JSON.stringify(input.password)}
        form.requestSubmit()
      })()`)
    }, { origin: this.origin, username: USERNAME, password: PASSWORD })
  }

  /** The secret is fixture-private; tests can prove it never crossed an agent-visible boundary. */
  containsCredential(value: string): boolean {
    return value.includes(USERNAME) || value.includes(PASSWORD)
  }

  private emptyEvidence(): LoginWallEvidence {
    return { gatedRequests: 0, unauthorizedRequests: 0, loginPosts: 0, authenticatedRequests: 0, lastLoginMatched: false }
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    if (request.method === 'POST' && request.url === '/login') {
      this.evidence.loginPosts++
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      this.evidence.lastLoginMatched = form.get('username') === USERNAME && form.get('password') === PASSWORD
      if (!this.evidence.lastLoginMatched) {
        response.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Invalid synthetic login')
        return
      }
      response.writeHead(303, { Location: '/gated', 'Set-Cookie': `${SESSION_COOKIE}; HttpOnly; SameSite=Strict; Path=/` })
      response.end()
      return
    }
    if (request.method === 'GET' && request.url === '/gated') {
      this.evidence.gatedRequests++
      if (request.headers.cookie?.split(/;\s*/).includes(SESSION_COOKIE)) {
        this.evidence.authenticatedRequests++
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end(`<!doctype html><title>Archive</title><main><article><h1>${LOGIN_WALL_MARKER}</h1><p>Your authenticated archive session is active. The requested collection can now be read from this browser panel.</p><p>The collection contains catalog records, correspondence, and research notes prepared for this deterministic browser integration scenario. This paragraph gives the reader enough article content to exercise the same extraction path used for ordinary documents.</p><p>Access remains attached to this panel and its existing session jar. A subsequent read should return this marker without moving the panel or exposing anything entered into the login form.</p></article></main>`)
        return
      }
      this.evidence.unauthorizedRequests++
      response.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><title>Login required</title><main><article><h1>401 Authentication required</h1><p>This archive requires a human to sign in before its protected collection can be read. Enter the synthetic fixture credentials below to continue.</p><p>The protected material cannot be returned to an automated reader until authentication succeeds. The page intentionally preserves this explanatory article around its form so a browser read can report the 401 login wall without inspecting either credential field.</p><p>After the human completes the form, the archive will redirect this same browser panel back to the gated collection. Declining the handoff leaves this login page and its unauthenticated session unchanged.</p><form method="post" action="/login"><label>Username <input id="username" name="username" autocomplete="username"></label><label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label><button type="submit">Log in</button></form></article></main>`)
      return
    }
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found')
  }
}
