import { afterEach, describe, expect, it, vi, test } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUILTIN_API_KEY_PROVIDERS } from '../shared/connectionProviders'
import { cancelKeyCheck, checkKey, KEY_CHECKS } from './keyCheck'
import { makeTestTemp } from '../test/testTempFolder'
// Only the environment-key test below loads the auth handlers; these seams keep
// its auth.json in a temp folder and its IPC in memory.
const authFixture = vi.hoisted(() => ({
  dir: '', handlers: new Map<string, (...args: any[]) => any>(),
}))
vi.mock('electron', () => ({
  ipcMain: { handle: (id: string, fn: (...args: any[]) => any) => authFixture.handlers.set(id, fn) },
  shell: { openExternal: vi.fn() },
}))
vi.mock('../agent/main/codingDir', () => ({
  sharedAuthPath: () => path.join(authFixture.dir, 'auth.json'),
}))
vi.mock('../agent/main/customModels', () => ({ readCustomOpenAIProviders: async () => [] }))
vi.mock('./windowRegistry', () => ({ broadcastToAll: vi.fn() }))
// Every main-process log line is captured, so a test can prove a key never reaches the log.
const logLines = vi.hoisted(() => [] as unknown[][])
vi.mock('./logger', () => {
  const record = (...line: unknown[]) => { logLines.push(line) }
  return { default: { error: record, warn: record, info: record, debug: record, log: record } }
})
vi.mock('./serviceChoice', () => ({ reconcileConnectionChoices: vi.fn(async () => {}), adoptFirstSpeechService: vi.fn(async () => {}) }))
afterEach(() => {
  vi.unstubAllGlobals(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks()
})
describe('phase 17 key checks', () => {
  it('phase17 T-U-040 covers every keyed service with an HTTPS check', () => {
    expect(Object.keys(KEY_CHECKS).sort()).toStrictEqual([...BUILTIN_API_KEY_PROVIDERS.map(provider=>provider.id),'deepgram','firecrawl','brave','github'].sort())
    const expectedHosts:Record<string,string>={anthropic:'api.anthropic.com',openai:'api.openai.com',google:'generativelanguage.googleapis.com',groq:'api.groq.com',openrouter:'openrouter.ai',xai:'api.x.ai',mistral:'api.mistral.ai',deepseek:'api.deepseek.com',moonshotai:'api.moonshot.ai',zai:'api.z.ai',minimax:'api.minimax.io',cerebras:'api.cerebras.ai',together:'api.together.xyz',fireworks:'api.fireworks.ai',huggingface:'huggingface.co','cloudflare-workers-ai':'api.cloudflare.com','vercel-ai-gateway':'ai-gateway.vercel.sh',deepgram:'api.deepgram.com',firecrawl:'api.firecrawl.dev',brave:'api.search.brave.com',github:'api.github.com'}
    expect(Object.keys(expectedHosts).sort()).toStrictEqual(Object.keys(KEY_CHECKS).sort())
    for (const [id,build] of Object.entries(KEY_CHECKS)) {
      const url=new URL(build('canary').url)
      expect(url.protocol,id).toBe('https:');expect(url.hostname,id).toBe(expectedHosts[id])
    }
    // There are currently no presence-only services: every entry contacts its company.

  })
  it.each([[200,'saved'],[401,'rejected'],[403,'rejected'],[429,'unreachable'],[500,'unreachable'],[404,'unreachable']])('phase17 T-U-041 maps HTTP %s to %s', async (status, result) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: Number(status) })))
    await expect(checkKey('groq', 'secret', crypto.randomUUID(), 1)).resolves.toStrictEqual({ result })
  })
  it('phase17 T-U-041 handles network errors and the ten-second timeout', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('secret-value')))
    await expect(checkKey('groq', 'secret-value', 'network', 1)).resolves.toStrictEqual({ result: 'unreachable' })
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted'))))))
    const pending = checkKey('groq','secret-value','timeout',1)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(pending).resolves.toStrictEqual({ result: 'unreachable' })
  })
  it('phase17 T-U-041 scopes cancellation to the initiating window', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted'))))))
    const pending = checkKey('openai','secret','cancel',42)
    cancelKeyCheck(7,'cancel')
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(false)
    cancelKeyCheck(42,'cancel')
    await expect(pending).resolves.toStrictEqual({ result: 'cancelled' })
  })
  it('phase17 T-U-042 the canary goes only in the request to its provider and nowhere else',
    async () => {
      const printed: unknown[][] = []
      for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        vi.spyOn(console, method).mockImplementation((...line: unknown[]) => { printed.push(line) })
      }
      logLines.length = 0
      // Each answer a company might give, including one that echoes the key back.
      const answers = (canary: string) => [
        () => new Response('', { status: 200 }),
        () => new Response(JSON.stringify({ error: `bad key ${canary}` }), { status: 401 }),
        () => new Response(JSON.stringify({ error: { message: canary } }), { status: 400 }),
        () => new Response(canary, { status: 500 }),
        () => { throw new Error(`connect failed for ${canary}`) },
      ]
      for (const id of Object.keys(KEY_CHECKS)) {
        const canary = `key-canary-${id}`
        for (const [index, answer] of answers(canary).entries()) {
          const fetcher = vi.fn(async () => answer())
          vi.stubGlobal('fetch', fetcher)
          let result: unknown
          let thrown: unknown
          try { result = await checkKey(id, canary, `canary-${id}-${index}`, 1) }
          catch (error) { thrown = error }
          expect(thrown, id).toBeUndefined()
          expect(JSON.stringify(result), id).not.toContain(canary)
          expect(fetcher, id).toHaveBeenCalledOnce()
          const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
          expect(new URL(url).hostname, id).toBe(new URL(KEY_CHECKS[id](canary).url).hostname)
          expect(url, id).not.toContain(canary)
          expect(JSON.stringify(init.headers), id).toContain(canary)
        }
      }
      const captured = JSON.stringify([printed, logLines])
      expect(captured).not.toContain('key-canary-')
    })
  it('phase17 T-U-041 Save anyway makes no network request', async () => {
    vi.stubGlobal('fetch',vi.fn())
    await expect(checkKey('brave','key','skip',1,true)).resolves.toStrictEqual({ result:'saved' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

test('phase17 T-U-041 Google invalid-key HTTP 400 is rejected while other bad requests remain unavailable',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:400,status:'INVALID_ARGUMENT',details:[{reason:'API_KEY_INVALID'}]}}),{status:400})))
  await expect(checkKey('google','made-up-invalid-key','google-invalid-key',1)).resolves.toStrictEqual({result:'rejected'})
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:400,message:'Unsupported request'}}),{status:400})))
  await expect(checkKey('google','made-up-invalid-key','google-bad-request',1)).resolves.toStrictEqual({result:'unreachable'})
})

