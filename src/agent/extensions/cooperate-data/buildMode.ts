// =============================================================================
// Build an extension mode (Extensions REQ-004.3) — the `extension` command.
//
// Toggled by `/extension`, the way `/plan` toggles plan mode: the composer's
// mode menu, its starter, the palette command and `/extension` typed in the
// composer all send it. While the mode is on, every turn starts with an
// instruction to load the `cate-build-extension` skill before answering, so the
// agent knows the user wants an extension before they say what it should do.
//
// The status key drives the mode chip in the composer, as plan mode's does.
// =============================================================================

import { BRAND } from '../../../shared/brand'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

export const BUILD_MODE_STATUS_KEY = "extension-mode"
const STATE_ENTRY = "cate-build-extension-state"

export const BUILD_MODE_PROMPT = `
<build_extension_mode>
Build an extension mode is ON: the user wants an extension built.

Before you answer, load the \`${BRAND.pinned.skillPrefix}build-extension\` skill and follow it for this
whole chat. Do not answer with an artifact, a plan or code of your own design
first; the skill says what to ask, what to sketch and how to build and install
the extension. If the user has not yet said what the extension should do, ask.
</build_extension_mode>
`.trim()

type StatusContext = { ui: { setStatus: (key: string, value: string | undefined) => void } }

export function registerBuildMode(pi: ExtensionAPI): void {
  // Session-scoped, like the other modes: Pi loads extensions once per session.
  let active = false

  const set = (next: boolean, ctx: StatusContext) => {
    active = next
    pi.appendEntry(STATE_ENTRY, active)
    ctx.ui.setStatus(BUILD_MODE_STATUS_KEY, active ? "Build an extension" : undefined)
  }

  pi.on("session_start", async (_event, ctx) => {
    const entry = ctx.sessionManager.getEntries().filter(e => e.type === "custom" && e.customType === STATE_ENTRY).at(-1)
    if (entry?.type === "custom") active = entry.data === true
    ctx.ui.setStatus(BUILD_MODE_STATUS_KEY, active ? "Build an extension" : undefined)
  })

  pi.registerCommand("extension", {
    description: "Build an extension",
    handler: async (args, ctx) => {
      const request = args.trim()
      // Alone it toggles, as the composer's chip expects. Before a request it
      // only ever turns the mode on, and the request goes to the agent.
      if (!request) { set(!active, ctx); return }
      if (!active) set(true, ctx)
      pi.sendUserMessage(request)
    },
  })

  pi.on("before_agent_start", async (event) => {
    if (!active) return
    return { systemPrompt: `${event.systemPrompt}\n\n${BUILD_MODE_PROMPT}` }
  })
}
