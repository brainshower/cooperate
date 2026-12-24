// Test Plan: phase-3b-pi-runtime §4.1, phase-3b-pi-runtime §4.4
import { describe, expect, it, vi } from "vitest"
import registerPlanMode from "./index"

function makeApi() {
  const commands = new Map<string, any>()
  const handlers = new Map<string, (event: any) => Promise<any>>()
  let tool: any
  const sendMessage = vi.fn()
  const pi = {
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: (value: any) => Promise<any>) => handlers.set(event, handler),
    registerTool: (value: any) => { tool = value },
    sendMessage,
    appendEntry: vi.fn(),
  }
  registerPlanMode(pi as any)
  return { commands, handlers, get tool() { return tool }, sendMessage }
}

describe("cooperate-plan-mode", () => {
  it("T-U-3b.1.28 T-U-3b.4.14 only augments prompts and blocks mutations while enabled", async () => {
    const api = makeApi()
    const setStatus = vi.fn()
    const ctx = { ui: { setStatus } }

    await expect(api.handlers.get("before_agent_start")!({ systemPrompt: "base" })).resolves.toBeUndefined()
    await expect(api.handlers.get("tool_call")!({ toolName: "write", input: {} })).resolves.toBeUndefined()

    await api.commands.get("plan").handler("", ctx)

    expect(setStatus).toHaveBeenCalledWith("plan-mode", "Plan mode")
    const prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("Plan mode is ACTIVE")
    expect(prompt.systemPrompt).toContain("exactly 2 read-only `researcher` tasks")
    expect(prompt.systemPrompt).toContain("one worker, the\n   read-only `planner` agent")
    expect(prompt.systemPrompt).toContain("main agent must then call `plan_complete`")
    await expect(api.handlers.get("tool_call")!({ toolName: "Write", input: {} })).resolves.toMatchObject({
      block: true,
      reason: expect.stringContaining("'Write' modifies the workspace"),
    })
    await expect(
      api.handlers.get("tool_call")!({ toolName: "bash", input: { command: "git status && npm run test" } }),
    ).resolves.toMatchObject({ block: true, reason: expect.stringContaining("'npm write'") })
    await expect(
      api.handlers.get("tool_call")!({ toolName: "bash", input: { command: "rg -n todo src" } }),
    ).resolves.toBeUndefined()
    await expect(
      api.handlers.get("tool_call")!({ toolName: "PowerShell", input: { command: "npm run test" } }),
    ).resolves.toMatchObject({ block: true, reason: expect.stringContaining("'npm write'") })
    await expect(
      api.handlers.get("tool_call")!({ toolName: "powershell", input: { command: "npm run test" } }),
    ).resolves.toMatchObject({ block: true, reason: expect.stringContaining("'npm write'") })
    await expect(
      api.handlers.get("tool_call")!({ toolName: "powershell", input: { command: "rg -n todo src" } }),
    ).resolves.toBeUndefined()

    await api.commands.get("plan").handler("", ctx)
    expect(setStatus).toHaveBeenLastCalledWith("plan-mode", undefined)
    await expect(api.handlers.get("tool_call")!({ toolName: "write", input: {} })).resolves.toBeUndefined()
  })

  it("configures zero to four parallel exploration researchers for the session", async () => {
    const api = makeApi()
    const ctx = { ui: { setStatus: vi.fn() } }

    await api.commands.get("plan").handler("explorers=4", ctx)
    let prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("exactly 4 read-only `researcher` tasks")

    await api.commands.get("plan-config").handler("explorers=0", ctx)
    prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("user selected zero researchers")
    expect(prompt.systemPrompt).not.toContain("call that runs\n   exactly")
    expect(prompt.systemPrompt).toContain("read-only `planner` agent")

    await api.commands.get("plan-config").handler("explorers=9", ctx)
    prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("user selected zero researchers")
  })

  it("records a plan, aborts the planning turn, and restates it after compaction", async () => {
    const api = makeApi()
    const abort = vi.fn()
    const plan = {
      summary: "Protect the workflow with regression tests.",
      steps: [
        { title: "Add tests", detail: "Exercise the extension callbacks." },
        { title: "Verify" },
      ],
    }

    const result = await api.tool.execute("call-1", plan, undefined, undefined, { abort })
    expect(abort).toHaveBeenCalledExactlyOnceWith()
    expect(result.details).toStrictEqual(plan)

    const setStatus = vi.fn()
    await api.commands.get("apply-plan").handler(" fresh ", { ui: { setStatus } })

    expect(setStatus).toHaveBeenCalledWith("plan-mode", undefined)
    expect(api.sendMessage).toHaveBeenCalledWith(
      {
        customType: "cate-plan-execute",
        content: expect.stringContaining(
          "1. Add tests — Exercise the extension callbacks.\n2. Verify",
        ),
        display: false,
      },
      { triggerTurn: true },
    )
  })
})

describe('knowledge-work plan wording', () => {
  it('T-U-3b.4.12 names researchers and planner without coding-task instructions', async () => {
    const api = makeApi()
    await api.commands.get('plan').handler('', { ui: { setStatus: vi.fn() } })
    const { systemPrompt } = await api.handlers.get('before_agent_start')!({ systemPrompt: 'base' })
    expect(systemPrompt).toContain('`researcher`')
    expect(systemPrompt).toContain('`planner`')
    for (const forbidden of ['scout', 'call sites', 'tests, and configuration', 'implementation plan', 'actual code changes']) {
      expect(systemPrompt).not.toContain(forbidden)
    }
  })

  it('T-U-3b.4.13 asks to carry out the approved plan and produce deliverables', async () => {
    const api = makeApi()
    await api.commands.get('apply-plan').handler('', { ui: { setStatus: vi.fn() } })
    expect(api.sendMessage.mock.calls[0][0].content).toContain('Carry out the plan now and produce the deliverables')
  })

  it('T-U-142 neither plan-mode prompt names the removed subagent tool; delegation names spawn_agent, which exists', async () => {
    const { TEAM_TOOL_NAMES } = await import('../cooperate-team/index')
    expect(TEAM_TOOL_NAMES).toContain('spawn_agent')
    const api = makeApi()
    const ctx = { ui: { setStatus: vi.fn() } }
    for (const explorers of [0, 1, 2, 4]) {
      await api.commands.get('plan-config').handler(`explorers=${explorers}`)
      if (explorers === 0) await api.commands.get('plan').handler('', ctx)
      const { systemPrompt } = await api.handlers.get('before_agent_start')!({ systemPrompt: 'base' })
      const planMode = systemPrompt.slice('base'.length)
      expect(planMode, `explorers=${explorers}`).not.toMatch(/subagent/i)
      expect(planMode, `explorers=${explorers}`).toContain('`spawn_agent`')
      if (explorers === 1) expect(planMode).toContain('exactly 1 read-only `researcher` task in parallel')
    }
  })

  it('T-U-3b.4.28 leaves subagent scope unspecified and the upstream default user', async () => {
    const { readFileSync } = await import('node:fs')
    const api = makeApi()
    await api.commands.get('plan').handler('', { ui: { setStatus: vi.fn() } })
    const { systemPrompt } = await api.handlers.get('before_agent_start')!({ systemPrompt: 'base' })
    expect(systemPrompt).not.toContain('agentScope')
    const upstream = readFileSync('node_modules/@earendil-works/pi-coding-agent/examples/extensions/subagent/index.ts', 'utf8')
    expect(upstream).toContain('const agentScope: AgentScope = params.agentScope ?? "user"')
    expect(upstream).toMatch(/const AgentScopeSchema[\s\S]*?default: "user"/)
  })
})