test.each([
  ['xai',400,{error:'Incorrect API key provided.'}],
  ['brave',422,{error:{code:'SUBSCRIPTION_TOKEN_INVALID',meta:{component:'authentication'}}}],
] as const)('phase17 T-U-041 %s explicit invalid-key response is rejected, while unrelated validation failures remain unavailable',async(id,status,body)=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(body),{status})))
  await expect(checkKey(id,'made-up-invalid-key',`${id}-invalid-key`,1)).resolves.toStrictEqual({result:'rejected'})
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'REQUEST_INVALID',message:'Invalid query'}}),{status})))
  await expect(checkKey(id,'made-up-invalid-key',`${id}-bad-request`,1)).resolves.toStrictEqual({result:'unreachable'})
})

test('phase17 T-U-041 blank, duplicate and unknown-service requests are abandoned without claiming company rejection',async()=>{
  const fetcher=vi.fn((_url,options:RequestInit)=>new Promise<Response>((_resolve,reject)=>options.signal?.addEventListener('abort',()=>reject(new Error('aborted')))))
  vi.stubGlobal('fetch',fetcher)
  await expect(checkKey('openai','   ','blank',1)).resolves.toStrictEqual({result:'cancelled'})
  await expect(checkKey('openai','canary','',1)).resolves.toStrictEqual({result:'cancelled'})
  await expect(checkKey('unknown-service','canary','unknown',1)).resolves.toStrictEqual({result:'cancelled'})
  expect(fetcher).not.toHaveBeenCalled()
  const first=checkKey('openai','canary','duplicate',1)
  await expect(checkKey('openai','canary','duplicate',1)).resolves.toStrictEqual({result:'cancelled'})
  expect(fetcher).toHaveBeenCalledOnce()
  cancelKeyCheck(1,'duplicate')
  await expect(first).resolves.toStrictEqual({result:'cancelled'})
})

