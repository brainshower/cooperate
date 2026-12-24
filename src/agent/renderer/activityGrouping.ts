import type { CodingMessage, ToolMessage } from './codingStore'
import { deriveDiff } from './codingStore'
import { describeToolActivity } from '../../shared/agentActivity'
import { activityPath } from '../../shared/activityPath'
import { buildDiffLines } from './ChatDiffView'
import { webSearchCall, workspaceSearchCall } from './searchActivity'
import { canvasResource, isCanvasTool, isCardLevel, resourceKey, type CanvasIndex, type CanvasResource } from './canvasActivity'

/** `canvas`: card changes on one board or map, shown under a header naming it. */
export interface ActivityEntry { messages: CodingMessage[]; start: number; file?: boolean; canvas?: CanvasResource }
export function groupFileActivities(messages: CodingMessage[]): ActivityEntry[] {
  const entries: ActivityEntry[] = []
  let previous: string | undefined
  messages.forEach((message, start) => {
    const desc = message.type === 'tool' ? describeToolActivity(message.name, (message.args ?? {}) as Record<string, unknown>, message.result) : undefined
    const operation = desc?.family === 'file' && desc.path ? desc.operation : undefined
    if (operation && previous === operation) entries.at(-1)!.messages.push(message)
    else entries.push({ messages: [message], start, file: !!operation })
    previous = operation
  })
  return entries
}
/** Runs consecutive board or map calls on the same board or map together, so
 *  card changes sit under one header. A run with no card-level call (a read
 *  of the board itself, say) stays as single rows: its rows already name it. */
export function groupCanvasActivities(entries: ActivityEntry[], index: CanvasIndex): ActivityEntry[] {
  const out: ActivityEntry[] = []
  let run: { key: string; resource: CanvasResource; entries: ActivityEntry[] } | undefined
  const flush = () => {
    if (!run) return
    const tools = run.entries.map(entry => entry.messages[0] as ToolMessage)
    if (tools.some(msg => isCardLevel(msg, index))) out.push({ messages: tools, start: run.entries[0].start, canvas: run.resource })
    else out.push(...run.entries)
    run = undefined
  }
  for (const entry of entries) {
    const message = entry.messages[0]
    const resource = !entry.file && entry.messages.length === 1 && message.type === 'tool' && isCanvasTool(message.name) ? canvasResource(message, index) : undefined
    const key = resourceKey(resource)
    if (!resource || !key) { flush(); out.push(entry); continue }
    if (run && run.key === key) { run.entries.push(entry); if (!run.resource.id && resource.id) run.resource = resource; continue }
    flush()
    run = { key, resource, entries: [entry] }
  }
  flush()
  return out
}

const diffStats = new WeakMap<ToolMessage, { additions: number; deletions: number }>()
export function activityDiffStats(msg: ToolMessage) {
  const cached = diffStats.get(msg)
  if (cached) return cached
  const diff = msg.diff ?? deriveDiff(msg.name, msg.args, msg.result)
  const lines = diff ? buildDiffLines(diff) : []
  const stats = { additions: lines.filter(line => line.kind === 'add').length, deletions: lines.filter(line => line.kind === 'del').length }
  diffStats.set(msg, stats)
  return stats
}
export function fileRunSummary(messages: ToolMessage[], root = '', home = '') {
  const files = new Map<string, ToolMessage[]>()
  let additions = 0, deletions = 0, failures = 0
  for (const msg of messages) {
    const desc = describeToolActivity(msg.name, (msg.args ?? {}) as Record<string, unknown>, msg.result)
    const path = activityPath(desc.path ?? '', root, home).fullPath
    const list = files.get(path) ?? []
    list.push(msg); files.set(path, list)
    const stats = activityDiffStats(msg)
    additions += stats.additions; deletions += stats.deletions
    if (msg.status === 'error' || msg.status === 'denied') failures++
  }
  return { files, fileCount: files.size, callCount: messages.length, additions, deletions, failures, running: messages.some(msg => msg.status === 'pending' || msg.status === 'running') }
}

// -----------------------------------------------------------------------------
// Work runs: the thoughts and tool calls between two pieces of Pi's writing,
// folded into one line once the work is done.
// -----------------------------------------------------------------------------

/** Tools that render as their own cards and never fold into a run. */
export const RUN_BREAKING_TOOLS = new Set(['spawn_agent', 'subagent', 'ask_user', 'external_tools_propose', 'plan_complete', 'create_coding_agent',
  // The artifact link card (Artifacts REQ-016); the other artifact tools fold in like any tool.
  'artifact_open', 'artifact_show',
  // The install card and the item link card (Extensions REQ-011.6, REQ-042.2).
  'extension_add', 'extension_open', 'data_new', 'show_target',
  // Captured frames are content: their thumbnails stay in the chat (Video Support C-15, DGAP-018).
  'media_frame'])

/** One step of a run. `thinkingOnly` is the thinking of a message whose text
 *  follows the run, so the run shows only its Thought row. */
export interface RunStep { entry: ActivityEntry; thinkingOnly?: boolean }
export type ThreadItem =
  | { kind: 'entry'; entry: ActivityEntry; hideThinking?: boolean }
  | { kind: 'run'; id: string; steps: RunStep[] }

/** Groups consecutive thoughts and tool rows into runs. A run needs two or
 *  more steps; a single step renders as it always has. */
