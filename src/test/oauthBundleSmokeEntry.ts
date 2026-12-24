import { createServer } from 'node:net'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import { registerOAuthFlows } from '../main/oauthBootstrap'

const PROVIDER_IDS = ['anthropic', 'openai-codex', 'github-copilot'] as const
const skipRegistration = process.argv.includes('--skip-registration')

if (!skipRegistration) registerOAuthFlows()

let networkAttempts = 0
globalThis.fetch = (async () => {
  networkAttempts += 1
  throw new Error('OAuth bundle smoke forbids network access')
}) as typeof fetch

async function main(): Promise<void> {
  const providers = new Map(builtinProviders().map((provider) => [provider.id, provider]))
  const results: Array<{ id: string; interaction?: string; error: string }> = []

  for (const id of PROVIDER_IDS) {
    const oauth = providers.get(id)?.auth.oauth
    if (!oauth) throw new Error(`Missing OAuth provider: ${id}`)

    const controller = new AbortController()
    let interaction: string | undefined
    let callbackPort: number | undefined
    try {
      await oauth.login({
        signal: controller.signal,
        notify(event) {
          interaction ??= `notify:${event.type}`
          if (event.type === 'auth_url') {
            const redirect = new URL(event.url).searchParams.get('redirect_uri')
            if (redirect) {
              const url = new URL(redirect)
              if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') callbackPort = Number(url.port)
            }
          }
          controller.abort(new Error('OAuth bundle smoke stopped at first interaction'))
        },
        async prompt(prompt) {
          interaction ??= `prompt:${prompt.type}`
          controller.abort(new Error('OAuth bundle smoke stopped at first interaction'))
          throw controller.signal.reason
        },
      })
      throw new Error(`${id} login unexpectedly completed`)
    } catch (error) {
      results.push({
        id,
        interaction,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    // The real Anthropic flow opens a callback socket before its first notify.
    // Rebinding proves cancellation released it, rather than merely rejecting login.
    if (callbackPort) {
      await new Promise<void>((resolve, reject) => {
        const probe = createServer()
        probe.once('error', reject)
        probe.listen(callbackPort, '127.0.0.1', () => probe.close((error) => error ? reject(error) : resolve()))
      })
    }
  }

  if (networkAttempts !== 0) throw new Error(`OAuth bundle smoke attempted ${networkAttempts} network request(s)`)
  for (const result of results) {
    if (!result.interaction) throw new Error(`${result.id} flow module did not reach an interaction: ${result.error}`)
  }

  process.stdout.write(`${JSON.stringify({ registered: !skipRegistration, networkAttempts, results })}\n`)
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
