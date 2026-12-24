import { cliText } from '../../../shared/i18n/cliText'
// =============================================================================
// cate-canvas-mode — opt-in canvas instructions for Cate's direct agent.
//
// `/canvas` toggles a prompt mode, mirroring `/plan`. While active the renderer
// status drives the composer's mode chip and the system prompt tells Cate to
// load the existing cate-cli skill and use the bundled CLI. `/canvas-config`
// updates the session-scoped canvas access policy used by the prompt and guard.
// =============================================================================

import { BRAND } from '../../../shared/brand'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

const STATUS_KEY = "canvas-mode"

type CanvasAccess = "inspect" | "existing" | "create"

const DEFAULT_ACCESS: CanvasAccess = "create"

const ACCESS_PROMPTS: Record<CanvasAccess, string> = {
  inspect: `Canvas access is INSPECT ONLY. Observe the live workspace and report
what you find. Do not navigate or interact with browsers, type into terminals,
open files, or create, close, or otherwise change panels.`,
  existing: `Canvas access is EXISTING PANELS. You may control panels that are
already open, but do not create new panels. Do not use \`${BRAND.pinned.cliCommand} panel create\`,
\`${BRAND.pinned.cliCommand} editor open\`, or \`${BRAND.pinned.cliCommand} browser open\` without an explicit \`--panel\`.
Reuse the most relevant existing panel.`,
  create: `Canvas access is NEW PANELS. You may open or create panels when that
is needed for the request, but reuse a relevant existing panel first and avoid
leaving unnecessary panels behind.`,
}

const CANVAS_PROMPT = (access: CanvasAccess) => `
<canvas_mode>
Canvas mode is ACTIVE. Handle the user's request by controlling the live ${BRAND.name}
workspace through the existing \`${BRAND.pinned.cliCommand}\` CLI.

Before acting, read the bundled \`${BRAND.pinned.skillPrefix}cli\` skill and follow its instructions.
Use the CLI's panel, editor, browser, and terminal commands as appropriate.
Inspect current state before changing it, make only the requested changes, and
verify the result when useful. Do not delegate to a canvas subagent and do not
invent a separate canvas tool.

${ACCESS_PROMPTS[access]}
</canvas_mode>
`.trim()

/** A case-insensitive pattern for `<cli command> <rest>` anywhere in a shell command. */
const CLI_WORD = BRAND.pinned.cliCommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const cliPattern = (rest: string): RegExp => new RegExp(String.raw`\b${CLI_WORD}\s+` + rest, 'i')

const INSPECT_BLOCKS: { pattern: RegExp; label: string }[] = [
  { pattern: cliPattern(String.raw`panel\s+(create|close|set-title)\b`), label: cliText('packCanvasMode.changePanels') },
  { pattern: cliPattern(String.raw`editor\s+open\b`), label: cliText('packCanvasMode.openEditor') },
  { pattern: cliPattern(String.raw`browser\s+(open|back|forward|reload|click|hover|fill|type|press|select|check|drag|scroll|mouse)\b`), label: cliText('packCanvasMode.controlBrowser') },
  { pattern: cliPattern(String.raw`browser\s+tab\s+(new|select|close)\b`), label: cliText('packCanvasMode.changeBrowserTabs') },
  { pattern: cliPattern(String.raw`browser\s+dialog\s+accept\b`), label: cliText('packCanvasMode.acceptBrowserDialog') },
  { pattern: cliPattern(String.raw`terminal\s+(type|press)\b`), label: cliText('packCanvasMode.controlTerminal') },
]

const EXISTING_BLOCKS: { pattern: RegExp; label: string }[] = [
  { pattern: cliPattern(String.raw`panel\s+create\b`), label: cliText('packCanvasMode.createPanel') },
  { pattern: cliPattern(String.raw`editor\s+open\b`), label: cliText('packCanvasMode.newEditor') },
  { pattern: cliPattern(String.raw`browser\s+open\b(?![^\n;|&]*--panel\b)`), label: cliText('packCanvasMode.unaddressedBrowser') },
]

function parseAccess(args: string): CanvasAccess | null {
  const value = args.trim().replace(/^access=/, "")
  return value === "inspect" || value === "existing" || value === "create" ? value : null
}

function canvasDenyReason(access: CanvasAccess, command: string): string | null {
  const checks = access === "inspect" ? INSPECT_BLOCKS : access === "existing" ? EXISTING_BLOCKS : []
  return checks.find(({ pattern }) => pattern.test(command))?.label ?? null
}

export default function (pi: ExtensionAPI) {
  let active = false
  let access: CanvasAccess = DEFAULT_ACCESS
  const persist = () => pi.appendEntry('cate-canvas-state', { active, access })
  pi.on('session_start', async (_event, ctx) => {
    const entry = ctx.sessionManager.getEntries().filter(e => e.type === 'custom' && e.customType === 'cate-canvas-state').at(-1)
    if (entry?.type === 'custom') {
      const saved = entry.data as { active: boolean; access: CanvasAccess }
      active = saved.active; access = saved.access
    }
    ctx.ui.setStatus(STATUS_KEY, active ? 'Canvas mode' : undefined)
  })

  const enable = (ctx: { ui: { setStatus: (key: string, value: string | undefined) => void } }) => {
    active = true
    persist()
    ctx.ui.setStatus(STATUS_KEY, "Canvas mode")
  }

  const disable = (ctx: { ui: { setStatus: (key: string, value: string | undefined) => void } }) => {
    active = false
    persist()
    ctx.ui.setStatus(STATUS_KEY, undefined)
  }

  pi.registerCommand("canvas", {
    description: `Toggle canvas mode (inspect and arrange ${BRAND.name} panels).`,
    handler: async (args, ctx) => {
      if (active) disable(ctx)
      else {
        access = parseAccess(args) ?? access
        enable(ctx)
      }
    },
  })

  pi.registerCommand("canvas-config", {
    description: "Set Canvas mode access: inspect, existing, or create.",
    handler: async (args) => {
      access = parseAccess(args) ?? access
      persist()
    },
  })

  pi.on("before_agent_start", async (event) => {
    if (!active) return
    return { systemPrompt: `${event.systemPrompt}\n\n${CANVAS_PROMPT(access)}` }
  })

  pi.on("tool_call", async (event) => {
    if (!active) return
    if (!["bash", "shell", "powershell"].includes(event.toolName.toLowerCase())) return
    const command = ((event.input as { command?: string } | undefined)?.command ?? "").toString()
    const reason = canvasDenyReason(access, command)
    if (!reason) return
    return {
      block: true,
      reason: cliText('packCanvasMode.accessLimited', { access: String(access), operation: String(reason) }),
    }
  })
}
