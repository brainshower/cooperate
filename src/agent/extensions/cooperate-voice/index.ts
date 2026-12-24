// cate-voice — loaded only for voice conversations (Voice Interface REQ-020 c6).
//
//   • appends the voice reply instructions to the system prompt (REQ-028)
//   • leaves output uncapped, like any Pi chat: a reply that is a tool call
//     (a report, a long comment, a map batch) needs the room. Brevity of the
//     spoken reply comes from the instructions. Only a live test run lowers
//     the cap (REQ-009 c3); the per-turn summary keeps 512 via cap.ts.
//   • skips a guarded write identical to the previous one, once (REQ-029)
//
// Main passes the conversation's last guarded call in ENV_NAMES.VOICE_LAST_GUARDED
// and learns of changes and skips over the reserved status key below.
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { isGuarded } from './guardTable'
import { decideGuard, parseGuardRecord, type GuardRecord } from './repeatGuard'

export const VOICE_STATUS_KEY = 'cate:voice:v1'
export const VOICE_MAX_OUTPUT_TOKENS = 512

/** The cap in force. Main may lower it for a run (a live test caps replies at
 *  256, REQ-009 c3); it can never be raised past 512. */
export function voiceOutputLimit(env: Record<string, string | undefined> = process.env): number {
  const asked = Number(env[ENV_NAMES.VOICE_MAX_OUTPUT_TOKENS])
  return Number.isInteger(asked) && asked > 0 && asked < VOICE_MAX_OUTPUT_TOKENS ? asked : VOICE_MAX_OUTPUT_TOKENS
}

/** The cap the voice chat applies, or null for none. Only an explicit run
 *  setting (a live test, REQ-009 c3) caps a voice chat. */
export function chatOutputCap(env: Record<string, string | undefined> = process.env): number | null {
  const asked = Number(env[ENV_NAMES.VOICE_MAX_OUTPUT_TOKENS])
  return Number.isInteger(asked) && asked > 0 && asked < VOICE_MAX_OUTPUT_TOKENS ? asked : null
}

export const VOICE_INSTRUCTIONS = `
<voice_conversation>
The user is speaking to you and reads your reply on screen. Their words were transcribed from speech, so a name or an acronym may be misheard; use the attached context to resolve what "this" or "here" refers to.

Replying:
- Reply in one or two short sentences of plain text. No markdown, no lists, no headings, no code blocks, no emoji.
- After tool calls, say plainly what was done, based only on the tool results. Never claim an action that a tool did not confirm.
- When a tool found nothing, failed or was skipped, say so plainly.
- Do not describe what you could do next unless the user asks.
- Long content (a report, a long comment, many map nodes) goes into tool calls, never into the spoken reply.

Tools:
- The app's context attachments on the current request are the user's selection and permission to read it and make the requested changes. Use the exact resource and panel IDs from those attachments. Act directly instead of asking the user to approve the same change, requesting membership, or transferring ownership.
- For an attached terminal, select its panel ID and read the screen before typing or pressing keys. For an attached browser, pass its panel ID to the tools. To navigate that panel, use browser_navigate or ${BRAND.pinned.cliCommand} browser navigate <url> --panel <panelId>. Use this access only for the current request and its attached targets. If a tool denies the action, respect that response and explain the actual restriction.
- Use as many tool calls as the request needs before replying.
- If a tool call is skipped as a repeat of your previous call, do not retry it in this turn. Tell the user you skipped it because it was the same as the last change, and that they can ask again if they want it done a second time.

Goal:
- After the user's first request, call set_goal once with a goal of at most 110 characters that names what the user asked for. It is this conversation's title.
- Call set_goal again only if the user changes direction.

To-do board:
- When you hand work to a chat or a worker, put its cards on that agent's to-do board, so the work is tracked where it is done.
- When you track work yourself, use the shared voice to-do board. todo_board returns it and creates it the first time; every voice conversation in this workspace uses the same one.
</voice_conversation>
`.trim()

export const SKIP_REASON = `Skipped: this call is identical to your previous call in this conversation, so ${BRAND.name} did not run it again. Do not retry it now. Tell the user you skipped the repeat and that they can ask again if they want it done a second time.`

type Payload = Record<string, unknown>
const isObject = (value: unknown): value is Payload => !!value && typeof value === 'object' && !Array.isArray(value)

/** The provider payload with its output capped at `limit` tokens. Pi always
 *  sends the model's own maximum, under a name that differs by provider; the
 *  field it sent is lowered, never added, so a provider with no cap is left
 *  alone (REQ-028 c2: "where the provider supports a cap"). */
export function capOutputTokens(payload: unknown, limit = VOICE_MAX_OUTPUT_TOKENS): unknown {
  if (!isObject(payload)) return payload
  const lower = (value: unknown, room = 0): number => Math.min(typeof value === 'number' && value > 0 ? value : Infinity, limit + room)
  // Anthropic counts the thinking budget inside max_tokens; keep room for it.
  const budget = isObject(payload.thinking) && typeof payload.thinking.budget_tokens === 'number' ? payload.thinking.budget_tokens : 0
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens'] as const) {
    if (typeof payload[key] === 'number') return { ...payload, [key]: lower(payload[key], key === 'max_tokens' ? budget : 0) }
  }
  // Google: `config` (SDK) or `generationConfig` (REST) carries maxOutputTokens.
  for (const key of ['config', 'generationConfig'] as const) {
    const config = payload[key]
    if (isObject(config) && 'contents' in payload) return { ...payload, [key]: { ...config, maxOutputTokens: lower(config.maxOutputTokens) } }
  }
  return payload
}

export default function (pi: ExtensionAPI) {
  let record: GuardRecord | null = parseGuardRecord(process.env[ENV_NAMES.VOICE_LAST_GUARDED])
  /** The call that set `record`, so a failed write does not count as made. */
  let recordCallId: string | null = null
  // Pi rebinds extensions when replacing its active history in the same process.
  const rememberGuard = (next: GuardRecord | null) => {
    record = next
    if (record) process.env[ENV_NAMES.VOICE_LAST_GUARDED] = JSON.stringify(record)
    else delete process.env[ENV_NAMES.VOICE_LAST_GUARDED]
  }


  pi.on('before_agent_start', async (event) => ({ systemPrompt: `${event.systemPrompt}\n\n${VOICE_INSTRUCTIONS}` }))

  const cap = chatOutputCap()
  if (cap !== null) pi.on('before_provider_request', (event) => capOutputTokens(event.payload, cap))

  pi.on('tool_call', (event, ctx) => {
    const decision = decideGuard(record, event.toolName, event.input, isGuarded(event.toolName))
    if (decision.record === record && !decision.skip) return
    rememberGuard(decision.record)
    recordCallId = decision.skip ? null : event.toolCallId
    // A fire-and-forget side channel to main, as cate-file-observation uses.
    ctx.ui.setStatus(VOICE_STATUS_KEY, JSON.stringify(decision.skip
      ? { kind: 'skip', toolName: event.toolName, toolCallId: event.toolCallId, record: null }
      : { kind: 'guard', record }))
    if (decision.skip) return { block: true, reason: SKIP_REASON }
  })

  pi.on('tool_result', (event, ctx) => {
    if (!event.isError || !record || event.toolCallId !== recordCallId) return
    rememberGuard(null)
    recordCallId = null
    ctx.ui.setStatus(VOICE_STATUS_KEY, JSON.stringify({ kind: 'guard', record: null }))
  })
}
