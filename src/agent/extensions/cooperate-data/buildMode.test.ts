// Build an extension mode (Extensions REQ-004.3): the `extension` command and
// the instruction it adds to each turn while the mode is on.
import { describe, expect, it, vi } from "vitest"
import { BUILD_MODE_PROMPT, BUILD_MODE_STATUS_KEY, registerBuildMode } from "./buildMode"
import en from "../../../shared/i18n/locales/en/agent.json"

function makeApi(entries: unknown[] = []) {
  const commands = new Map<string, any>()
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<any>>()
  const appendEntry = vi.fn()
  const sendUserMessage = vi.fn()
  const registerTool = vi.fn()
  const pi = {
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: (value: any, ctx?: any) => Promise<any>) => handlers.set(event, handler),
    registerTool, appendEntry, sendUserMessage,
  }
  registerBuildMode(pi as any)
  const setStatus = vi.fn()
  const ctx = { ui: { setStatus }, sessionManager: { getEntries: () => entries } }
  const start = () => handlers.get("before_agent_start")!({ systemPrompt: "base" })
  return { commands, handlers, appendEntry, sendUserMessage, registerTool, setStatus, ctx, start }
}

describe("cooperate-data build mode", () => {
  it("T-U-009 registers the extension command, named in the slash list as the mode is in the menu, and no tool", () => {
    const api = makeApi()
    expect([...api.commands.keys()]).toStrictEqual(["extension"])
    expect(api.commands.get("extension").description).toBe(en.composer.promptMode.extension.label)
    expect(api.registerTool).not.toHaveBeenCalled()
  })

  it("T-U-009 with the mode on, before_agent_start adds the instruction to load cooperate-build-extension before answering", async () => {
    const api = makeApi()
    await api.commands.get("extension").handler("", api.ctx)
    expect(api.setStatus).toHaveBeenLastCalledWith(BUILD_MODE_STATUS_KEY, "Build an extension")
    const result = await api.start()
    expect(result.systemPrompt).toBe(`base\n\n${BUILD_MODE_PROMPT}`)
    expect(result.systemPrompt).toContain("load the `cooperate-build-extension` skill")
    expect(result.systemPrompt).toMatch(/Before you answer, load the `cooperate-build-extension` skill/)
    expect(result.systemPrompt).toContain("the user wants an extension built")
    // Every turn while it is on, not only the first.
    expect((await api.start()).systemPrompt).toContain("cooperate-build-extension")
  })

  it("T-U-009 with the mode off, nothing is added: before it is ever turned on, and after it is turned off again", async () => {
    const api = makeApi()
    await expect(api.start()).resolves.toBeUndefined()
    await api.commands.get("extension").handler("", api.ctx)
    await api.commands.get("extension").handler("", api.ctx)
    expect(api.setStatus).toHaveBeenLastCalledWith(BUILD_MODE_STATUS_KEY, undefined)
    await expect(api.start()).resolves.toBeUndefined()
    expect(api.appendEntry.mock.calls).toStrictEqual([["cate-build-extension-state", true], ["cate-build-extension-state", false]])
  })

  it("T-U-009 before a request the command turns the mode on, never off, and passes the request to the agent", async () => {
    const api = makeApi()
    await api.commands.get("extension").handler("  a tracker for client calls ", api.ctx)
    expect(api.sendUserMessage).toHaveBeenCalledExactlyOnceWith("a tracker for client calls")
    expect((await api.start()).systemPrompt).toContain("cooperate-build-extension")
    await api.commands.get("extension").handler("and a notes field", api.ctx)
    expect((await api.start()).systemPrompt).toContain("cooperate-build-extension")
    expect(api.setStatus).toHaveBeenCalledTimes(1)
    // Alone, nothing is sent to the agent.
    await api.commands.get("extension").handler("", api.ctx)
    expect(api.sendUserMessage).toHaveBeenCalledTimes(2)
  })

  it("T-U-009 a reopened session keeps the mode it was left in", async () => {
    const on = makeApi([{ type: "custom", customType: "cate-build-extension-state", data: false }, { type: "message" }, { type: "custom", customType: "cate-build-extension-state", data: true }])
    await on.handlers.get("session_start")!({}, on.ctx)
    expect(on.setStatus).toHaveBeenLastCalledWith(BUILD_MODE_STATUS_KEY, "Build an extension")
    expect((await on.start()).systemPrompt).toContain("cooperate-build-extension")

    const off = makeApi([{ type: "custom", customType: "cate-build-extension-state", data: true }, { type: "custom", customType: "cate-build-extension-state", data: false }])
    await off.handlers.get("session_start")!({}, off.ctx)
    expect(off.setStatus).toHaveBeenLastCalledWith(BUILD_MODE_STATUS_KEY, undefined)
    await expect(off.start()).resolves.toBeUndefined()

    const fresh = makeApi([{ type: "custom", customType: "cate-plan-state", data: { active: true } }])
    await fresh.handlers.get("session_start")!({}, fresh.ctx)
    await expect(fresh.start()).resolves.toBeUndefined()
  })

  it("T-U-009 the instruction never names the agent Pi or calls an extension an app", () => {
    expect(BUILD_MODE_PROMPT).not.toMatch(/\bPi\b/)
    expect(BUILD_MODE_PROMPT).not.toMatch(/\bapps?\b/i)
  })
})