const ENV_VARIABLES: Record<string, string> = {
  openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openrouter: 'OPENROUTER_API_KEY',
  google: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY', xai: 'XAI_API_KEY', mistral: 'MISTRAL_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY', moonshotai: 'MOONSHOT_API_KEY', zai: 'ZAI_API_KEY',
  minimax: 'MINIMAX_API_KEY', cerebras: 'CEREBRAS_API_KEY', together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY', huggingface: 'HF_TOKEN', 'cloudflare-workers-ai': 'CLOUDFLARE_API_KEY',
  'vercel-ai-gateway': 'AI_GATEWAY_API_KEY',
}
test('phase17 T-U-039 environment keys are never sent to a check on save and never written', async () => {
  authFixture.dir = makeTestTemp('env-keys-')
  const { AuthManager, apiKeyProviders } = await import('../agent/main/authManager')
  const { registerAuthHandlers } = await import('../agent/main/ipcAuth')
  const { AUTH_SAVE_API_KEY } = await import('../shared/ipc-channels')
  const manager = new AuthManager()
  registerAuthHandlers(manager)
  const save = (request: Record<string, unknown>) =>
    authFixture.handlers.get(AUTH_SAVE_API_KEY)!({ sender: { id: 3 } }, request)
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push(`${url} ${JSON.stringify(init.headers)}`)
    return new Response('', { status: 200 })
  }))
  try {
    // Every key provider has an environment key, each a distinct made-up canary.
    const providers = apiKeyProviders().map(provider => provider.id)
    expect(providers.sort()).toStrictEqual(Object.keys(ENV_VARIABLES).sort())
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', ''); vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', '')
    const canaries = providers.map(id => `ENV-CANARY-${id}`)
    providers.forEach((id, index) => vi.stubEnv(ENV_VARIABLES[id], canaries[index]))
    const statuses = await manager.status()
    for (const id of providers) {
      const fromEnvironment = statuses.some(status => status.id === id && status.method === 'env' && status.connected)
      expect(fromEnvironment, id).toBe(true)
      await manager.verify(id)
    }

    // Saving from an environment-only row with nothing typed checks and saves nothing.
    for (const id of providers) {
      await expect(save({ id, key: '', requestId: `empty-${id}` }), id).resolves.toStrictEqual({ result: 'cancelled' })
    }
    expect(requests).toStrictEqual([])

    // A typed key is the only key the check sees, and the only one written.
    await expect(save({ id: 'groq', key: 'typed-made-up-key', requestId: 'typed' })).resolves.toStrictEqual({ result: 'saved' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toContain('typed-made-up-key')

    const written = fs.readdirSync(authFixture.dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8')).join('\n')
    expect(JSON.parse(fs.readFileSync(path.join(authFixture.dir, 'auth.json'), 'utf8')))
      .toStrictEqual({ groq: { type: 'api_key', key: 'typed-made-up-key' } })
    for (const canary of canaries) {
      expect(written).not.toContain(canary)
      expect(requests.join('\n')).not.toContain(canary)
    }
  } finally {
    fs.rmSync(authFixture.dir, { recursive: true, force: true })
  }
})
