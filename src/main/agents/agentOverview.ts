import { toolEvents } from '../externalTools/toolEvents'
import { affectsAgentAttention } from '../../shared/attention'
import type { InterruptReason } from '../../shared/types'
import type { Actor, WorkerOutcome } from '../../shared/types'
import type { AgentFailure, AgentOverview, CannotReopenCode, AgentStatus, AgentStats, ClosedOutcome, FileEntry, ResourceEntry, SkillEntry, SubAgentSummary } from '../../shared/agentOverview'
import { deriveAgentStatus, isAgentStalled } from '../../shared/agentStatus'
import { clipActivity, toolActivityMessage, waitingActivityRef } from '../../shared/agentActivity'
import { englishText, type MessageRef, englishT } from '../../shared/i18n'
import type { createAgentActivity } from './agentActivity'
import { actorColor } from '../../shared/colors'

export function resolveOverviewActor(actors: Actor[], workspaceId: string, callerId: string, target?: string): Actor {
  const candidates = actors.filter(actor => actor.kind === 'agent' && (actor.workspaceId === workspaceId || actor.id.startsWith(`cate-agent:${workspaceId}:`)))
  const exact = candidates.find(actor => actor.id === (target ?? callerId))
  if (exact) return exact
  const matches = target ? candidates.filter(actor => actor.displayName.toLowerCase() === target.toLowerCase()) : []
  const open = matches.filter(actor => !actor.endedAt)
  if (open.length > 1) throw Object.assign(new Error(englishT('agent:actorLookup.ambiguous', { actors: String(open.map(actor => `${actor.id} (${actor.displayName})`).join(', ')) })), { code: 'ambiguous-actor' })
  const found = open[0] ?? matches.sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0]
  if (!found) throw Object.assign(new Error(englishT('agent:actorLookup.unknown')), { code: 'unknown-actor' })
  return found
}
const outcome = (value?: WorkerOutcome): ClosedOutcome => ({ done: 'done', failed: 'failed', aborted: 'stopped', incomplete: 'incomplete', escalate: 'escalated', handoff: 'handed-off' } as const)[value ?? 'aborted']
const FAILED: MessageRef = { key: 'overview:activity.failed' }
const englishFailure = (failure: AgentFailure): AgentFailure => { const { textRef: _ref, code: _code, ...english } = failure; return english }
/** An overview as the CLI and the agent_overview tool read it: fixed English,
 *  no message refs, the fields and their order unchanged. */
