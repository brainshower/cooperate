import { expect, it, vi, test } from 'vitest'
import voice, { chatOutputCap, capOutputTokens, SKIP_REASON, VOICE_INSTRUCTIONS, VOICE_MAX_OUTPUT_TOKENS, VOICE_STATUS_KEY, voiceOutputLimit } from './index'
import capOnly from './cap'

type Handler = (event: Record<string, unknown>, context: unknown) => unknown
function load(env: Record<string, string> = {}) {
  const handlers = new Map<string, Handler>()
  const previous = process.env.COOPERATE_VOICE_LAST_GUARDED
  if (env.COOPERATE_VOICE_LAST_GUARDED) process.env.COOPERATE_VOICE_LAST_GUARDED = env.COOPERATE_VOICE_LAST_GUARDED
  else delete process.env.COOPERATE_VOICE_LAST_GUARDED
  try { voice({ on: (name: string, handler: Handler) => { handlers.set(name, handler) } } as never) }
  finally { if (previous === undefined) delete process.env.COOPERATE_VOICE_LAST_GUARDED; else process.env.COOPERATE_VOICE_LAST_GUARDED = previous }
  const setStatus = vi.fn()
  return { handlers, setStatus, context: { ui: { setStatus } } }
}

test('T-U-090 the appended instructions carry the brevity, no-markdown, grounded-reporting and set_goal rules, no greeting or capability list; the chat is uncapped and the summary keeps 512', async () => {
  const { handlers } = load()
  const result = await handlers.get('before_agent_start')!({ systemPrompt: 'BASE PROMPT' }, {}) as { systemPrompt: string }
  expect(result.systemPrompt.startsWith('BASE PROMPT\n\n')).toBe(true)
  const text = result.systemPrompt.slice('BASE PROMPT'.length)
  expect(text).toContain(VOICE_INSTRUCTIONS)
  expect(text).toMatch(/one or two short sentences/)
  expect(text).toMatch(/No markdown, no lists, no headings, no code blocks, no emoji/)
  expect(text).toMatch(/based only on the tool results/)
  expect(text).toMatch(/Never claim an action that a tool did not confirm/)
  expect(text).toMatch(/found nothing, failed or was skipped, say so/)
  expect(text).toMatch(/call set_goal once with a goal of at most 110 characters/)
  expect(text).toMatch(/again only if the user changes direction/)
  // OQ-04: no greeting and no capability list.
  expect(text).not.toMatch(/\b(hello|hi there|welcome|greet|introduce yourself|I can help|you can ask me|capabilit)/i)
  expect(text).not.toMatch(/available tools|tools you have|here is what/i)

  expect(text).toMatch(/Long content .* goes into tool calls, never into the spoken reply/)
  // The voice chat is a Pi chat like any other: no output cap, so a long tool call is not cut off.
  expect(handlers.has('before_provider_request')).toBe(false)
  expect(chatOutputCap({})).toBeNull()
  // A live test run still lowers it (REQ-009 c3).
  const prior = process.env.COOPERATE_VOICE_MAX_OUTPUT_TOKENS
  process.env.COOPERATE_VOICE_MAX_OUTPUT_TOKENS = '256'
  try {
    const live = new Map<string, Handler>()
    voice({ on: (name: string, handler: Handler) => { live.set(name, handler) } } as never)
    expect(live.get('before_provider_request')!({ payload: { max_tokens: 64000 } }, {})).toStrictEqual({ max_tokens: 256 })
  } finally { if (prior === undefined) delete process.env.COOPERATE_VOICE_MAX_OUTPUT_TOKENS; else process.env.COOPERATE_VOICE_MAX_OUTPUT_TOKENS = prior }
  for (const asked of ['512', '4096', '0', 'many']) expect(chatOutputCap({ COOPERATE_VOICE_MAX_OUTPUT_TOKENS: asked }), asked).toBeNull()

  // capOutputTokens, used by the summary's one-shot (cap.ts).
  expect(VOICE_MAX_OUTPUT_TOKENS).toBe(512)
  const cap = (event: { payload: unknown }) => capOutputTokens(event.payload)
  expect(cap({ payload: { model: 'claude', max_tokens: 64000, messages: [] } })).toMatchObject({ max_tokens: 512 })
  expect(cap({ payload: { model: 'claude', max_tokens: 64000, thinking: { type: 'enabled', budget_tokens: 1024 } } })).toMatchObject({ max_tokens: 1536 })
  expect(cap({ payload: { model: 'qwen', max_completion_tokens: 8192, messages: [] } })).toMatchObject({ max_completion_tokens: 512 })
  expect(cap({ payload: { model: 'gpt', max_output_tokens: 32000, input: [] } })).toMatchObject({ max_output_tokens: 512 })
  expect(cap({ payload: { model: 'gemini', contents: [], config: { maxOutputTokens: 65536, systemInstruction: 's' } } }))
    .toStrictEqual({ model: 'gemini', contents: [], config: { maxOutputTokens: 512, systemInstruction: 's' } })
  // A smaller cap that is already set stays; a payload with no cap field is left alone.
  expect(capOutputTokens({ max_tokens: 256 })).toStrictEqual({ max_tokens: 256 })
  expect(capOutputTokens({ model: 'x', prompt: 'p' })).toStrictEqual({ model: 'x', prompt: 'p' })
  expect(capOutputTokens('raw')).toBe('raw')
  // The cap can be lowered for a run (a live test caps at 256) and never raised.
  expect(voiceOutputLimit({})).toBe(512)
  expect(voiceOutputLimit({ COOPERATE_VOICE_MAX_OUTPUT_TOKENS: '256' })).toBe(256)
  for (const asked of ['4096', '513', '0', '-5', 'many', '12.5', '']) expect(voiceOutputLimit({ COOPERATE_VOICE_MAX_OUTPUT_TOKENS: asked }), asked).toBe(512)
  // The summary's one-shot loads the cap and nothing else of the extension.
  const only = new Map<string, Handler>()
  capOnly({ on: (name: string, handler: Handler) => { only.set(name, handler) } } as never)
  expect([...only.keys()]).toStrictEqual(['before_provider_request'])
  expect(only.get('before_provider_request')!({ payload: { max_tokens: 8192 } }, {})).toStrictEqual({ max_tokens: 512 })
})

