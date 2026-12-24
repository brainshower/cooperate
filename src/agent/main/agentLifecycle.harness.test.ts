// Test Plans: phase-3b-pi-runtime §4.2, remote-connection §4.5.4
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { handleCodingEvent, useCodingStore } from '../renderer/codingStore'
import { startPi, requireHarnessNode, type PiHarness } from '../../test/piHarness/harness'
import { startFakeOpenAi } from '../../test/piHarness/fakeOpenAi'
import { normalizeAgentHookPayload } from '../../shared/agentHooks'
import { AgentLifecycleController, runAgentTurn } from './agentLifecycle'
import { createServer } from 'node:net'
import { unreachablePlace } from '../../shared/modelServerPlace'
import { makeTestTemp } from '../../test/testTempFolder'

const active: Array<{ pi: PiHarness; lifecycle: AgentLifecycleController }> = []
const servers: Array<Awaited<ReturnType<typeof startFakeOpenAi>>> = []
const askExtension = path.resolve('src/agent/extensions/cooperate-ask-user/index.ts')
const askStep = { type: 'tool' as const, name: 'ask_user', args: { questions: [{ question: 'Choose?', options: [{ label: 'Alpha' }] }] }, resultIncludes: 'Alpha', then: 'answered Alpha' }
const suite = requireHarnessNode() ? describe.skip : describe

async function harness(...args: Parameters<typeof startPi>) {
  const pi = await startPi(...args)
  const key = pi.dir
  const states: Array<{ type: unknown; state: string; running: boolean }> = []
  const published: Array<Record<string, unknown>> = []
  const timeline: Array<{ type: unknown; at: number; id?: unknown }> = []
  const hooks: string[] = []
  const lifecycle = new AgentLifecycleController(pi.client, {
    publish(event) {
      published.push(event)
      timeline.push({ type: event.type, at: performance.now(), id: 'id' in event ? event.id : undefined })
      handleCodingEvent(key, event as { type: string })
    },
  })
  active.push({ pi, lifecycle })
  pi.consume((event) => {
    timeline.push({ type: event.type, at: performance.now(), id: event.id })
    handleCodingEvent(key, event as { type: string })
    lifecycle.dispatch(event as { type: string })
    const hook = normalizeAgentHookPayload('pi', key, { event: event.type })
    if (hook) hooks.push(hook.kind)
    states.push({ type: event.type, state: lifecycle.lifecycle.state, running: useCodingStore.getState().panels[key]?.running ?? false })
  })
  return { pi, lifecycle, key, states, published, hooks, timeline }
}

afterEach(async () => {
  const errors = active.flatMap(({ pi }) => pi.consumerErrors)
  const cleanup = await Promise.allSettled(active.splice(0).map(async ({ pi, lifecycle }) => { lifecycle.dispose(); await pi.stop() }))
  await Promise.all(servers.splice(0).map((server) => server.close()))
  expect(cleanup.filter((result) => result.status === 'rejected')).toStrictEqual([])
  expect(errors).toStrictEqual([])
})