function englishOnly(overview: AgentOverview): AgentOverview {
  const { activityRef: _ref, cannotReopenCode: _code, ...english } = overview
  return { ...english, ...(english.failure ? { failure: englishFailure(english.failure) } : {}),
    subAgents: english.subAgents.map(({ activityRef: _childRef, ...child }) => ({ ...child, ...(child.failure ? { failure: englishFailure(child.failure) } : {}) })) }
}
export interface OverviewDependencies {
  actors(): Actor[]
  activity: ReturnType<typeof createAgentActivity>
  lifecycle(id: string): string | undefined
  paused(id: string, workspaceId: string): boolean
  interrupts(): Array<{ actor: { id: string }; payload: unknown; seenAt?: number; reason?: InterruptReason }>
  panel(id: string): { panelId?: string; open: boolean; canReopen?: boolean; cannotReopenReason?: string; cannotReopenCode?: CannotReopenCode }
  terminal?(id: string, workspaceId: string): string
  history?(actor: Actor): { resources: ResourceEntry[]; files: FileEntry[]; skills?: SkillEntry[] }
  stats?(actor: Actor): AgentStats
  /** Whether the actor is an active voice conversation's agent (voiceActors). */
  isVoice?(id: string): boolean
  activityPanel?(id: string, workspaceId: string): string | undefined
  now?(): number
}
export function createAgentOverviewService(deps: OverviewDependencies) {
  const durations = new Map<string, { status: AgentStatus; since: string }>()
  function pass() {
    const actors = deps.actors()
    const interrupts = deps.interrupts()
    const byId = new Map(actors.map(actor => [actor.id, actor]))
    const children = new Map<string, Actor[]>()
    for (const actor of actors) if (actor.parentActorId) {
      const siblings = children.get(actor.parentActorId) ?? []
      siblings.push(actor); children.set(actor.parentActorId, siblings)
    }
    const memo = new Map<string, AgentOverview>()
    const now = deps.now?.() ?? Date.now()
    function get(id: string, visiting = new Set<string>()): AgentOverview {
      const cached = memo.get(id)
      if (cached) return cached
      const actor = byId.get(id)
      if (!actor) throw Object.assign(new Error(englishT('agent:actorLookup.unknown')), { code: 'unknown-actor' })
      if (visiting.has(id)) throw new Error(englishT('agent:actorLookup.lineageCycle'))
      visiting.add(id)
      const workspaceId = actor.workspaceId ?? (id.startsWith('cate-agent:') ? id.split(':')[1] : '')
      const host = actor.host ?? (id.startsWith('cate-agent:') ? 'pi' : 'terminal')
      const tracked = deps.activity.get(id)
      const history = (actor.host === 'pi' || id.startsWith('cate-agent:')) ? deps.history?.(actor) : undefined
      const lifecycle = deps.lifecycle(id) ?? (tracked.failed ? 'failed' : undefined)
      const terminal = deps.terminal?.(id, workspaceId)
      const panel = deps.panel(id)
      const pause = deps.paused(id, workspaceId) ? lifecycle === 'working' || terminal === 'working' ? 'pausing' as const : 'paused' as const : undefined
      const subAgents: SubAgentSummary[] = (children.get(id) ?? [])
        .sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt) || b.createdAt.localeCompare(a.createdAt))
        .map(child => {
          const item = get(child.id, new Set(visiting))
          return { actor: item.actor, status: item.status, outcome: item.outcome, pause: item.pause, goal: item.goal, activity: item.activity, ...(item.activityRef ? { activityRef: item.activityRef } : {}), activityKind: item.activityKind,
            since: item.since, startedAt: child.createdAt, stalled: item.stalled, lastActivityAt: item.lastActivityAt, tokens: item.stats.tokens, notMetered: item.stats.notMetered, failure: item.failure,
            ...(item.outcome && child.outcomeSummary ? { result: { outcome: item.outcome, summary: child.outcomeSummary } } : {}),
            spawnEvent: child.spawnEvent, returnEvent: child.returnEvent, windowOpen: !!item.windowOpen, canReopen: !!item.canReopen, cannotReopenReason: item.cannotReopenReason }
        })
      const pending = interrupts.filter(record => record.actor.id === id && affectsAgentAttention(record))
      const interrupt = pending.find(record => record.seenAt === undefined)
      const status = deriveAgentStatus({ endedAt: actor.endedAt, pendingInterrupt: !!interrupt, waitingOnUser: pending.length > 0 && !interrupt, question: host === 'pi' ? tracked.question : null,
        lifecycle, terminalWorking: terminal === 'working', inFlightTools: [...tracked.tools.values()].map(tool => tool.name), children: subAgents })
      if (durations.get(id)?.status !== status) durations.set(id, { status, since: new Date(now).toISOString() })
      // `activityRef` follows `activity`: set with each of the app's own
      // sentences, cleared whenever the line becomes someone's own text.
      let activity = tracked.activity; let activityKind = tracked.activityKind
      let activityRef: MessageRef | undefined = tracked.activityRef ?? undefined
      const say = (ref: MessageRef, kind: typeof activityKind) => { activityRef = ref; activity = englishText(ref); activityKind = kind }
      const latestTool = [...tracked.tools.values()].at(-1)
      if (latestTool?.name === 'agent_wait' && Array.isArray(latestTool.args.workerIds)) {
        const names = latestTool.args.workerIds.map(value => subAgents.find(child => child.actor.id === value)?.actor.name ?? String(value))
        say(waitingActivityRef(names.length, names.join(', ')), 'wait')
      }
      if (latestTool && /^(board_|map_)/.test(latestTool.name)) {
        const kind = latestTool.name.startsWith('board_') ? 'board:' : 'map:'
        const reference = String(latestTool.args.board ?? latestTool.args.map ?? '')
        const resolved = history?.resources.find(entry => entry.key === kind + reference)
          ?? history?.resources.find(entry => entry.key.startsWith(kind) && !!entry.live)
        if (resolved) {
          const rendered = toolActivityMessage(latestTool.name, { ...latestTool.args, name: resolved.name })
          activity = rendered.activity; activityKind = rendered.activityKind; activityRef = rendered.activityRef
        }
      }
      // An artifact tool names its artifact by id or folder; the line shows its label.
      if (latestTool && latestTool.name.startsWith('artifact_') && typeof latestTool.args.artifact === 'string') {
        const resolved = history?.resources.find(entry => entry.key === `artifact:${latestTool.args.artifact}`)
        if (resolved) {
          const rendered = toolActivityMessage(latestTool.name, { ...latestTool.args, name: resolved.name })
          activity = rendered.activity; activityKind = rendered.activityKind; activityRef = rendered.activityRef
        }
      }
      if (status === 'needs-input') {
        const questions = (interrupt?.payload as { questions?: Array<{ text: string }> } | undefined)?.questions
        const question = questions?.[0]?.text ?? tracked.question
        if (question != null) { activity = question; activityRef = undefined }
        activityKind = 'question'
      } else if (status === 'failed') { if (tracked.failure) { activity = tracked.failure.text; activityRef = undefined; activityKind = 'error' } else say(FAILED, 'error') }
      else if (status === 'waiting-on-sub-agents' && !tracked.tools.size) {
        const pending = subAgents.filter(child => child.status !== 'closed' && (child.pause || child.status !== 'idle'))
        say(waitingActivityRef(pending.length, pending.map(child => child.actor.name).join(', ')), 'wait')
      } else if (status === 'closed') { activity = actor.outcomeSummary?.split(/\r?\n/)[0] ?? null; activityRef = undefined; activityKind = activity ? 'result' : null }
      // Terminal activity is deliberately limited to its hook state (REQ-009);
      // interrupt explanations and Pi result summaries are not terminal activity.
      if (host === 'terminal') {
        if (status !== 'closed' && terminal === 'working') say({ key: 'overview:activity.terminal.working' }, 'terminal')
        else if (status !== 'closed' && terminal === 'permission-wait') say({ key: 'overview:activity.terminal.waitingForPermission' }, 'question')
        else { activity = null; activityRef = undefined; activityKind = null }
      }
      const stats = deps.stats?.(actor) ?? { ...(host === 'terminal' ? { notMetered: true as const } : { tokens: { input: actor.usage?.input ?? 0, output: actor.usage?.output ?? 0, total: actor.usage?.total ?? 0, cacheRead: 0, cacheWrite: 0 } }), models: actor.model ? [actor.model] : [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: actor.createdAt }
      const stalled = isAgentStalled(status, host, tracked.lastActivity, tracked.tools.size, now)
      const automaticName = actor.naming?.source === 'default' || actor.naming?.source === 'generated'
      const activityPanelId = deps.activityPanel?.(id, workspaceId)
      const result: AgentOverview = { actor: { id, name: actor.displayName, ...(automaticName && { automaticName: true as const }), host, parentId: actor.parentActorId, workspaceId, panelId: panel.open ? panel.panelId : undefined, ...(activityPanelId ? { activityPanelId } : {}), color: actorColor(actor), ...(deps.isVoice?.(id) ? { voice: true as const } : {}) }, status,
        windowOpen: panel.open, canReopen: !!panel.canReopen, cannotReopenReason: panel.cannotReopenReason, ...(panel.cannotReopenCode ? { cannotReopenCode: panel.cannotReopenCode } : {}),
        ...(status === 'closed' ? { outcome: outcome(actor.outcome) } : {}), pause, goal: actor.goal ?? null,
        activity: activity ? clipActivity(activity) : null, ...(activity && activityRef ? { activityRef } : {}), activityKind, since: actor.endedAt ?? durations.get(id)!.since,
        lastActivityAt: stalled ? new Date(tracked.lastActivity).toISOString() : undefined,
        stalled,
        ...((status === 'failed' || actor.outcome === 'failed') ? { failure: tracked.failure ?? (actor.outcomeSummary ? { source: 'turn-error' as const, text: clipActivity(actor.outcomeSummary, 500) } : { source: 'turn-error' as const, text: englishText(FAILED), textRef: FAILED }) } : {}), stats, subAgents,
        resources: history?.resources ?? [], files: history?.files ?? [], skills: history?.skills ?? [] }
      memo.set(id, result)
      return result
    }
    return { actors, get }
  }
  /** Every agent of a workspace, for its windows: with the message refs they show. */
  function workspace(workspaceId: string): AgentOverview[] {
    const { actors, get } = pass()
    return actors.filter(actor => actor.kind === 'agent' && (actor.workspaceId === workspaceId || actor.id.startsWith(`cate-agent:${workspaceId}:`))).map(actor => get(actor.id))
  }
  // `get` answers the CLI and the agent_overview tool: English only.
  return { get: (id: string) => englishOnly(pass().get(id)), workspace, tools: toolEvents.events }
}
