import { describe, expect, it, vi, test } from "vitest"
import registerAskUser, { ASK_USER_SECTION } from "./index"

function registeredTool() {
  let tool: any
  registerAskUser({ registerTool: (value: any) => { tool = value }, on: () => {} } as any)
  return tool
}

describe("cooperate-ask-user", () => {
  it("rejects calls containing no non-blank question without opening UI", async () => {
    const input = vi.fn()
    const result = await registeredTool().execute(
      "call-1",
      { questions: [{ question: "   " }] },
      undefined,
      undefined,
      { ui: { input } },
    )

    expect(input).not.toHaveBeenCalled()
    expect(result).toStrictEqual({
      content: [{ type: "text", text: "No question was provided." }],
      details: { questions: [], answers: [] },
    })
  })

  it("round-trips one structured envelope and sanitizes answer values", async () => {
    const questions = [
      { question: "Which target?", options: [{ label: "Desktop" }], allowOther: true },
      { question: "Any constraints?" },
    ]
    const input = vi.fn(async (_title: string, _defaultValue: string) =>
      JSON.stringify({ answers: [["Desktop", 42], []] }),
    )
    const result = await registeredTool().execute(
      "call-1",
      { questions },
      undefined,
      undefined,
      { ui: { input } },
    )

    expect(input).toHaveBeenCalledTimes(1)
    const [title, defaultValue] = input.mock.calls[0]
    expect(defaultValue).toBe("")
    expect(title.startsWith("cate-ask-user:")).toBe(true)
    expect(JSON.parse(title.slice("cate-ask-user:".length))).toStrictEqual({ questions: questions.map(({ allowOther: _ignored, ...q }) => q) })
    expect(result.content[0].text).toBe(
      "The user answered:\n- Which target?\n  Desktop\n- Any constraints?\n  (no answer)",
    )
    expect(result.details.answers).toStrictEqual([["Desktop"], []])
  })

  it.each([undefined, "not json", JSON.stringify({ answers: [[], []] })])(
    "treats a dismissed or unusable response as unanswered",
    async (raw) => {
      const result = await registeredTool().execute(
        "call-1",
        { questions: [{ question: "Continue?" }] },
        undefined,
        undefined,
        { ui: { input: vi.fn(async () => raw) } },
      )

      expect(result.content[0].text).toBe("The user dismissed the question(s) without answering. Proceed on your best judgement, or ask again later and more narrowly.")
      expect(result.details.answers).toStrictEqual([])
    },
  )
})

const question = { question: "Choose?", options: [{ label: "Alpha" }, { label: "Beta" }], allowOther: false }
const execute = (params: any, raw?: object) => registeredTool().execute("call", params, undefined, undefined, { ui: { input: async () => raw === undefined ? undefined : JSON.stringify(raw) } })
test("T-U-4.1.12 ask_user schema accepts reason, timeoutSeconds, onTimeout; rejects timeout without disposition; allowOther false still allows text", async () => {
  const tool = registeredTool()
  for (const key of ["reason", "timeoutSeconds", "onTimeout", "panelId"]) expect(tool.parameters.properties[key]).toBeDefined()
  const input = vi.fn(async (_title: string, _default: string) => JSON.stringify({ resolution: "accept", answers: [[]], text: "My own answer" }))
  const result = await tool.execute("call", { questions: [question], reason: "authorize", timeoutSeconds: 2, onTimeout: "proceed" }, undefined, undefined, { ui: { input } })
  expect(JSON.parse(input.mock.calls[0][0].slice("cate-ask-user:".length))).toStrictEqual({ questions: [{ question: "Choose?", options: question.options }], reason: "authorize", timeoutSeconds: 2, onTimeout: "proceed" })
  expect(result.content[0].text).toContain("(in their own words) My own answer")
  const rejected = await execute({ questions: [question], timeoutSeconds: 2 })
  expect(rejected.isError).toBe(true)
})
test("T-U-4.1.13 four result texts are byte-exact; free text uses own words; blank answer is no answer", async () => {
  const params = { questions: [question, { question: "Anything else?" }], timeoutSeconds: 2, onTimeout: "proceed" }
  for (const [raw, expected] of [
    [{ resolution: "accept", answers: [["Alpha"], ["  "]], text: "Custom" }, "The user answered:\n- Choose?\n  Alpha\n- Anything else?\n  (no answer)\n- (in their own words) Custom"],
    [{ resolution: "decline", answers: [] }, "The user declined to answer. Do not ask this again; proceed without it or report that you cannot continue."],
    [{ resolution: "cancel", answers: [] }, "The user dismissed the question(s) without answering. Proceed on your best judgement, or ask again later and more narrowly."],
    [{ resolution: "timeout", answers: [] }, "No answer within 2 seconds; disposition: proceed."],
  ] as const) expect((await execute(params, raw)).content[0].text).toBe(expected)
})
test("AUX-4.1.10 acquire requires a panel and returns visibility failures exactly", async () => {
  expect(JSON.parse((await execute({ questions: [question], reason: "acquire" })).content[0].text)).toStrictEqual({ ok: false, code: "bad-args", message: "Acquire needs a visible browser panel.", action: "ask_user", accepted: ["panelId"] })
  expect((await execute({ questions: [question], reason: "acquire", panelId: "hidden" }, { error: "Acquire needs a visible browser panel." })).isError).toBe(true)
})

