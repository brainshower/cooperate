// Opt-in orchestration instructions for Cate's direct agent. The orchestration
// capability itself lives in the public `cate coding-agent` CLI so Cate Agent and
// terminal-based agents use the same recursive workflow.

import { BRAND } from '../../../shared/brand'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

const STATUS_KEY = "orchestrator-mode"

const ORCHESTRATOR_PROMPT = `
<orchestration_mode>
Orchestration mode is ACTIVE. Act as the mission lead for the user's coding
task and use the existing \`${BRAND.pinned.cliCommand} coding-agent\` CLI to create, supervise, steer,
inspect, review, and stop visible coding-agent workers.

Before acting, read the bundled \`${BRAND.pinned.skillPrefix}cli\` skill and follow its orchestration
instructions. Delegate bounded work when it materially helps, give workers
self-contained prompts and isolated worktrees when appropriate, and explicitly
wait for or inspect their progress. Workers may recursively create and
supervise their own workers through the same CLI. You retain ownership of
architecture, integration, verification, and the final answer.
</orchestration_mode>
`.trim()

export default function (pi: ExtensionAPI) {
  let active = false
  pi.on('session_start', async (_event, ctx) => {
    const entry = ctx.sessionManager.getEntries().filter(e => e.type === 'custom' && e.customType === 'cate-orchestrator-state').at(-1)
    if (entry?.type === 'custom') active = entry.data === true
    ctx.ui.setStatus(STATUS_KEY, active ? 'Orchestration mode' : undefined)
  })

  pi.registerCommand("orchestrate", {
    description: "Toggle coding-agent orchestration mode.",
    handler: async (_args, ctx) => {
      active = !active
      pi.appendEntry('cate-orchestrator-state', active)
      ctx.ui.setStatus(STATUS_KEY, active ? "Orchestration mode" : undefined)
    },
  })

  pi.on("before_agent_start", async (event) => {
    if (!active) return
    return { systemPrompt: `${event.systemPrompt}\n\n${ORCHESTRATOR_PROMPT}` }
  })
}
