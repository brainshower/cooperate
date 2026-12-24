import path from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import type { SkillEntry } from '../../shared/agentOverview'
import { formatLocator, isRuntimeLocator, LOCAL_RUNTIME_ID, parseLocator } from '../../shared/runtimeLocator'

interface SkillCommand { name: string; source: string; sourceInfo?: { path?: string } }
interface ReadCall { path: string; fromStart: boolean }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(block => object(block).type === 'text' && typeof object(block).text === 'string' ? object(block).text : '').join('\n') : ''
}
export function skillFrontmatterName(text: string): string | undefined {
  const match = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return
  try {
    const name = object(parseYaml(match[1])).name
    return typeof name === 'string' && name.trim() ? name.trim() : undefined
  } catch { return undefined }
}

/** Records evidence of instruction loads, not the catalog of available skills. */
export function createAgentSkillRecorder({ cwd, runtimeId, record, previousSkills = [] }: {
  cwd: string; runtimeId: string; record(entry: SkillEntry): void; previousSkills?: readonly SkillEntry[]
}) {
  const calls = new Map<string, ReadCall>()
  // A skill file found earlier under another name than SKILL.md is still one.
  const known = new Map<string, string>(previousSkills.filter(skill => !skill.path.replace(/\\/g, '/').endsWith('/SKILL.md')).map(skill => [skill.path, skill.name]))
  const declaredNames = new Map<string, string>()
  const paths = runtimeId === LOCAL_RUNTIME_ID && /^[A-Za-z]:[\\/]/.test(cwd) ? path.win32 : path.posix
  function resolve(raw: string): string | undefined {
    if (isRuntimeLocator(raw)) return raw
    let value = raw.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ').replace(/^@/, '')
    if (value.startsWith('file://')) { try { value = fileURLToPath(value) } catch { return } }
    if (value.startsWith('~/') || value === '~') {
      // Historical remote tilde paths cannot be resolved using the local home.
      if (runtimeId !== LOCAL_RUNTIME_ID) return
      value = homedir() + value.slice(1)
    }
    if (!paths.isAbsolute(value) && !cwd) return
    return formatLocator({ runtimeId, path: paths.resolve(cwd, value) })
  }
  function start(id: unknown, tool: unknown, args: unknown) {
    const input = object(args)
    if (tool !== 'read' || typeof id !== 'string' || typeof input.path !== 'string') return
    calls.set(id, { path: input.path, fromStart: input.offset === undefined || input.offset === 1 })
  }
  function end(id: unknown, tool: unknown, content: unknown, isError: unknown, at: string) {
    if (typeof id !== 'string') return
    const call = calls.get(id)
    calls.delete(id)
    if (!call || tool !== 'read' || isError) return
    const file = resolve(call.path)
    if (!file) return
    const source = parseLocator(file).path.replace(/\\/g, '/')
    if (!source.endsWith('/SKILL.md') && !known.has(file)) return
    const text = textOf(content)
    if (!text) return
    const declared = call.fromStart ? skillFrontmatterName(text) : undefined
    if (declared) declaredNames.set(file, declared)
    const name = known.get(file) ?? declaredNames.get(file) ?? previousSkills.find(skill => skill.path === file)?.name ?? source.split('/').at(-2)
    if (name) record({ name, path: file, lastAt: at })
  }
  function message(raw: unknown, at: string, replay: boolean) {
    const msg = object(raw)
    if (msg.role === 'user') {
      // This is Pi's expanded skill-command envelope, anchored to the entire input.
      const match = textOf(msg.content).match(/^<skill name="([^"]+)" location="([^"]+)">\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n[\s\S]+)?$/)
      const file = match && resolve(match[2])
      if (match && file) { known.set(file, match[1]); record({ name: match[1], path: file, lastAt: at }) }
    }
    if (!replay) return
    if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        const item = object(block)
        if (item.type === 'toolCall') start(item.id, item.name, item.arguments)
      }
    } else if (msg.role === 'toolResult') end(msg.toolCallId, msg.toolName, msg.content, msg.isError, at)
  }
  return {
    commands(commands: SkillCommand[]) {
      for (const command of commands) {
        const file = command.source === 'skill' && command.sourceInfo?.path && resolve(command.sourceInfo.path)
        if (file) known.set(file, command.name.replace(/^skill:/, ''))
      }
    },
    observe(id: string, file: string) { const call = calls.get(id); if (call) call.path = file },
    event(event: Record<string, unknown>, at = new Date().toISOString()) {
      if (event.type === 'tool_execution_start') start(event.toolCallId, event.toolName, event.args)
      else if (event.type === 'tool_execution_end') end(event.toolCallId, event.toolName, object(event.result).content, event.isError, at)
      else if (event.type === 'message_end') message(event.message, at, false)
      else if (event.type === 'agent_end') calls.clear()
    },
    message(raw: unknown, at: string) { message(raw, at, true) },
  }
}

/** Raw JSONL keeps the older messages that Pi removes from its active context. `previous` are skills
 *  found in earlier lines, and `cwd` the folder those lines were in. `settled` is the first line of a
 *  tool call still without its answer (every line, when there is none). */
export function replaySkillLines(lines: readonly string[], { runtimeId, cwd = '', previous = [], record }: {
  runtimeId: string; cwd?: string; previous?: readonly SkillEntry[]; record(entry: SkillEntry): void
}): { cwd: string; settled: number } {
  let recorder = createAgentSkillRecorder({ cwd, runtimeId, record, previousSkills: previous })
  const open = new Map<string, number>()
  lines.forEach((line, at) => {
    let entry: Record<string, unknown>
    try { entry = object(JSON.parse(line)) } catch { return }
    if (entry.type === 'session') {
      cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
      recorder = createAgentSkillRecorder({ cwd, runtimeId, record, previousSkills: previous })
    }
    if (entry.type !== 'message') return
    const message = object(entry.message)
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) { const call = object(block); if (call.type === 'toolCall' && call.name === 'read' && typeof call.id === 'string') open.set(call.id, at) }
    } else if (message.role === 'toolResult' && typeof message.toolCallId === 'string') open.delete(message.toolCallId)
    // A turn that ended leaves no call to answer.
    else if (message.role === 'user') open.clear()
    const timestamp = entry.timestamp ?? message.timestamp
    const date = typeof timestamp === 'string' || typeof timestamp === 'number' ? new Date(timestamp) : undefined
    if (!date || !Number.isFinite(date.getTime())) return
    recorder.message(entry.message, date.toISOString())
  })
  return { cwd, settled: Math.min(lines.length, ...open.values()) }
}

export function replaySkillTranscript(raw: string, runtimeId: string, record: (entry: SkillEntry) => void): void {
  replaySkillLines(raw.split('\n'), { runtimeId, record })
}