test("reports an accepted acquisition as Done so the agent verifies the handed-back page", async () => {
  const result = await execute(
    { questions: [question], reason: "acquire", panelId: "browser-1" },
    { resolution: "accept", text: "Access to example.test is ready." },
  )
  expect(result.content[0].text).toBe("The user selected Done. Take a fresh browser snapshot and retry the read once.")
  expect(result.details).toMatchObject({ resolution: "accept", answers: [] })
  expect(result.details).not.toHaveProperty("text")
})

test("AUX-4.1.16 public reason aliases map to canonical record reasons", async () => {
  const tool = registeredTool()
  // REQ-037 / D-117 adds the nonblocking panel-return reason; all old alias assertions remain.
  expect(tool.parameters.properties.reason.anyOf.map((option: { const: string }) => option.const)).toStrictEqual(["authorize", "goal", "input", "acquire", "claim-return-request", "blocked"])
  // Phase 26 REQ-042: a quick chat that couldn't do the task marks its ask `blocked`; the record asks about the goal.
  for (const [reason, canonical] of [["goal", "disambiguate-goal"], ["input", "disambiguate-input"], ["blocked", "disambiguate-goal"]]) {
    const input = vi.fn(async (_title: string) => undefined)
    await tool.execute("call", { questions: [question], reason }, undefined, undefined, { ui: { input } })
    expect(JSON.parse(input.mock.calls[0][0].slice("cate-ask-user:".length)).reason).toBe(canonical)
  }
})

test("T-U-5.1.52 / T-U-5.1.53 ask_user carries optional narrative and cardId in its host envelope", async () => {
  const tool = registeredTool()
  for (const key of ["narrative", "cardId"]) expect(tool.parameters.properties[key]).toBeDefined()
  const input = vi.fn(async (_title: string) => undefined)
  await tool.execute("call", { questions: [question], narrative: "The sources disagree.", cardId: "card_one" }, undefined, undefined, { ui: { input } })
  expect(JSON.parse(input.mock.calls[0][0].slice("cate-ask-user:".length))).toMatchObject({ narrative: "The sources disagree.", cardId: "card_one" })
})

test('AUX-4.1.16 requires questions outside claim-return-request', async () => {
  const input = vi.fn()
  const result = await registeredTool().execute('call', { reason: 'authorize' }, undefined, undefined, { ui: { input } })
  expect(result.isError).toBe(true)
  expect(input).not.toHaveBeenCalled()
})

test('a host refusal of a claim-return request comes back as a tool error', async () => {
  vi.stubEnv('COOPERATE_API', 'http://host/invoke'); vi.stubEnv('COOPERATE_TOKEN', 'token')
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ result: { ok: false, code: 'claim-changed' } }) })))
  try {
    const result = await registeredTool().execute('call', { reason: 'claim-return-request', panelId: 'p', narrative: 'Continue' }, undefined, undefined, {})
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text)).toStrictEqual({ ok: false, code: 'claim-changed', message: 'The ask_user call failed.', action: 'ask_user', panelId: 'p' })
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

