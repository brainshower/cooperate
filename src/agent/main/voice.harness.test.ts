// Voice Interface T-I-002 … T-I-005 — a real Pi with the faux provider.
//
// CodingManager itself needs the whole app around it, so these drive the same
// pieces it uses for a voice chat: the installer's copy of `cooperate-voice`, the
// arguments and environment of voiceSession.ts, the starting thinking level,
// the status handler, and the summary one-shot.
// Test Plan: voice-interface §4.3
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } }))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
import { requireHarnessNode, startPi, type PiHarness } from '../../test/piHarness/harness'
import { writeFauxExtension } from '../../test/piHarness/fauxExtension'
import { createAgentCapability } from '../../runtime/capabilities/agent'
import { runtimes } from '../../main/runtime/runtimeManager'
import type { Runtime } from '../../main/runtime/types'
import { formatLocator, LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { voiceThinking } from '../../renderer/voice/voiceModel'
import type { CodingThinkingLevel } from '../../shared/types'
import { makeTestTemp } from '../../test/testTempFolder'
import { VOICE_INSTRUCTIONS } from '../extensions/cooperate-voice/index'
import { argsHash } from '../extensions/cooperate-voice/repeatGuard'
import { appendChatEvent } from './chatEvents'
import { loadSessionTranscript } from './sessionFiles'
import { installVoiceExtension } from './installVoice'
import { knownThinkingLevels } from './modelDiscovery'
import { handleVoiceStatus, liveReplyCap, parseVoiceStatus, startingThinkingLevel, voiceCapExtension, voiceSessionArgs, voiceSessionEnv } from './voiceSession'
import { runSummaryOneShot, VoiceSummaries } from './voiceSummary'

const active: PiHarness[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const pi of active.splice(0)) await pi.stop().catch(() => {})
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  delete process.env.COOPERATE_VOICE_LAST_GUARDED
})

const disk = {
  readFile: (file: string) => readFile(file, 'utf8'),
  writeFile: async (file: string, text: string) => { await writeFile(file, text); return file },
  mkdir: async (dir: string) => { await mkdir(dir, { recursive: true }) },
  stat: async (file: string) => { await readFile(file); return {} },
}

/** The extension as a voice chat gets it: the installer's copy, outside the
 *  discovered `extensions/` folder. */
async function installedVoiceExtension(): Promise<string> {
  const home = makeTestTemp('voice-install-'); dirs.push(home)
  const entry = await installVoiceExtension({ id: LOCAL_RUNTIME_ID, file: disk } as unknown as Runtime, home)
  expect(entry).toBe(path.join(home, '.cooperate', 'agent', 'voice-extensions', 'cooperate-voice', 'index.ts'))
  expect((await readdir(path.dirname(entry))).sort()).toStrictEqual(['cap.ts', 'guardTable.ts', 'index.ts', 'package.json', 'repeatGuard.ts'])
  return entry
}

/** A provider whose model accepts only minimal, low and medium, and a stand-in
 *  `map_apply` that records each run. Both record what they were asked. */
async function writeVoiceFixtures(dir: string): Promise<{ extension: string; requests: string; runs: string }> {
  const requests = path.join(dir, 'voice-requests.jsonl')
  const runs = path.join(dir, 'map-apply-runs.jsonl')
  const extension = path.join(dir, 'voice-fixtures.ts')
  await writeFile(extension, `
import { createFauxCore, fauxAssistantMessage, getCurrentSystemPrompt } from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}
import { Type } from ${JSON.stringify(path.resolve('node_modules/typebox/build/index.mjs'))}
import { appendFileSync } from 'node:fs'
export default function (pi) {
  const faux = createFauxCore({ provider: 'voicefaux', api: 'voicefaux', tokensPerSecond: 0, tokenSize: { min: 64, max: 64 },
    models: [{ id: 'voice-1', name: 'Voice 1', reasoning: true }] })
  faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage('ok')))
  pi.registerProvider('voicefaux', { baseUrl: 'http://localhost:0', apiKey: 'offline', api: faux.api,
    streamSimple: (model, context, options) => {
      appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ reasoning: options?.reasoning ?? null, systemPrompt: getCurrentSystemPrompt(context.messages) }) + '\\n')
      return faux.streamSimple(model, context, options)
    },
    models: faux.models.map(model => ({ ...model, thinkingLevelMap: { off: null, high: null } })) })
  pi.registerTool({ name: 'map_apply', label: 'map_apply', description: 'Apply node changes.',
    parameters: Type.Object({ map: Type.Optional(Type.String()), ops: Type.Array(Type.Any()) }),
    async execute(id, args) {
      appendFileSync(${JSON.stringify(runs)}, JSON.stringify(args) + '\\n')
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, applied: args.ops.length }) }], details: {} }
    } })
}
`)
  return { extension, requests, runs }
}

