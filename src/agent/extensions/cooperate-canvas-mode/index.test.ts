// Test Plan: phase-3b-pi-runtime §4.1
import { describe, expect, it, vi } from "vitest"
import registerCanvasMode from "./index"

function makeApi() {
  const commands = new Map<string, any>()
  const handlers = new Map<string, (event: any) => Promise<any>>()
  const pi = {
    appendEntry: vi.fn(),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: (value: any) => Promise<any>) => handlers.set(event, handler),
  }
  registerCanvasMode(pi as any)
  return { commands, handlers }
}

describe("cooperate-canvas-mode", () => {
  it("uses full canvas access by default while enabled", async () => {
    const api = makeApi()
    const setStatus = vi.fn()
    const ctx = { ui: { setStatus } }

    await expect(api.handlers.get("before_agent_start")!({ systemPrompt: "base" })).resolves.toBeUndefined()

    await api.commands.get("canvas").handler("", ctx)

    expect(setStatus).toHaveBeenCalledWith("canvas-mode", "Canvas mode")
    const prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("Canvas mode is ACTIVE")
    expect(prompt.systemPrompt).toContain("read the bundled `cooperate-cli` skill")
    expect(prompt.systemPrompt).toContain("existing `cooperate` CLI")
    expect(prompt.systemPrompt).toContain("Do not delegate to a canvas subagent")
    expect(prompt.systemPrompt).toContain("Canvas access is NEW PANELS")

    await api.commands.get("canvas").handler("", ctx)

    expect(setStatus).toHaveBeenLastCalledWith("canvas-mode", undefined)
    await expect(api.handlers.get("before_agent_start")!({ systemPrompt: "base" })).resolves.toBeUndefined()
  })

  it("updates the active session access policy", async () => {
    const api = makeApi()
    const ctx = { ui: { setStatus: vi.fn() } }

    await api.commands.get("canvas").handler("existing", ctx)
    let prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("Canvas access is EXISTING PANELS")

    await api.commands.get("canvas-config").handler("access=inspect", ctx)
    prompt = await api.handlers.get("before_agent_start")!({ systemPrompt: "base" })
    expect(prompt.systemPrompt).toContain("Canvas access is INSPECT ONLY")
  })

  it("T-U-3b.1.29 blocks canvas changes in inspect-only mode", async () => {
    const api = makeApi()
    const ctx = { ui: { setStatus: vi.fn() } }
    await api.commands.get("canvas").handler("inspect", ctx)

    const toolCall = api.handlers.get("tool_call")!
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate panel list" } })).resolves.toBeUndefined()
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate browser snapshot" } })).resolves.toBeUndefined()
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate browser click text=Save" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate terminal press enter --panel abc" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate panel set-title abc New" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "PowerShell", input: { command: "cooperate browser click text=Save" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "powershell", input: { command: "cooperate panel list" } })).resolves.toBeUndefined()
  })

  it("lets existing-panel mode act only on explicit existing targets", async () => {
    const api = makeApi()
    const ctx = { ui: { setStatus: vi.fn() } }
    await api.commands.get("canvas").handler("existing", ctx)

    const toolCall = api.handlers.get("tool_call")!
    await expect(toolCall({
      toolName: "bash",
      input: { command: "cooperate browser open https://example.com --panel abc" },
    })).resolves.toBeUndefined()
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate browser click text=Save --panel abc" } })).resolves
      .toBeUndefined()
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate panel create terminal" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate editor open src/app.ts" } })).resolves
      .toMatchObject({ block: true })
    await expect(toolCall({ toolName: "bash", input: { command: "cooperate browser open https://example.com" } })).resolves
      .toMatchObject({ block: true })
  })
})