test('T-U-5.3.05 REQ-042 answered text appends the other merged askers', async () => {
  const result = await execute({ questions: [question] }, { resolution: 'accept', answers: [['Yes']], mergedNames: ['Bea', 'Cy'] })
  expect(result.content[0].text).toMatch(/\n\(The human answered this once for you and Bea, Cy\.\)$/)
})

test('REQ-042 declined merged asks retain the Phase 4 refusal and peer sentence', async () => {
  const result = await execute({ questions: [question] }, { resolution: 'decline', mergedNames: ['Bea'] })
  expect(result.content[0].text).toBe('The user declined to answer. Do not ask this again; proceed without it or report that you cannot continue.\n(The human answered this once for you and Bea.)')
})

test('T-U-12.D2.05 merges the snippet and guidelines into the Asking the user section, appended only while ask_user is active', async () => {
  const hooks = new Map<string, (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>>()
  let active = ['read']
  let registered: any
  registerAskUser({ registerTool: (value: any) => { registered = value }, on: (name: string, hook: never) => hooks.set(name, hook), getActiveTools: () => active } as any)
  expect(registered.promptSnippet).toBeUndefined()
  expect(registered.promptGuidelines).toBeUndefined()
  await expect(hooks.get('before_agent_start')!({ systemPrompt: 'Base' })).resolves.toBeUndefined()
  active = ['ask_user']
  expect((await hooks.get('before_agent_start')!({ systemPrompt: 'Base' }))!.systemPrompt).toBe(`Base\n\n${ASK_USER_SECTION}`)
})

test('T-U-075 reply result carries the message and picked choices without a second answer', async () => {
  const result = await execute({ questions: [question] }, { resolution: 'reply', text: 'Use the newer source', answers: [['Alpha']] })
  expect(result.content[0].text).toBe('The user replied in the chat instead\nUse the newer source\nAlready picked: Alpha')
  expect(result.details).toMatchObject({ resolution: 'reply' })
})

test('uses a typed authorization request with fixed choices for delegation', async () => {
  const tools: any[] = []
  registerAskUser({ registerTool: (tool: unknown) => tools.push(tool), on: vi.fn() } as never)
  const input = vi.fn(async (_title: string) => JSON.stringify({ resolution: 'accept', answers: [['Allow this worker to spawn sub-agents']] }))
  await tools[0].execute('t', { reason: 'authorize', capability: 'spawn', narrative: 'Compare sources' }, undefined, undefined, { ui: { input } })
  const envelope = JSON.parse(input.mock.calls[0][0].slice('cate-ask-user:'.length))
  expect(envelope.capability).toBe('spawn')
  expect(envelope.questions[0].options.map((o: any) => o.label)).toStrictEqual(['Allow this worker to spawn sub-agents', 'Not now'])
})

test('per-question notes sit under their question, and details record the outcome for the chat', async () => {
  const params = { questions: [question, { question: 'Anything else?' }, { question: 'Third?', options: [{ label: 'Gamma' }] }] }
  const result = await execute(params, { resolution: 'accept', answers: [['Alpha'], [], []], notes: ['Only for now', 'Keep it short', 'None fit'], text: 'merged, ignored' })
  expect(result.content[0].text).toBe('The user answered:\n- Choose?\n  Alpha\n  Note: Only for now\n- Anything else?\n  Keep it short\n- Third?\n  (no option picked)\n  Note: None fit')
  expect(result.details).toMatchObject({ resolution: 'answer', answers: [['Alpha'], [], []], notes: ['Only for now', 'Keep it short', 'None fit'] })
  expect(result.details).not.toHaveProperty('text')
  for (const [raw, resolution] of [[{ resolution: 'decline' }, 'decline'], [{ resolution: 'cancel' }, 'cancel'], [{ resolution: 'timeout' }, 'timeout']] as const) {
    expect((await execute({ ...params, timeoutSeconds: 5, onTimeout: 'proceed' }, raw)).details).toMatchObject({ resolution, timeoutSeconds: 5, onTimeout: 'proceed' })
  }
  expect((await execute(params)).details).toMatchObject({ resolution: 'cancel' })
})

test('a reply whose text already lists the picks does not list them twice', async () => {
  const result = await execute({ questions: [question] }, { resolution: 'reply', text: 'Use it\nAlready picked: 1. Choose? — Alpha', answers: [['Alpha']] })
  expect(result.content[0].text).toBe('The user replied in the chat instead\nUse it\nAlready picked: 1. Choose? — Alpha')
  expect(result.details).toMatchObject({ resolution: 'reply', answers: [['Alpha']] })
})

describe("icon choices (Extensions REQ-001.4)", () => {
  const option = () => registeredTool().parameters.properties.questions.items.properties.options.items

  it("T-U-144 the schema accepts an optional icon on an option, beside label and description", async () => {
    const { Value } = await import("typebox/value")
    expect(option().properties.icon).toMatchObject({ type: "string" })
    expect(option().required).toStrictEqual(["label"])
    const parameters = registeredTool().parameters
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ label: "Note", icon: "note-pencil" }, { label: "Pin", description: "A push pin", icon: "push-pin" }] }] })).toBe(true)
    // Still optional: a question may leave it out of some or all options.
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ label: "Note", icon: "note-pencil" }, { label: "Pin" }] }] })).toBe(true)
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ label: "Note" }] }] })).toBe(true)
    // A name is text; an unknown name is the chat's business (it shows text options), not the schema's.
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ label: "Note", icon: "no-such-icon" }] }] })).toBe(true)
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ label: "Note", icon: 7 }] }] })).toBe(false)
    expect(Value.Check(parameters, { questions: [{ question: "Which icon?", options: [{ icon: "note-pencil" }] }] })).toBe(false)
  })

  it("T-U-144 the icon reaches the chat in the envelope and the recorded details, and the answer is the label", async () => {
    const questions = [{ question: "Which icon?", options: [{ label: "Note", icon: "note-pencil" }, { label: "Pin", icon: "push-pin" }] }]
    const input = vi.fn(async (_title: string, _defaultValue: string) => JSON.stringify({ resolution: "accept", answers: [["Pin"]] }))
    const result = await registeredTool().execute("call-1", { questions }, undefined, undefined, { ui: { input } })
    expect(JSON.parse(input.mock.calls[0][0].slice("cate-ask-user:".length)).questions).toStrictEqual(questions)
    expect(result.details.questions).toStrictEqual(questions)
    expect(result.details.answers).toStrictEqual([["Pin"]])
    expect(result.content[0].text).toBe("The user answered:\n- Which icon?\n  Pin")
    expect(result.content[0].text).not.toContain("push-pin")
  })
})