suite('Phase 3b.2 lifecycle through real Pi RPC', { timeout: 30_000 }, () => {
  test('recovers an image dimension rejection without running the screenshot tool again', async () => {
    const rootDir = makeTestTemp('image-retry-')
    const image = await sharp({ create: { width: 300, height: 1600, channels: 3, background: 'white' } }).png().toBuffer()
    const extension = path.join(rootDir, 'screenshot.ts')
    await writeFile(extension, `export default function(pi) { pi.registerTool({ name: 'extension_screenshot', label: 'Screenshot', description: 'Test', parameters: { type: 'object', properties: {} }, async execute() { return { content: [{ type: 'image', mimeType: 'image/png', data: ${JSON.stringify(image.toString('base64'))} }, { type: 'text', text: '{"width":300,"height":1600}' }], details: {} } } }) }`)
    const { pi, lifecycle } = await harness([
      { type: 'tool', name: 'extension_screenshot', args: {}, resultIncludes: '', then: '', continue: true },
      { type: 'message', stopReason: 'error', errorMessage: 'image dimensions exceed max allowed size: 1000 pixels' },
      { type: 'message', text: 'recovered' },
    ], { rootDir, args: ['-e', path.resolve('src/agent/extensions/cooperate-artifact/index.ts'), '-e', extension] })
    const result = await runAgentTurn(pi.client, lifecycle, 'check screenshot')
    expect(result.text).toBe('recovered')
    expect(pi.events.filter(event => event.type === 'tool_execution_start' && event.toolName === 'extension_screenshot')).toHaveLength(1)
    const context = JSON.parse(await readFile(path.join(rootDir, 'faux-model-context.json'), 'utf8'))
    const screenshot = context.messages.find((message: { toolName?: string }) => message.toolName === 'extension_screenshot')
    await expect(sharp(Buffer.from(screenshot.content[0].data, 'base64')).metadata()).resolves.toMatchObject({ width: 188, height: 1000 })
  })

  test('T-I-3b.2.01 / T-I-3b.2.11 retries without finishing and returns the final assistant text', async () => {
    const { pi, lifecycle, states, hooks } = await harness([
      { type: 'message', stopReason: 'error', errorMessage: '429 rate limit exceeded' },
      { type: 'message', text: 'successful retry' },
    ])
    await pi.client.setAutoRetry(true)
    const result = await runAgentTurn(pi.client, lifecycle, 'retry')
    expect(pi.events.some((event) => event.type === 'agent_end' && event.willRetry === true)).toBe(true)
    expect(states.filter((event) => event.type === 'agent_end').every((event) => event.state === 'working' && event.running)).toBe(true)
    expect(pi.events.filter((event) => event.type === 'agent_settled')).toHaveLength(1)
    expect(lifecycle.lifecycle.state).toBe('settled')
    expect(result.text).toBe('successful retry')
    expect(result.message).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'successful retry' }] })
    expect(hooks).toContain('turn-end')
  })

  test('T-I-3b.2.02 keeps running across a queued follow-up', async () => {
    const { pi, lifecycle, states } = await harness([{ type: 'message', text: 'first response '.repeat(10) }, { type: 'message', text: 'second' }], { tokensPerSecond: 100, tokenSize: 1 })
    await pi.client.prompt('start')
    await pi.waitFor('message_update')
    await pi.client.followUp('follow up')
    await pi.waitFor('agent_settled')
    expect(states.filter((event) => event.type === 'turn_end')).toHaveLength(2)
    expect(states.filter((event) => event.type === 'turn_end').every((event) => event.state === 'working' && event.running)).toBe(true)
    expect(pi.events.some((event) => event.type === 'message_end' && JSON.stringify(event).includes('second'))).toBe(true)
    expect(states.filter((event) => event.type === 'agent_end')).toHaveLength(1)
    expect(states.filter((event) => event.type === 'agent_end').every((event) => event.state === 'working' && event.running)).toBe(true)
    expect(lifecycle.lifecycle.state).toBe('settled')
  })

  test('T-I-3b.2.03 remains working throughout threshold auto-compaction', async () => {
    const rootDir = makeTestTemp('compaction-')
    const settings = path.join(rootDir, 'settings-fixture.json')
    await writeFile(settings, JSON.stringify({ compaction: { enabled: true, reserveTokens: 127000, keepRecentTokens: 100 } }))
    const { pi, lifecycle, states } = await harness([
      { type: 'message', text: 'history '.repeat(2000) },
      { type: 'message', text: 'compact summary' },
      { type: 'message', text: 'prefix summary' },
    ], { rootDir, configFiles: { 'settings.json': settings } })
    await pi.client.prompt('generate history')
    await pi.waitFor('agent_settled')
    expect(states.some((event) => event.type === 'compaction_start')).toBe(true)
    expect(states.some((event) => event.type === 'compaction_end')).toBe(true)
    expect(states.filter((event) => event.type === 'compaction_start' || event.type === 'compaction_end').every((event) => event.state === 'working' && event.running)).toBe(true)
    expect(lifecycle.lifecycle.state).toBe('settled')
  })

  test('T-I-3b.2.04 waits for the real ask_user answer, resumes, then finishes', async () => {
    const { pi, lifecycle, published } = await harness([askStep], { args: ['-e', askExtension] })
    await pi.client.prompt('ask')
    const request = await pi.waitFor('extension_ui_request')
    expect(lifecycle.lifecycle).toStrictEqual({ state: 'waiting', openDialogs: 1 })
    pi.client.writeRaw({ type: 'extension_ui_response', id: request.id, value: JSON.stringify({ answers: [['Alpha']] }) })
    lifecycle.dispatch({ type: 'dialog-answered', id: String(request.id) })
    expect(lifecycle.lifecycle).toStrictEqual({ state: 'working', openDialogs: 0 })
    await pi.waitFor('agent_settled')
    expect(published.filter((event) => event.type === 'cate_agent_state').map((event) => event.state)).toStrictEqual(['working', 'waiting', 'working', 'settled'])
    expect(published.filter((event) => event.type === 'cate_agent_state').map((event) => event.state)).toStrictEqual(['working', 'waiting', 'working', 'settled'])
  })

  test('T-I-3b.2.05 expires an unanswered dialog at its 1500ms arrival timeout', async () => {
    const rootDir = makeTestTemp('dialog-')
    const extension = path.join(rootDir, 'timeout.ts')
    await writeFile(extension, `export default function(pi) { pi.registerTool({name:'timed_dialog',label:'Timed',description:'Timed',parameters:{type:'object',properties:{}},async execute(id,args,signal,onUpdate,ctx){ const value = await ctx.ui.confirm('Timed question','Body',{timeout:1500}); await new Promise(resolve => setTimeout(resolve, 750)); return {content:[{type:'text',text:'default:'+value}],details:{}} } } ) }`)
    const { pi, lifecycle, published, timeline } = await harness([{ type: 'tool', name: 'timed_dialog', args: {}, resultIncludes: 'default:false', then: 'timeout default observed' }], { rootDir, args: ['-e', extension] })
    const response = vi.spyOn(pi.client, 'writeRaw')
    await pi.client.prompt('ask timeout')
    const request = await pi.waitFor('extension_ui_request')
    const start = performance.now()
    expect(lifecycle.lifecycle.state).toBe('waiting')
    await pi.waitFor('agent_settled')
    expect(performance.now() - start).toBeLessThan(3500)
    expect(published).toContainEqual({ type: 'cate_ui_request_expired', id: request.id })
    const arrived = timeline.find((event) => event.type === 'extension_ui_request' && event.id === request.id)!
    const expired = timeline.find((event) => event.type === 'cate_ui_request_expired' && event.id === request.id)!
    expect(expired.at - arrived.at).toBeGreaterThanOrEqual(1450)
    expect(expired.at - arrived.at).toBeLessThan(2000)
    const toolEnded = timeline.find((event) => event.type === 'tool_execution_end')!
    expect(toolEnded.at - expired.at).toBeGreaterThan(500)
    expect(response).not.toHaveBeenCalled()
    expect(pi.events.some((event) => event.type === 'tool_execution_end' && JSON.stringify(event).includes('default:false'))).toBe(true)
    expect(lifecycle.lifecycle.state).toBe('settled')
  })

  test('T-I-3b.2.06 stops ask_user within five seconds and reports dismissal', async () => {
    const { pi, lifecycle } = await harness([askStep], { args: ['-e', askExtension] })
    await pi.client.prompt('ask')
    await pi.waitFor('extension_ui_request')
    const start = performance.now()
    await lifecycle.stop()
    await pi.waitFor('agent_settled')
    expect(performance.now() - start).toBeLessThan(5000)
    expect(lifecycle.lifecycle.state, JSON.stringify(pi.events.filter((event) => event.type === 'message_end'))).toBe('aborted')
    expect(pi.events.some((event) => event.type === 'tool_execution_end' && /dismiss/i.test(JSON.stringify(event)))).toBe(true)
  })

  test('T-I-3b.2.07 clears steering and follow-up before abort with no extra model call', async () => {
    const { pi, lifecycle } = await harness([{ type: 'message', text: 'slow '.repeat(100) }, { type: 'message', text: 'must not run' }], { tokensPerSecond: 5, tokenSize: 1 })
    await pi.client.prompt('start')
    await pi.waitFor('message_update')
    await pi.client.steer('steer text')
    await pi.client.followUp('follow text')
    await expect(lifecycle.stop()).resolves.toStrictEqual({ steering: ['steer text'], followUp: ['follow text'] })
    await pi.waitFor('agent_settled')
    expect(lifecycle.lifecycle.state).toBe('aborted')
    expect(pi.events.filter((event) => event.type === 'message_start' && (event.message as {role?:string})?.role === 'assistant')).toHaveLength(1)
    expect(JSON.parse(await readFile(path.join(pi.dir, 'faux-pending.json'), 'utf8'))).toBe(1)
  })

  test('T-I-3b.2.08 aborts streaming without a timeout error and observes settle before abort response', async () => {
    const { pi, lifecycle } = await harness([{ type: 'message', text: 'slow '.repeat(100) }], { tokensPerSecond: 5, tokenSize: 1 })
    await pi.client.prompt('start')
    await pi.waitFor('message_update')
    const abort = vi.spyOn(pi.client, 'abort')
    await lifecycle.stop()
    await pi.waitFor('agent_settled')
    await abort.mock.results[0].value // the actual abort response, not a concurrent RPC barrier
    expect(lifecycle.lifecycle.state).toBe('aborted')
    const settledAt = pi.wire.findIndex((event) => event.type === 'agent_settled')
    const abortAt = pi.wire.findIndex((event) => event.type === 'response' && event.command === 'abort')
    expect(abortAt).toBeGreaterThan(settledAt)
    expect(pi.events.some((event) => event.type === 'error')).toBe(false)
  })

  test('T-I-3b.2.09 classifies a scripted provider failure verbatim', async () => {
    const { pi, lifecycle } = await harness([{ type: 'message', stopReason: 'error', errorMessage: 'scripted provider failure' }])
    await pi.client.prompt('fail')
    await pi.waitFor('agent_settled')
    expect(lifecycle.lifecycle).toStrictEqual({ state: 'failed', openDialogs: 0, errorMessage: 'scripted provider failure' })
  })

  test('T-I-3b.2.10 classifies an unexpected real child exit as failed', async () => {
    const { pi, lifecycle } = await harness([{ type: 'message', text: 'slow '.repeat(100) }], { tokensPerSecond: 5, tokenSize: 1 })
    await pi.client.prompt('start')
    await pi.waitFor('message_update')
    const exit = new Promise<void>((resolve) => pi.client.onExit((code) => { lifecycle.dispatch({ type: 'process-exited', message: `Pi process exited (code ${code})` }); resolve() }))
    const { getActivePiPids } = await import('../../test/piHarness/harness')
    process.kill(getActivePiPids()[0], 'SIGKILL')
    await exit
    expect(lifecycle.lifecycle.state).toBe('failed')
    expect(lifecycle.lifecycle.errorMessage).toContain('Pi process exited')
  })

  for (const fail of [false, true]) {
    test(fail ? 'T-I-3b.2.13 preserves the custom HTTP 403 body through the lifecycle and chat banner' : 'T-I-3b.2.12 completes a hand-authored OpenAI-compatible provider turn over real HTTP', async () => {
      const body = '{"code":"loopback-only","error":"plaintext requests are accepted only from loopback; cluster peers must use the mTLS ingress"}'
      const server = await startFakeOpenAi(fail ? body : undefined)
      servers.push(server)
      const rootDir = makeTestTemp('custom-http-')
      const config = path.join(rootDir, 'models-fixture.json')
      await writeFile(config, JSON.stringify({ providers: { 'custom-openai': { baseUrl: server.baseUrl, api: 'openai-completions', apiKey: 'offline', models: [{ id: 'offline-model', name: 'Offline', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }))
      const { pi, lifecycle, key } = await harness([], { rootDir, configFiles: { 'models.json': config } })
      await pi.client.setModel('custom-openai', 'offline-model')
      await pi.client.prompt('test custom provider')
      await pi.waitFor('agent_settled')
      expect(server.requests).toHaveLength(1)
      expect(server.requests[0]).toMatchObject({ url: '/v1/chat/completions', body: { model: 'offline-model', stream: true } })
      if (fail) {
        expect(lifecycle.lifecycle.state).toBe('failed')
        // Pi's OpenAI SDK unwraps the JSON `error` field before the RPC event.
        // Cate must retain exactly what Pi supplies, including the entire error text.
        const piError = (pi.events.find((event) => event.type === 'message_end' && (event.message as { stopReason?: string })?.stopReason === 'error')?.message as { errorMessage: string }).errorMessage
        expect(piError).toBe('403 "plaintext requests are accepted only from loopback; cluster peers must use the mTLS ingress"')
        expect(lifecycle.lifecycle.errorMessage).toBe(piError)
        expect(useCodingStore.getState().panels[key].messages.slice().reverse().find((message) => message.type === 'system' && message.kind === 'error')).toMatchObject({ text: piError })
        expect(useCodingStore.getState().panels[key].lifecycle.errorMessage).toBe(lifecycle.lifecycle.errorMessage)
      } else {
        expect(lifecycle.lifecycle.state).toBe('settled')
        expect(useCodingStore.getState().panels[key].messages.at(-1)).toMatchObject({ text: 'custom provider works' })
      }
    })
  }

  test('T-I-23.1.14 a custom endpoint at a closed port fails as unreachable and carries the endpoint address', async () => {
    // A port nothing listens on: bind one, then close it.
    const port = await new Promise<number>((resolve) => {
      const probe = createServer()
      probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)) })
    })
    const baseUrl = `http://127.0.0.1:${port}/v1`
    const rootDir = makeTestTemp('closed-port-')
    const config = path.join(rootDir, 'models-fixture.json')
    await writeFile(config, JSON.stringify({ providers: { 'custom-openai-lab': { baseUrl, api: 'openai-completions', apiKey: 'offline', models: [{ id: 'offline-model', name: 'Offline', reasoning: false, input: ['text'], contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }))
    const pi = await startPi([], { rootDir, configFiles: { 'models.json': config } })
    const key = pi.dir
    const lifecycle = new AgentLifecycleController(pi.client, { publish(event) { handleCodingEvent(key, event as { type: string }) } })
    active.push({ pi, lifecycle })
    // What CodingManager does for a remote workspace: the failing assistant message
    // carries where it happened into the lifecycle.
    pi.consume((event) => {
      handleCodingEvent(key, event as { type: string })
      const message = event.message as { role?: string; stopReason?: string; errorMessage?: string; provider?: string } | undefined
      const failurePlace = event.type === 'message_end' && message?.role === 'assistant' && message.stopReason === 'error' && message.errorMessage
        ? unreachablePlace(message.errorMessage, { server: 'me@build-box', provider: message.provider, modelServers: [{ id: 'custom-openai-lab', baseUrl }] })
        : undefined
      lifecycle.dispatch(failurePlace ? { ...(event as { type: string }), failurePlace } : event as { type: string })
    })
    await pi.client.setAutoRetry(false)
    await pi.client.setModel('custom-openai-lab', 'offline-model')
    await pi.client.prompt('reach the model server')
    await pi.waitFor('agent_settled')

    const piError = (pi.events.find((event) => event.type === 'message_end' && (event.message as { stopReason?: string })?.stopReason === 'error')?.message as { errorMessage: string }).errorMessage
    expect(piError).toBe('Connection error.')
    expect(lifecycle.lifecycle).toMatchObject({ state: 'failed', errorMessage: 'Connection error.', errorPlace: { server: 'me@build-box', address: `http://127.0.0.1:${port}` } })
    const row = useCodingStore.getState().panels[key].messages.slice().reverse().find((message) => message.type === 'system' && message.kind === 'error')
    expect(row).toMatchObject({ text: 'Connection error.', failureCode: 'providerUnreachable', failurePlace: { server: 'me@build-box', address: `http://127.0.0.1:${port}` } })
  })
})