export function groupWorkRuns(entries: ActivityEntry[], breaks: (message: CodingMessage) => boolean): ThreadItem[] {
  const items: ThreadItem[] = []
  let steps: RunStep[] = []
  const flush = (): boolean => {
    const current = steps
    steps = []
    if (current.length >= 2) { items.push({ kind: 'run', id: `run:${current[0].entry.messages[0].id}`, steps: current }); return true }
    // A lone split-off thought stays inside its message.
    if (current.length === 1 && !current[0].thinkingOnly) items.push({ kind: 'entry', entry: current[0].entry })
    return false
  }
  for (const entry of entries) {
    const message = entry.messages[0]
    if (message.type === 'assistant' && message.text) {
      if (message.thinking) steps.push({ entry, thinkingOnly: true })
      const folded = flush()
      items.push({ kind: 'entry', entry, hideThinking: folded && !!message.thinking })
    } else if (entry.file || (message.type === 'assistant' && message.thinking) || (message.type === 'tool' && !breaks(message))) {
      steps.push({ entry })
    } else {
      flush()
      items.push({ kind: 'entry', entry })
    }
  }
  flush()
  return items
}

/** What a tool call acts on: a file path, a command's program, or the tool. */
export function toolTarget(msg: ToolMessage): string {
  if (msg.externalTool) return `external:${msg.externalTool.toolId}:${msg.externalTool.action}`
  const args = (msg.args ?? {}) as Record<string, unknown>
  const desc = describeToolActivity(msg.name, args, msg.result)
  if (desc.path) return `file:${desc.path}`
  if (desc.family === 'command') {
    const command = String(args.command ?? args.cmd ?? '')
    for (const segment of command.split(/&&|\|\||;|\|/)) {
      const words = segment.trim().split(/\s+/).filter(word => word && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
      if (words.length && words[0] !== 'cd') return `cmd:${words[0]}`
    }
  }
  return `tool:${msg.name}`
}

const isFailed = (msg: ToolMessage) => msg.status === 'error' || msg.status === 'denied'

/** Failed calls that no later successful call on the same target fixed. */
export function unfixedFailures(tools: ToolMessage[]): Set<string> {
  const failed = new Set<string>()
  tools.forEach((msg, i) => {
    if (!isFailed(msg)) return
    const target = toolTarget(msg)
    if (!tools.slice(i + 1).some(later => later.status === 'success' && toolTarget(later) === target)) failed.add(msg.id)
  })
  return failed
}

/** Back-to-back failures of the same tool with the same error, folded into the
 *  first: its id → how many times it happened. Thoughts between them don't
 *  break the streak; any other step does. */
export function repeatedFailures(steps: RunStep[]): { counts: Map<string, number>; folded: Set<string> } {
  const counts = new Map<string, number>(), folded = new Set<string>()
  let first: string | undefined, key: string | undefined
  for (const step of steps) {
    const only = step.entry.messages.length === 1 ? step.entry.messages[0] : undefined
    if (step.thinkingOnly || (only?.type === 'assistant' && !only.text)) continue
    const next = only?.type !== 'tool' ? undefined : only.externalTool
      ? JSON.stringify([only.externalTool.toolId, only.externalTool.action, only.externalTool.outcome, only.externalTool.edited?.length ?? 0,
        only.externalTool.diagnostic?.reference])
      : isFailed(only) ? `${only.name}\n${(only.error ?? only.result ?? '').trim()}` : undefined
    if (next && next === key && first) {
      counts.set(first, (counts.get(first) ?? 1) + 1)
      folded.add(only!.id)
    } else { first = next ? only!.id : undefined; key = next }
  }
  return { counts, folded }
}

export interface RunSummary {
  thoughts: number; commands: number; searches: number; webSearches: number; skills: number; other: number
  readFiles: number; editedFiles: number; additions: number; deletions: number
  failures: Set<string>; running: boolean
  startedAt?: number
}

export function summarizeRun(steps: RunStep[]): RunSummary {
  const tools: ToolMessage[] = []
  let thoughts = 0, commands = 0, searches = 0, webSearches = 0, skills = 0, other = 0, additions = 0, deletions = 0
  const read = new Set<string>(), edited = new Set<string>()
  let startedAt: number | undefined
  for (const step of steps) {
    for (const message of step.entry.messages) {
      startedAt ??= message.type === 'tool' || message.type === 'assistant' ? message.createdAt : undefined
      if (message.type === 'assistant') { if (message.thinking) thoughts++; continue }
      if (message.type !== 'tool') continue
      tools.push(message)
      // A search run through the terminal or an MCP tool counts as a search.
      if (webSearchCall(message.name, message.args)) { webSearches++; continue }
      if (workspaceSearchCall(message.name, message.args)) { searches++; continue }
      const desc = describeToolActivity(message.name, (message.args ?? {}) as Record<string, unknown>, message.result)
      if (desc.family === 'file' && desc.path) {
        if (desc.operation === 'edit' || desc.operation === 'write') {
          if (message.status !== 'success') continue
          edited.add(desc.path)
          const stats = activityDiffStats(message)
          additions += stats.additions; deletions += stats.deletions
        } else read.add(desc.path)
      } else if (desc.family === 'command' || desc.family === 'terminal') commands++
      else if (desc.family === 'search') searches++
      else if (desc.family === 'skill') skills++
      else other++
    }
  }
  return {
    thoughts, commands, searches, webSearches, skills, other, readFiles: read.size, editedFiles: edited.size, additions, deletions,
    failures: unfixedFailures(tools),
    running: tools.some(msg => msg.status === 'pending' || msg.status === 'running') || steps.some(step => step.entry.messages.some(m => m.type === 'assistant' && m.streaming)),
    startedAt,
  }
}