test('T-U-019 asks one grouped question per source and returns each file, access and mode to the agent', async () => {
  const file = { title: 'Contacts', extensionTitle: 'CRM', formats: ['xlsx', 'csv'], readDescription: 'Shows your contacts.', changeDescription: 'Adds and edits contacts.' }
  const questions = [{ question: 'Which contacts file?', file }, { question: 'Where should new leads go?', file: { ...file, title: 'Leads' } }]
  const answers = [['/data/contacts.csv', 'read', 'open'], ['/data/leads.xlsx', 'read-write', 'create']]
  const input = vi.fn(async (_title: string) => JSON.stringify({ answers }))
  const result = await registeredTool().execute('files', { questions }, undefined, undefined, { ui: { input } })
  expect(JSON.parse(input.mock.calls[0][0].slice('cate-ask-user:'.length))).toStrictEqual({ questions })
  expect(result.details).toMatchObject({ questions, answers, resolution: 'answer' })
  expect(result.content[0].text).toContain('/data/leads.xlsx, read-write, create')
})

test("AUX-quick-close-asking an ask cancelled by closing its chat records `closed`, distinct from a skip or Stop", async () => {
  const params = { questions: [question] }
  const closed = await execute(params, { resolution: "cancel", cancelledBy: "close", answers: [] })
  expect(closed.details.resolution).toBe("closed")
  expect(closed.content[0].text).toBe("The user closed the chat before answering.")
  for (const raw of [{ resolution: "cancel", answers: [] }, { resolution: "cancel", cancelledBy: "stop", answers: [] }]) {
    const result = await execute(params, raw)
    expect(result.details.resolution).toBe("cancel")
    expect(result.content[0].text).toBe("The user dismissed the question(s) without answering. Proceed on your best judgement, or ask again later and more narrowly.")
  }
})
