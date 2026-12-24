import { completeToolFailure, throwToolFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

/** Worker restrictions are installed after every extension has registered. */
export function workerToolNames(names: string[], encodedAllowlist: string, handoffKind?: 'map' | 'board'): string[] {
  let allowed: unknown
  try { allowed = JSON.parse(encodedAllowlist) } catch { allowed = [] }
  if (!Array.isArray(allowed) || allowed.some(name => typeof name !== 'string')) allowed = []
  const patterns = allowed as string[]
  const excludedPrefix = handoffKind === 'map' ? 'board_' : handoffKind === 'board' ? 'map_' : undefined
  // Phase 12 D7: a worker allowed board tools also gets todo_board, which only
  // ever returns the board it inherits from its spawner.
  const boardTools = excludedPrefix !== 'board_' && patterns.some(pattern => pattern.startsWith('board_'))
  // Each ready extension's own tool (the data pack lists them here) reaches every worker,
  // whatever its role lists: it only reads (Extensions REQ-056.6).
  return names.filter(name => !(handoffKind && name === 'bash') && !(excludedPrefix && name.startsWith(excludedPrefix)) && !(excludedPrefix === 'board_' && name === 'todo_board') && ((name === 'todo_board' && boardTools) || name === 'agent_overview' || name === 'set_goal' || name === 'report_outcome' || name === 'rate_limit_pause' || (name === 'read_panel_messages' && (patterns.includes('read') || patterns.includes('spawn_agent'))) || (patterns.includes('spawn_agent') && ['agent_wait', 'terminate_agent', 'close_panel'].includes(name)) || patterns.some(pattern =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern)))
}

const worker = Type.Object({
  goal: Type.String({ description: 'one or two brief sentences, at most 110 characters — the headline, not the instructions' }),
  role: Type.String({ minLength: 1 }), persona: Type.Optional(Type.String()),
  task: Type.Optional(Type.String({ minLength: 1, description: 'Written instructions. Combine with cardIds to also assign those cards to the worker.' })),
  cardIds: Type.Optional(Type.Array(Type.String(), { minItems: 1, description: 'Cards to assign to the worker so it can move them; their title, description and comments are added to its instructions. Use alone, or with task for a written brief.' })),
  board: Type.Optional(Type.String({ description: 'Board to pull cards from with board_next until empty. Use on its own, not with task or cardIds.' })), model: Type.Optional(Type.String({ description: 'provider/model, or a model name only one provider serves. Omit to use your own model.' })), tools: Type.Optional(Type.Array(Type.String())),
  grants: Type.Optional(Type.Array(Type.Literal('spawn'))), name: Type.Optional(Type.String()),
  host: Type.Optional(Type.Union([Type.Literal('pi'), Type.Literal('terminal')])),
  lifetime: Type.Optional(Type.Union([Type.Literal('one-shot'), Type.Literal('persistent')])),
  narrative: Type.Optional(Type.String()),
})

/** Phase 12 D2: the team and panel guidance, moved out of SYSTEM.md. Each
 *  part appears only when its tools are active, so a restricted worker reads
 *  only what it can do. */
export const TEAM_TOOL_NAMES = ['spawn_agent', 'agent_wait', 'report_outcome', 'terminate_agent', 'close_panel', 'read_panel_messages']
export function teamSection(active: Set<string>, worker: boolean): string | undefined {
  const parts: string[] = []
  if (active.has('spawn_agent')) parts.push(`### Research teams

- Delegate independent parts of the assigned task, including research, writing, or coding when requested. Workers mainly keep your context clear: hand off self-contained work whose raw material you only need summarized. Use as few as the work needs (usually 1–2, rarely more than 3); each is a full agent that costs tokens and machine resources. Run them one at a time by default; workers in one spawn call run in parallel, so batch several only when the user wants speed.
- The human approves the first fan-out in a workspace for your agent kind, so name each worker's role and reason in the request. Workers inherit tools, but not permission to spawn. Grant spawn explicitly when needed; an ungranted worker can request it through ask_user with reason: authorize and capability: spawn.
- A role guides the work; its optional spawnTools list restricts inherited tools. A persona is the disposition for one spawn. Pass a persona instead of asking for a new role. A persona can never widen tools or grants.
- A worker with no model runs on your own provider and model. Deliberately tier down when a smaller model fits: give \`provider/model\`, or a model name only one provider serves. A name several providers serve, or none, is refused with the choices listed; call again with one of them. The approval names each worker's resolved model.
- Give each worker a goal (the headline) separate from its task (the instructions). Prefer a new worker for genuinely new work over re-goaling an existing one.
- Workers share your to-do board without asking to join, so they can add, claim and move cards for their part. Each worker opens its own browser.
- \`spawn_agent\` returns typed results. The wait yields whenever the human speaks: answer the human promptly, then call \`agent_wait\` to resume watching the workers. A settled worker wakes you when you are idle.
- Resolve a worker's \`escalate\` yourself, reassign the work as its owner, or explicitly escalate onward. Never infer a human escalation just because a worker returned. Never reassign to a peer. Never relay another agent's message as the human's.
- Worker completion ends execution, not its panel: a finished worker's panel closes when you finish your own work with \`report_outcome\` \`done\`. Retain each result's \`panelId\`; the registered worker name also identifies the panel after completion or human continuation. A result's \`deliverables\` are what the worker made to be seen: name them in your own report when they are part of what you deliver. \`panelsKept\` lists resources the worker created, not its own host panel. If a retained name is ambiguous, use the physical \`panelId\`. A failed lookup is not evidence that completion closed the panel: check panel discovery before claiming it is gone.
- \`terminate_agent\` stops one of your own workers; \`cascade\` stops that worker's subtree. Without \`closePanel: true\` the host stays open (CLI: \`${BRAND.pinned.cliCommand} agent terminate <id> --close-panel\`). Report \`ended\`, \`panelsClosed\` and \`hostPanelsKept\` separately: a terminated worker is not necessarily a closed panel. Stopping an orchestrator offers leaving workers running or ending its team; leaving them running is the default.`)
  if (worker && active.has('report_outcome')) parts.push(`### Your outcome

- \`report_outcome\` ends the turn. Its summary is required, a few short paragraphs: say what you attempted, what you accomplished, and what you did not accomplish.
- When the work is done, report \`done\` and name your \`deliverables\`: the file you wrote or the panel to keep, by path, panel ID or name. ${BRAND.name} opens them and closes the other panels you opened for the work: browsers, terminals, editors, and boards of your own with no unfinished cards. Nothing closes when you report \`failed\`, \`incomplete\` or \`escalate\`, so the person sees where you stopped.
- For board card assignments, an undeclared exit is never read as success. ${BRAND.name} derives \`incomplete\` from the board unless every assigned card is terminal, and a card left outside a terminal column is released back to the pool. Put findings in card comments and move finished cards to a terminal column before reporting.
- For map work, use the permitted map tools and summarise the node changes or review findings.
- Questions needing a human act (login, permission or disambiguation) use \`ask_user\`, not escalation.`)
  if (!worker && active.has('report_outcome')) parts.push(`### Finishing work

- When you finish a piece of work for which you opened panels (browsers, terminals, boards, files, workers), call \`report_outcome\` with \`done\`, a summary of a few short paragraphs, and your \`deliverables\`: the document you wrote or the panel the person should see, by workspace path, panel ID or name. ${BRAND.name} opens the deliverables and closes the other panels you opened for the work, including finished workers. A board with unfinished cards stays, and so does anything the person opened or gave you. Then write your closing message.
- A plain answer in the chat needs no report. If the work failed or was stopped, do not report \`done\`: leave the panels as they are, so the person sees where it stopped. The person can ask you to reopen anything.`)
  const panels: string[] = []
  if (active.has('read_panel_messages')) panels.push(`- Read a visible Pi panel's conversation with \`read_panel_messages({ panelId: workerNameOrPanelId })\` or \`${BRAND.pinned.cliCommand} panel messages <id-or-name>\`. You can read it while the human owns the panel: ownership is needed for control, not reading. \`agent history\` and \`panel history\` are activity records, not chat transcripts. Choose a returned \`chatId\` when several chats share a panel, and follow \`nextCursor\` while \`hasMore\` is true with the same \`chatId\` and \`includeTools\`. Numbered message parts preserve large messages. Read the conversation when the task needs its content; closing a panel does not. \`transcript-unavailable\` means reading failed, not that no conversation happened.`)
  panels.push("- On `human-took-over` or `claim-held-by-human`, the human has this panel: move on to other work. If it comes back, continue the original task and check its state when needed. Only when you need the panel, ask for it back with `ask_user({ reason: 'claim-return-request', panelId, narrative })` rather than creating a replacement; never assume a timer will return it. Approval returns control, not closure, and wakes you when you are idle, so do not ask the human to tell you it happened.")
  panels.push('- When a write returns `paused`, wait for resume and retry. Do not work around the pause.')
  if (active.has('close_panel')) panels.push(`- For explicit canvas cleanup, use \`close_panel({ panelId })\` or \`${BRAND.pinned.cliCommand} panel close <panelId>\`; both accept a full ID, unique short ID, registered name, or visible title. When the original task asks you to close a panel, try once: a human-owned panel returns \`claim-held-by-human\`, so request its claim back and retry after approval. Retry a close only when closing was the original task. A running or approval-waiting worker returns \`agent-running\` and stays intact; terminate it with \`closePanel: true\` if the user wants it stopped and closed. Never close your own host or a container holding it. Retained chat transcripts remain available after closure.`)
  panels.push(worker
    ? '- You need not close the panels you opened one by one: reporting `done` closes them, keeping your deliverables. The to-do board you share with your spawner stays.'
    : '- You need not close the panels you opened one by one: reporting `done` closes the ones you opened for the work, keeping your deliverables.')
  parts.push(`### Panels\n\n${panels.join('\n')}`)
  return `## Team and panels\n\n${parts.join('\n\n')}`
}

export default function (pi: ExtensionAPI) {
  let frozenTools: string[] | undefined
  let unavailable: string[] = []
  pi.on('before_agent_start', async (event, ctx) => {
    const allowed = process.env[ENV_NAMES.ALLOWED_TOOLS]
    if (allowed !== undefined) {
      const names = pi.getAllTools().map(tool => tool.name)
      const kind = process.env[ENV_NAMES.HANDOFF_KIND]
      if (!frozenTools) {
        // All session_start handlers (including MCP registration) have completed.
        frozenTools = workerToolNames(names, allowed, kind === 'map' || kind === 'board' ? kind : undefined)
        let requested: unknown
        try { requested = JSON.parse(allowed) } catch { requested = [] }
        unavailable = Array.isArray(requested) ? requested.filter((name): name is string => typeof name === 'string' && !name.endsWith('*') && !names.includes(name)) : []
        if (unavailable.length) ctx.ui.notify(`Inherited tools unavailable: ${unavailable.join(', ')}`, 'warning')
      }
      pi.setActiveTools(workerToolNames(names, JSON.stringify(frozenTools), kind === 'map' || kind === 'board' ? kind : undefined))
    }
    ctx?.ui.notify('cate-active-tools:' + JSON.stringify({ tools: pi.getActiveTools(), ready: true }), 'info')
    const active = new Set(pi.getActiveTools())
    const section = TEAM_TOOL_NAMES.some(name => active.has(name)) ? teamSection(active, allowed !== undefined) : undefined
    const missing = unavailable.length ? `Inherited tools unavailable in this session: ${unavailable.join(', ')}. Report affected work accurately.` : ''
    const additions = [section, missing].filter(Boolean).join('\n\n')
    return additions ? { systemPrompt: `${event.systemPrompt}\n\n${additions}` } : undefined
  })
  pi.on('session_start', async (_event, ctx) => {
    const allowed = process.env[ENV_NAMES.ALLOWED_TOOLS]
    const kind = process.env[ENV_NAMES.HANDOFF_KIND]
    if (allowed !== undefined) pi.setActiveTools(workerToolNames(pi.getAllTools().map(tool => tool.name), allowed, kind === 'map' || kind === 'board' ? kind : undefined))
    ctx?.ui.notify('cate-active-tools:' + JSON.stringify({ tools: pi.getActiveTools() }), 'info')
  })
  const tools = [
    { name: 'spawn_agent', method: 'cate.agent.spawnMany', description: 'Spawn workers with a goal headline of at most 110 characters separate from task instructions, with inherited tools narrowed by any explicit role or spawn tool list, then wait for their typed results. A persona replaces disposition only. When pending, answer the human and call agent_wait to resume. A finished worker panel stays open until you report your own work done with report_outcome, which closes it. Retain the result panelId; the worker name also identifies its retained panel. panelsKept lists resources created by the worker, not its own host panel; deliverables lists what it made to be seen. If the human owns the host, request its claim back with ask_user.', parameters: Type.Object({ workers: Type.Array(worker, { minItems: 1, maxItems: 8 }), narrative: Type.Optional(Type.String()), timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })) }) },
    { name: 'report_outcome', method: 'cate.agent.return', description: `Report your outcome; a worker's turn ends with it. Use done when the work is finished, failed when it could not be done. A chat that is not a worker reports done, escalate or handoff. With done, name your deliverables: ${BRAND.name} opens them and closes the other panels you opened for the work (browsers, terminals, editors, your own boards with no unfinished cards, finished workers you spawned). Nothing closes on any other outcome. Summary is required: a few short paragraphs stating what was attempted, accomplished, and not accomplished. Use ask_user for questions requiring a human act.`, parameters: Type.Object({ outcome: Type.Union([Type.Literal('done'), Type.Literal('incomplete'), Type.Literal('escalate'), Type.Literal('handoff'), Type.Literal('failed')]), summary: Type.String({ description: 'A few short paragraphs: what was attempted, accomplished, and not accomplished.' }), deliverables: Type.Optional(Type.Array(Type.String(), { description: 'With done: what the person should see at the end, such as the document you wrote, by workspace file path, panel ID or panel name. These stay open, and a file is opened.' })), narrative: Type.Optional(Type.String({ maxLength: 400 })) }) },
    { name: 'terminate_agent', method: 'cate.agent.terminate', description: 'Stop one of your own workers. Cascade also stops its descendants; shared panels survive. Set closePanel: true to close owned host panels after stopping. Without it, panels remain open. Report ended workers, panelsClosed, and hostPanelsKept separately; terminated does not mean closed.', parameters: Type.Object({ actorId: Type.String(), cascade: Type.Optional(Type.Boolean()), closePanel: Type.Optional(Type.Boolean()), reason: Type.Optional(Type.String()) }) },
    { name: 'close_panel', method: 'cate.panel.close', description: 'Close a visible panel you own by full ID, unique short ID, registered name, or displayed title when the original task calls for closure or applicable cleanup instructions require it. If the original task is to close a human-owned panel, request its claim with ask_user after claim-held-by-human, then retry close when approval wakes you. An ownership-only approval leaves the panel open. A close-only task does not require reading its transcript. Cannot close your own host or a container holding it. If agent-running is returned, leave it intact or deliberately use terminate_agent with the returned actorId and closePanel: true. Reporting done with report_outcome closes the panels you opened for the work, so they need no close_panel.', parameters: Type.Object({ panelId: Type.String() }) },
    { name: 'read_panel_messages', method: 'cate.panel.messages', description: 'Read a visible native Pi panel conversation by panel id or name, including human exchanges while the human owns it. No ownership claim is needed. Returns chat identity, lifecycle state, and chronological messages. Select chatId when the panel has multiple chats. Follow nextCursor while hasMore is true using the same chatId and includeTools. Thinking and binary attachments are excluded; large messages have numbered parts. Read after ownership returns when the task needs conversation content; closing alone does not. Existing panel/agent history commands contain activity records, not conversation messages.', parameters: Type.Object({ panelId: Type.String(), chatId: Type.Optional(Type.String()), cursor: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })), includeTools: Type.Optional(Type.Boolean()) }) },
    { name: 'agent_overview', method: 'cate.agent.overview', description: 'Read an agent overview by exact ID or name; omit actor for your own overview. Available while paused.', parameters: Type.Object({ actor: Type.Optional(Type.String()) }) },
    { name: 'set_goal', method: 'cate.agent.setGoal', description: 'Set your primary goal or a direct sub-agent goal; at most 110 characters. A sub-agent cannot change its own goal.', parameters: Type.Object({ goal: Type.String(), actorId: Type.Optional(Type.String()) }) },
  ]
  for (const tool of tools) pi.registerTool({
    name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters,
    async execute(_id, params, signal, _onUpdate, ctx) {
      if (tool.name === 'spawn_agent' && ctx?.ui) {
        // A private, acknowledged RPC bridge: never accept inventory from model/API args.
        const ack = await ctx.ui.input('cate-active-tools:' + JSON.stringify({ tools: pi.getActiveTools(), ready: true }), '')
        if (ack !== 'recorded') throwToolFailure(toolFailure('tools-unavailable', cliText('packTeam.parentToolsUnavailable'), { action: tool.name }))
      }
      const api = process.env[ENV_NAMES.API]
      const token = process.env[ENV_NAMES.TOKEN]
      let result: unknown
      if (!api || !token) result = toolFailure('no-actor', cliText('agentExtensions.hostUnavailable'), { action: tool.name })
      else try {
        const response = await fetch(api, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: tool.method, args: tool.name === 'spawn_agent' ? { workers: (params as { workers?: unknown }).workers, ...('narrative' in params ? { narrative: params.narrative } : {}), ...('timeoutMs' in params ? { timeoutMs: params.timeoutMs } : {}), _toolCallId: _id } : params }), signal,
        })
        const envelope = await response.json() as { result?: unknown }
        result = envelope.result ?? envelope
      } catch (error) {
        if (signal?.aborted) throw error
        result = toolFailureFromError(error, { action: tool.name, fallbackCode: 'host-unavailable', fallbackMessage: cliText('toolFailure.hostUnreachable') })
      }
      // A refusal is thrown, so Pi records the call as failed: a returned
      // `isError` is ignored by Pi, and the thread would draw the call as a
      // success while a voice repeat guard skipped the identical retry (Voice
      // REQ-029 c3, INV-11; GAP-036). Every failure is the one shape, naming the
      // tool (24c REQ-071); a bad-args reply is recorded as the caller's argument
      // check (REQ-065 AC3).
      if ((result as { ok?: boolean; error?: string } | null)?.ok === false || (result as { error?: string } | null)?.error) {
        throwToolFailure(completeToolFailure(result, { action: tool.name, fallbackMessage: cliText('toolFailure.failed', { action: tool.name }) }))
      }
      // No worker started: the first refusal is the reply, with its choices (an unknown or
      // ambiguous model lists the models) and every worker's result beside it.
      const spawned = result as { spawnResults?: Array<{ started: boolean; code?: string; reason?: string; accepted?: unknown[] }>; commentary?: string } | null
      const spawnResults = spawned?.spawnResults
      if (tool.name === 'spawn_agent' && Array.isArray(spawnResults) && !spawnResults.some(worker => worker.started)) {
        const first = spawnResults.find(worker => worker.code || worker.reason) ?? spawnResults[0]
        const message = first?.reason ?? spawned?.commentary
        throwToolFailure(completeToolFailure({ ok: false, code: first?.code, message, workers: spawnResults,
          ...(Array.isArray(first?.accepted) && first.accepted.length ? { accepted: first.accepted } : {}),
          ...(spawned?.commentary && spawned.commentary !== message ? { commentary: spawned.commentary } : {}) },
        { action: tool.name, fallbackCode: 'spawn-failed', fallbackMessage: cliText('toolFailure.failed', { action: tool.name }) }))
      }
      const ended = tool.name === 'report_outcome' && (result as { ok?: boolean } | null)?.ok === true
      // A note from the host (a long summary) reaches the agent with the fixed reply.
      const note = ended ? (result as { note?: unknown }).note : undefined
      return { content: [{ type: 'text' as const, text: ended ? [cliText('packTeam.outcomeRecorded'), typeof note === 'string' ? note : ''].filter(Boolean).join(' ') : typeof result === 'string' ? result : JSON.stringify(result) }], details: result }
    },
  })
}