test('T-U-092 the hook blocks an identical guarded call with the skip reason, reports it to main, and lets the next one run', () => {
  const { handlers, setStatus, context } = load()
  const call = handlers.get('tool_call')!
  const args = { map: 'plan', ops: [{ op: 'add', parent: 'n1', title: 'Bugs' }] }
  expect(call({ toolName: 'map_apply', toolCallId: 'a', input: args }, context)).toBeUndefined()
  expect(call({ toolName: 'map_read', toolCallId: 'r', input: { id: 'n1' } }, context)).toBeUndefined()
  expect(call({ toolName: 'bash', toolCallId: 'b', input: { command: 'ls' } }, context)).toBeUndefined()
  expect(call({ toolName: 'map_apply', toolCallId: 'c', input: { ops: [{ title: 'Bugs', parent: 'n1', op: 'add' }], map: 'plan' } }, context))
    .toStrictEqual({ block: true, reason: SKIP_REASON })
  expect(call({ toolName: 'map_apply', toolCallId: 'd', input: args }, context)).toBeUndefined()
  const sent = setStatus.mock.calls.map(([key, value]) => [key, JSON.parse(value as string)])
  expect(sent.map(([key]) => key)).toStrictEqual([VOICE_STATUS_KEY, VOICE_STATUS_KEY, VOICE_STATUS_KEY])
  expect(sent[0][1]).toMatchObject({ kind: 'guard', record: { toolName: 'map_apply' } })
  expect(sent[1][1]).toStrictEqual({ kind: 'skip', toolName: 'map_apply', toolCallId: 'c', record: null })
  expect(sent[2][1]).toMatchObject({ kind: 'guard', record: { toolName: 'map_apply' } })
  // Arguments never travel on the side channel, only their hash.
  expect(JSON.stringify(setStatus.mock.calls)).not.toContain('Bugs')
})

test('T-U-092 the record survives a restart through the environment, and a failed write does not count as made', () => {
  const first = load()
  first.handlers.get('tool_call')!({ toolName: 'write', toolCallId: 'a', input: { path: 'a.md', content: 'x' } }, first.context)
  const record = JSON.parse(first.setStatus.mock.calls[0][1] as string).record
  const resumed = load({ COOPERATE_VOICE_LAST_GUARDED: JSON.stringify(record) })
  expect(resumed.handlers.get('tool_call')!({ toolName: 'write', toolCallId: 'b', input: { content: 'x', path: 'a.md' } }, resumed.context))
    .toMatchObject({ block: true })

  const failing = load()
  failing.handlers.get('tool_call')!({ toolName: 'edit', toolCallId: 'e1', input: { path: 'a.md', edits: [] } }, failing.context)
  failing.handlers.get('tool_result')!({ toolName: 'edit', toolCallId: 'e1', isError: true }, failing.context)
  expect(JSON.parse(failing.setStatus.mock.calls.at(-1)![1] as string)).toStrictEqual({ kind: 'guard', record: null })
  expect(failing.handlers.get('tool_call')!({ toolName: 'edit', toolCallId: 'e2', input: { path: 'a.md', edits: [] } }, failing.context)).toBeUndefined()
})

test('T-U-12.D8.01 the voice section routes handed-off cards to that agent\'s board and its own to the shared voice board', () => {
  expect(VOICE_INSTRUCTIONS).toContain("When you hand work to a chat or a worker, put its cards on that agent's to-do board")
  expect(VOICE_INSTRUCTIONS).toContain('use the shared voice to-do board. todo_board returns it and creates it the first time')
})