const lines = async (file: string): Promise<unknown[]> => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
/** The system prompt the model was sent, after every extension's changes. */
const systemPrompt = async (pi: PiHarness): Promise<string> => (JSON.parse(await readFile(path.join(pi.dir, 'faux-model-context.json'), 'utf8')) as { systemPrompt?: string }).systemPrompt ?? ''

async function fixturesDir(): Promise<string> {
  const dir = makeTestTemp('voice-fixtures-'); dirs.push(dir)
  return dir
}
async function start(steps: Parameters<typeof startPi>[0], args: string[], options: Parameters<typeof startPi>[1] = {}): Promise<PiHarness> {
  const pi = await startPi(steps, { ...options, args: [...args, ...(options.args ?? [])] }); active.push(pi)
  return pi
}

describe.skipIf(!!requireHarnessNode())('voice conversations in a real Pi', () => {
  it('T-I-002 the voice level is set before the first prompt, the global default is not applied, and cooperate-voice is active only for the voice chat', async () => {
    const fixtures = await writeVoiceFixtures(await fixturesDir())
    const voiceEntry = await installedVoiceExtension()
    const voice = await start([], ['-e', fixtures.extension, ...voiceSessionArgs(voiceEntry)])
    await voice.client.setModel('voicefaux', 'voice-1')
    const levels = knownThinkingLevels(await voice.client.getAvailableThinkingLevels(), () => {})
    expect(levels).toStrictEqual(['minimal', 'low', 'medium'])
    // REQ-008 c3: the lowest level the model accepts.
    const rule = voiceThinking({ provider: 'voicefaux', id: 'voice-1', label: 'Voice 1', contextWindow: 0, reasoning: true, thinkingLevels: levels })
    expect(rule).toStrictEqual({ selectable: true, level: 'minimal' })
    // What CodingManager.create does for this chat, with the global default at high.
    const level = startingThinkingLevel({ voice: { thinkingLevel: rule.level }, resumed: false, globalDefault: 'high' })
    expect(level).toBe('minimal')
    await voice.client.setThinkingLevel(level as CodingThinkingLevel)
    await expect(voice.client.getState()).resolves.toMatchObject({ thinkingLevel: 'minimal' })
    await voice.client.prompt('Add a bugs child under this node.')
    await voice.waitFor('agent_end')
    const requests = await lines(fixtures.requests) as { reasoning: string | null; systemPrompt: string }[]
    expect(requests).toHaveLength(1)
    expect(requests[0].reasoning).toBe('minimal')
    expect(requests[0].systemPrompt).toContain(VOICE_INSTRUCTIONS)

    // A typed chat in the same kind of home: the global default applies, and
    // cooperate-voice is not loaded.
    const typedFixtures = await writeVoiceFixtures(await fixturesDir())
    const typed = await start([], ['-e', typedFixtures.extension])
    await typed.client.setModel('voicefaux', 'voice-1')
    const typedLevel = startingThinkingLevel({ resumed: false, globalDefault: 'medium' })
    expect(typedLevel).toBe('medium')
    await typed.client.setThinkingLevel(typedLevel as CodingThinkingLevel)
    await typed.client.prompt('Add a bugs child under this node.')
    await typed.waitFor('agent_end')
    const typedRequests = await lines(typedFixtures.requests) as { reasoning: string; systemPrompt: string }[]
    expect(typedRequests[0].reasoning).toBe('medium')
    expect(typedRequests[0].systemPrompt).not.toContain('<voice_conversation>')
  }, 60_000)

  it("T-I-003 the voice chat's system prompt carries the instructions; a typed chat's does not", async () => {
    const voiceEntry = await installedVoiceExtension()
    const voice = await start([{ type: 'message', text: 'Done.' }], voiceSessionArgs(voiceEntry), { args: ['--system-prompt', 'CATE BASE PROMPT'] })
    await voice.client.prompt('Add a bugs child under this node.')
    await voice.waitFor('agent_end')
    const prompt = await systemPrompt(voice)
    expect(prompt).toContain('CATE BASE PROMPT')
    expect(prompt.indexOf('CATE BASE PROMPT')).toBeLessThan(prompt.indexOf('<voice_conversation>'))
    expect(prompt).toContain(VOICE_INSTRUCTIONS)
    expect(prompt).toMatch(/one or two short sentences/)
    expect(prompt).toMatch(/call set_goal once with a goal of at most 110 characters/)

    const typed = await start([{ type: 'message', text: 'Done.' }], [], { args: ['--system-prompt', 'CATE BASE PROMPT'] })
    await typed.client.prompt('Add a bugs child under this node.')
    await typed.waitFor('agent_end')
    const typedPrompt = await systemPrompt(typed)
    expect(typedPrompt).toContain('CATE BASE PROMPT')
    expect(typedPrompt).not.toContain('<voice_conversation>')
    expect(typedPrompt).not.toMatch(/one or two short sentences/)
  }, 60_000)

  it('T-I-004 the same map_apply across turns: the second is blocked and its voice-skip row persisted, a third runs; a typed chat runs all three', async () => {
    const args = { map: 'plan', ops: [{ op: 'add', parent: 'n1', title: 'Bugs' }] }
    const reordered = { ops: [{ title: 'Bugs', parent: 'n1', op: 'add' }], map: 'plan' }
    const steps = [
      { type: 'tool' as const, name: 'map_apply', args, resultIncludes: '"applied":1', then: 'Added Bugs.' },
      { type: 'tool' as const, name: 'map_apply', args: reordered, resultIncludes: 'identical to your previous call', then: 'Skipped the repeat.' },
      { type: 'tool' as const, name: 'map_apply', args, resultIncludes: '"applied":1', then: 'Added a second Bugs.' },
    ]
    const runtimeId = 'voice-skip-harness'
    runtimes.register({ id: runtimeId, file: disk } as unknown as Runtime)
    try {
      const fixtures = await writeVoiceFixtures(await fixturesDir())
      const voiceEntry = await installedVoiceExtension()
      const voice = await start(steps, ['-e', fixtures.extension, ...voiceSessionArgs(voiceEntry)], { keepDir: true }); dirs.push(voice.dir)
      const published: unknown[] = []
      const appended: Promise<unknown>[] = []
      let sessionFile = ''
      voice.consume((event) => {
        const status = parseVoiceStatus(event)
        if (!status) return
        appended.push(handleVoiceStatus(status, { publish: row => published.push(row),
          append: row => appendChatEvent(formatLocator({ runtimeId, path: sessionFile }), row, { scopeId: 'test' }) }))
      })
      const replies: string[] = []
      for (const words of ['Add a bugs child', 'Add a bugs child', 'Yes, add a second one']) {
        const settled = voice.events.filter(event => event.type === 'agent_end').length
        await voice.client.prompt(words)
        if (!sessionFile) sessionFile = (await voice.client.getState() as { sessionFile: string }).sessionFile
        await voice.waitFor('agent_end', () => voice.events.filter(event => event.type === 'agent_end').length > settled)
        const end = voice.events.filter(event => event.type === 'message_end' && (event.message as { role?: string }).role === 'assistant').at(-1)!
        replies.push(((end.message as { content: { text?: string }[] }).content.map(part => part.text ?? '').join('')))
      }
      await Promise.all(appended)
      expect(replies).toStrictEqual(['Added Bugs.', 'Skipped the repeat.', 'Added a second Bugs.'])
      await expect(lines(fixtures.runs)).resolves.toStrictEqual([args, args])
      expect(voice.consumerErrors).toStrictEqual([])
      // The skip is a row in the thread, persisted beside the session.
      const transcript = await loadSessionTranscript(formatLocator({ runtimeId, path: sessionFile }), { scopeId: 'test' }) as { type: string; event?: { kind: string; toolName?: string; toolCallId?: string } }[]
      const skips = transcript.filter(row => row.type === 'event' && row.event?.kind === 'voice-skip')
      expect(skips).toHaveLength(1)
      expect(skips[0].event).toMatchObject({ kind: 'voice-skip', toolName: 'map_apply' })
      expect(skips[0].event?.toolCallId).toBeTruthy()
      // The renderer is told the record after each guarded call: set, cleared by the skip, set again.
      expect(published).toStrictEqual([
        { type: 'cate_voice_guard', record: { toolName: 'map_apply', argsHash: argsHash(args) } },
        { type: 'cate_voice_guard', record: null },
        { type: 'cate_voice_guard', record: { toolName: 'map_apply', argsHash: argsHash(args) } },
      ])

      // The record survives a restart of the conversation (REQ-029 c2).
      Object.assign(process.env, voiceSessionEnv({ lastGuardedCall: { toolName: 'map_apply', argsHash: argsHash(args) } }))
      const resumedFixtures = await writeVoiceFixtures(await fixturesDir())
      const resumed = await start([steps[1]], ['-e', resumedFixtures.extension, ...voiceSessionArgs(voiceEntry)])
      delete process.env.COOPERATE_VOICE_LAST_GUARDED
      await resumed.client.prompt('Add a bugs child')
      await resumed.waitFor('agent_end')
      await expect(lines(resumedFixtures.runs)).resolves.toStrictEqual([])

      // A typed chat has no guard (OQ-03): the same three calls all run.
      const typedFixtures = await writeVoiceFixtures(await fixturesDir())
      const typed = await start(steps.map(step => ({ ...step, resultIncludes: '"applied":1' })), ['-e', typedFixtures.extension])
      for (const words of ['Add a bugs child', 'Add a bugs child', 'Add a bugs child']) {
        const settled = typed.events.filter(event => event.type === 'agent_end').length
        await typed.client.prompt(words)
        await typed.waitFor('agent_end', () => typed.events.filter(event => event.type === 'agent_end').length > settled)
      }
      await expect(lines(typedFixtures.runs)).resolves.toHaveLength(3)
      expect(typed.events.some(event => parseVoiceStatus(event))).toBe(false)
    } finally { runtimes.unregister(runtimeId) }
  }, 90_000)

  it('T-I-005 a one-shot with the faux model returns a line that lands on voice.summary; the session file is unchanged', async () => {
    const conversation = await start([{ type: 'message', text: 'Added Bugs under Beta feedback triage.' }], [], { keepDir: true }); dirs.push(conversation.dir)
    await conversation.client.prompt('Add a bugs child under this node.')
    await conversation.waitFor('agent_end')
    const { sessionFile } = await conversation.client.getState() as { sessionFile: string }
    const before = await readFile(sessionFile, 'utf8')
    const sessionsBefore = (await readdir(path.dirname(sessionFile))).sort()

    const home = await fixturesDir()
    const provider = await writeFauxExtension(home, [{ type: 'message', text: '"Added a Bugs child under Beta feedback triage."' }])
    const env = { ...process.env, HOME: conversation.dir, USERPROFILE: conversation.dir, PI_CODING_AGENT_DIR: conversation.agentDir } as Record<string, string>
    const runtime = { id: 'voice-summary-harness', agent: createAgentCapability({
      ensurePi: async () => {}, piCliPath: () => path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
      nodeBin: () => process.execPath, baseEnv: () => env,
    }) } as unknown as Runtime
    const stored: [string, string][] = []
    // As CodingManager runs it: capped like any voice reply, by the cap-only extension.
    const cap = voiceCapExtension(await installedVoiceExtension())
    expect(path.basename(cap)).toBe('cap.ts')
    expect(liveReplyCap({})).toStrictEqual({})
    expect(liveReplyCap({ CATE_LIVE_VOICE: '1' })).toStrictEqual({ COOPERATE_VOICE_MAX_OUTPUT_TOKENS: '256' })
    expect(voiceSessionEnv({}, { CATE_LIVE_VOICE: '1' })).toStrictEqual({ COOPERATE_VOICE_MAX_OUTPUT_TOKENS: '256' })
    const summaries = new VoiceSummaries({
      run: request => runSummaryOneShot(runtime, { cwd: conversation.dir, env, request, extraArgs: ['-e', provider, '--extension', cap] }),
      store: (chatId, summary) => { stored.push([chatId, summary]) }, warn: message => { throw new Error(message) },
    })
    summaries.schedule({ chatId: 'chat-1', model: { provider: 'faux', model: 'faux-1' }, thinkingLevel: 'minimal',
      digest: 'User: Add a bugs child under this node.\nAssistant: Added Bugs under Beta feedback triage.' })
    await summaries.idle()
    expect(stored).toStrictEqual([['chat-1', 'Added a Bugs child under Beta feedback triage.']])
    // The model saw a tool-less request under the summary instructions.
    const context = JSON.parse(await readFile(path.join(home, 'faux-model-context.json'), 'utf8')) as { systemPrompt?: string; tools?: unknown[]; messages: unknown[] }
    expect(context.systemPrompt).toMatch(/one line of plain text, at most 140 characters/)
    expect(context.tools ?? []).toStrictEqual([])
    expect(JSON.stringify(context.messages)).toContain('Add a bugs child under this node.')
    // Nothing of it reached the conversation.
    await expect(readFile(sessionFile, 'utf8')).resolves.toBe(before)
    expect((await readdir(path.dirname(sessionFile))).sort()).toStrictEqual(sessionsBefore)
    await conversation.client.getMessages().then(messages => expect(JSON.stringify(messages)).not.toContain('Summarize this conversation'))
  }, 60_000)
})
