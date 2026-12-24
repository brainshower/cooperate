import { readExternalToolActivity } from './externalTools/activity'
import { formatMediaTime } from './media/time'
import { cateActivityTemplates } from './agentActivityTemplates'
import type { ActivityKind, AgentFailure } from './agentOverview'
import { EDIT_NAMES } from './fileEditTools'
import { activityPath } from './activityPath'
import type { ActivityDescription, ActivityFamily } from './activityRowTypes'
import { englishText, i18n, messageText, t, type AppKey, type MessageRef } from './i18n'
export const clipActivity = (text: string, max = 200): string => [...text].length > max ? [...text].slice(0, max - 1).join('') + '…' : text
export interface Activity { activity: string; activityKind: ActivityKind }
/** An activity sentence as it crosses to a window: the English line (what the
 *  CLI and agents read) with the message it was made from beside it. */
export interface ActivityMessage extends Activity { activityRef: MessageRef }

/** The parameters a message actually uses, so a ref carries no other argument. */
function usedParams(key: AppKey, values: Record<string, string>): Record<string, string> {
  const [ns, path] = key.split(':')
  const raw = String(i18n.getResource('en', ns, path) ?? '')
  return Object.fromEntries(Object.entries(values).filter(([name]) => raw.includes(`{{${name}}}`)))
}
function toolActivityRef(name: string, args: Record<string, unknown>, root: string): { ref: MessageRef; activityKind: ActivityKind } {
  const path = String(args.path ?? args.file_path ?? '')
  const file = root && path.startsWith(root.replace(/\/$/, '') + '/') ? path.slice(root.replace(/\/$/, '').length + 1) : path
  switch (name) {
    case 'read': return { ref: { key: 'overview:activity.tool.read', params: { file } }, activityKind: 'file' }
    case 'write': return { ref: { key: 'overview:activity.tool.write', params: { file } }, activityKind: 'file' }
    case 'edit': return { ref: { key: 'overview:activity.tool.edit', params: { file } }, activityKind: 'file' }
    case 'bash': return { ref: { key: 'overview:activity.tool.run', params: { command: [...String(args.command ?? '')].slice(0, 60).join('') } }, activityKind: 'terminal' }
    case 'grep': return { ref: { key: 'overview:activity.tool.grep', params: { pattern: String(args.pattern ?? '') } }, activityKind: 'search' }
    case 'find': return { ref: { key: 'overview:activity.tool.find', params: { pattern: String(args.pattern ?? '') } }, activityKind: 'search' }
    case 'ls': return { ref: { key: 'overview:activity.tool.list', params: { name: String(file || args.dir || '.') } }, activityKind: 'search' }
    case 'set_goal': return { ref: { key: 'overview:activity.tool.setGoal' }, activityKind: 'tool' }
    // A file is named; every other target is an id, so it reads "a panel".
    case 'show_target': return args.kind === 'file' && typeof args.id === 'string'
      ? { ref: { key: 'overview:activity.tool.showFile', params: { file: args.id.split('/').pop() ?? '' } }, activityKind: 'tool' }
      : { ref: { key: 'overview:activity.tool.show' }, activityKind: 'tool' }
    case 'agent_wait': case 'spawn_agent': {
      const workers = Array.isArray(args.workers) ? args.workers as Array<{ name?: string; role?: string }> : []
      const ids = Array.isArray(args.workerIds) ? args.workerIds : []
      return { ref: waitingActivityRef(workers.length || ids.length, workers.length ? workers.map(worker => worker.name ?? worker.role).join(', ') : undefined), activityKind: 'wait' }
    }
    default: {
      const metadata = cateActivityTemplates[name]
      if (!metadata) return { ref: { key: 'overview:activity.tool.other', params: { tool: readableToolName(name) } }, activityKind: 'tool' }
      let host = ''; try { host = new URL(String(args.url ?? '')).host } catch { /* absent */ }
      const values: Record<string, string> = { host, text: [...String(args.text ?? '')].slice(0, 60).join(''), keyName: String(args.key ?? ''), name: String(args.name ?? args.board ?? args.map ?? args.label ?? args.artifact ?? ''), query: [...String(args.query ?? '')].slice(0, 60).join(''), file: file.split('/').pop() ?? '' }
      // Video Support REQ-021 AC4: a media call that names a panel, not a
      // file, says "the player" rather than leaving the file name blank.
      const template = !values.file && MEDIA_PLAYER_TEMPLATES[name] || metadata.template
      return { ref: { key: template, params: usedParams(template, values) }, activityKind: metadata.kind }
    }
  }
}
const MEDIA_PLAYER_TEMPLATES: Partial<Record<string, AppKey>> = {
  media_open: 'overview:activity.tool.media.openPlayer',
  media_control: 'overview:activity.tool.media.controlPlayer',
  media_play_range: 'overview:activity.tool.media.playPlayer',
  media_state: 'overview:activity.tool.media.checkPlayer',
  media_transcript: 'overview:activity.tool.media.transcriptPlayer',
  media_frame: 'overview:activity.tool.media.framePlayer',
}
/** "Waiting on N sub-agents", with the names when they are known. The wording
 *  does not change with N. */
export function waitingActivityRef(amount: number, names?: string): MessageRef {
  return names === undefined ? { key: 'overview:activity.waiting.count', params: { amount } } : { key: 'overview:activity.waiting.named', params: { amount, names } }
}
/** The overview activity line for a tool call, with its message. */
export function toolActivityMessage(name: string, args: Record<string, unknown> = {}, root = ''): ActivityMessage {
  const { ref, activityKind } = toolActivityRef(name, args, root)
  return { activity: clipActivity(englishText(ref).trim()), activityKind, activityRef: ref }
}
/** The same line as fixed English only: what the CLI and agents read. */
export function toolActivity(name: string, args: Record<string, unknown> = {}, root = ''): Activity {
  const { activity, activityKind } = toolActivityMessage(name, args, root)
  return { activity, activityKind }
}
/** An overview's activity line as a window shows it: the message when main sent
 *  one, otherwise the text as it came (the agent's own question, a failure
 *  reason, a result summary). */
export function shownActivity(overview: { activity: string | null; activityRef?: MessageRef } | null | undefined): string | null {
  if (!overview) return null
  return overview.activityRef ? clipActivity(messageText(overview.activityRef).trim()) : overview.activity
}
/** A failure's text as a window shows it. */
export function shownFailureText(failure: AgentFailure): string {
  return failure.textRef ? clipActivity(messageText(failure.textRef), 500) : failure.text
}

export const readableToolName = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_./:-]+/g, ' ').trim()
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
export function activityResult(value: unknown): Record<string, unknown> {
  try { return object(typeof value === 'string' ? JSON.parse(value) : value) } catch { return {} }
}
/** Worker tools can return a result array, a pending batch, or coding runs. */
export function activityWorkers(value: unknown): Record<string, unknown>[] {
  let parsed = value
  try { if (typeof value === 'string') parsed = JSON.parse(value) } catch { return [] }
  if (Array.isArray(parsed)) return parsed.map(object)
  const result = object(parsed)
  const entries = result.workers ?? result.results ?? result.runs
  if (Array.isArray(entries)) return entries.map(object)
  return [...(Array.isArray(result.done) ? result.done : []), ...(Array.isArray(result.running) ? result.running : [])].map(object)
}
const text = (value: unknown): string => typeof value === 'string' ? value : ''

type Verbs = readonly [running: AppKey, done: AppKey]
// Each verb's command form sits beside its running form ("Reading" → "read"), for "Couldn't read …".
const baseVerb = (running: AppKey): string | undefined => {
  const key = running.replace(/\.running$/, '.base')
  return key !== running && i18n.exists(key) ? t(key as AppKey) : undefined
}
const verbs = (name: 'read' | 'write' | 'edit' | 'outline' | 'loadSkill' | 'run' | 'find' | 'list' | 'search' | 'steer' | 'inspect' | 'review' | 'stop' | 'monitor' | 'start' | 'wait' | 'use'): Verbs =>
  [`chat:activity.verb.${name}.running`, `chat:activity.verb.${name}.done`]
const FILE_VERBS = { read: verbs('read'), write: verbs('write'), edit: verbs('edit'), outline: verbs('outline') }
const AGENT_VERBS: Record<string, Verbs> = {
  send_to_coding_agent: verbs('steer'), inspect_coding_agent: verbs('inspect'), review_coding_agent: verbs('review'), stop_coding_agent: verbs('stop'),
  wait_for_coding_agents: verbs('monitor'), create_coding_agent: verbs('start'), subagent: verbs('wait'),
}
/** A tool row's description. `metaDetail` is the meta without its scope
 *  ("3 files" beside "workspace · 3 files"), for a card that names the scope
 *  itself. */
export interface ToolActivityDescription extends ActivityDescription { metaDetail?: string; /** C-16: the transcript row shows a text-file icon. */ iconFamily?: 'file'; /** The row's verb when the call failed, where "<done verb> failed" reads wrong. */ failedVerb?: string; /** No wording exists for this tool: the row falls back to its readable name. */ unworded?: boolean }

/** Structured row presentation alongside the existing header/team-tree interface.
 * Status and sweep are deliberately not inputs: a completed call can still sweep.
 * The verb, subject and meta are separate elements of the row; each is a whole
 * phrase, resolved here at call time. */
/** "slide 4", "slides 3–5", "slides 2, 4 and 7" (PPTX Presentations REQ-017 AC1). */
export function deckSlidesPhrase(slides: number[]): string {
  if (slides.length === 1) return t('chat:activity.meta.deckSlide', { n: slides[0] })
  const sorted = [...slides].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1]! + 1)
  const list = contiguous ? `${sorted[0]}–${sorted[sorted.length - 1]}` : t('chat:activity.listAnd', { items: sorted.slice(0, -1).join(', '), last: sorted[sorted.length - 1] })
  return t('chat:activity.meta.deckSlides', { list })
}

/** PPTX Presentations REQ-017: one line per deck tool, the file as subject. */
function describeDeckActivity(key: string, args: Record<string, unknown>, result: Record<string, unknown>, verbs: Verbs,
  make: (family: ActivityFamily, verbs: Verbs, subject: string, extras?: Partial<ToolActivityDescription>) => ToolActivityDescription): ToolActivityDescription {
  const deck = text(result.deck ?? args.path)
  const name = (path: string) => path.split(/[\\/]/).pop() ?? path
  const failedVerb = t(`chat:activity.failed.pptx.${key.slice('pptx_'.length)}` as AppKey)
  switch (key) {
    case 'pptx_run': {
      const changed = Array.isArray(result.changedSlides) ? result.changedSlides.filter((n): n is number => typeof n === 'number') : null
      const count = typeof result.slideCount === 'number' ? result.slideCount : undefined
      if (result.created === true) {
        const slides = t('chat:activity.meta.deckSlideCount', { count: count ?? 0 })
        const from = text(result.from)
        return make('file', ['chat:activity.verb.createDeck.running', 'chat:activity.verb.createDeck.done'], name(deck),
          { path: deck, meta: from ? t('chat:activity.meta.deckFromCount', { name: name(from), count: slides }) : slides, failedVerb })
      }
      // A run that wrote nothing says so ("No changes to deck.pptx"), not "Edited".
      if (result.wrote === false) {
        return make('file', ['chat:activity.verb.deckUnchanged.running', 'chat:activity.verb.deckUnchanged.done'], name(deck), { path: deck, failedVerb })
      }
      // An edit to notes, a layout or the theme changes no slide: the row just says "Edited".
      const meta = changed?.length ? deckSlidesPhrase(changed) : undefined
      return make('file', verbs, name(deck), { path: deck, meta, failedVerb })
    }
    case 'pptx_render': {
      const rendered = Array.isArray(result.slides) ? result.slides.filter(slide => !object(slide).error).length : undefined
      return make('file', verbs, name(deck), { meta: rendered === undefined ? undefined : t('chat:activity.meta.deckSlideCount', { count: rendered }), failedVerb })
    }
    case 'pptx_pdf': {
      const pdf = text(result.pdf)
      return make('file', verbs, pdf ? name(pdf) : name(deck), { ...(pdf ? { path: pdf } : {}), failedVerb })
    }
    default:
      return make('file', verbs, name(deck), { path: deck, failedVerb })
  }
}

export function describeToolActivity(name: string, args: Record<string, unknown> = {}, output?: unknown): ToolActivityDescription {
  const key = name.toLowerCase()
  const external = readExternalToolActivity(output)
  if (external) {
    const action = external.action.replace(/[_-]/g, ' ')
    const verb = t('externalTools:chat.serviceAction', { service: external.service, action: external.repetitions && external.repetitions > 1
      ? t('externalTools:chat.repeatAction', { action, count: external.repetitions }) : action })
    const meta = external.outcome === 'refused' ? t('externalTools:chat.off')
      : external.outcome === 'declined' ? t('externalTools:chat.notSent')
      : external.approved && external.outcome === 'ok' ? t(external.edited?.length ? 'externalTools:chat.sentEdits' : 'externalTools:chat.sent')
      : external.meta
    return { family: 'other', runningVerb: verb, doneVerb: verb, subject: external.subject ?? '',
      meta: [meta, external.via === 'script' ? t('externalTools:chat.fromScript') : undefined].filter(Boolean).join(' · ') || undefined }
  }
  const result = activityResult(output)
  const metadata = cateActivityTemplates[name]
  const make = (family: ActivityFamily, [runningVerb, doneVerb]: Verbs, subject: string, extras: Partial<ToolActivityDescription> = {}): ToolActivityDescription => ({ family, runningVerb: t(runningVerb), doneVerb: t(doneVerb), baseVerb: baseVerb(runningVerb), subject, ...extras })
  const withDetail = (subject: string, detail: string): string => t('chat:activity.subject.withDetail', { subject, detail })
  const path = text(args.path ?? args.file_path ?? args.file ?? result.sourcePath ?? object(result.metadata).sourcePath)
  if (['read', 'view', 'write', 'workspace_read', 'workspace_outline'].includes(key) || EDIT_NAMES.has(name) || EDIT_NAMES.has(key)) {
    const info = activityPath(path)
    const operation = key === 'write' ? 'write' : key === 'workspace_outline' ? 'outline' : key === 'read' || key === 'view' || key === 'workspace_read' ? 'read' : 'edit'
    if (key === 'read' && info.skillName) return make('skill', verbs('loadSkill'), info.skillName, { path })
    const line = typeof args.offset === 'number' && args.offset > 0 ? args.offset : undefined
    const sections = Array.isArray(result.sections) ? result.sections.map(object) : []
    let meta = line ? typeof args.limit === 'number' && args.limit > 1 ? t('chat:activity.meta.lineRange', { from: line, to: line + args.limit - 1 }) : t('chat:activity.meta.line', { line }) : undefined
    if (key === 'workspace_read' && args.section) meta = text(sections.find(section => section.section === args.section)?.label) || text(args.section)
    if (operation === 'outline' && result.sections) meta = t('chat:activity.meta.sections', { count: sections.length })
    return make('file', FILE_VERBS[operation], info.filename || t('chat:activity.subject.file'), { path: path || undefined, line, meta, operation })
  }
  if (['bash', 'shell', 'run_terminal_command'].includes(key)) {
    const match = typeof output === 'string' ? output.match(/(?:exit(?:ed)?(?: with)?(?: code)?|code)[:\s]+(\d+)/i) : null
    const code = result.exitCode ?? result.exit_code ?? match?.[1]
    return make('command', verbs('run'), text(args.command ?? args.cmd) || t('chat:activity.subject.command'), { monospace: true, meta: code != null && Number(code) !== 0 ? t('chat:activity.meta.exitCode', { code: String(code) }) : undefined })
  }
  if (['grep', 'search', 'workspace_search', 'find', 'ls'].includes(key)) {
    const query = text(args.pattern ?? args.query)
    let meta: string | undefined; let metaDetail: string | undefined
    if (key === 'workspace_search' && Array.isArray(result.hits)) {
      const n = new Set(result.hits.map(hit => text(object(hit).path)).filter(Boolean)).size
      meta = result.cursor ? t('chat:activity.meta.workspaceFileCountMore', { amount: n }) : t('chat:activity.meta.workspaceFileCount', { count: n })
      metaDetail = result.cursor ? t('chat:activity.meta.fileCountMore', { amount: n }) : t('chat:activity.meta.fileCount', { count: n })
    } else if (Array.isArray(result.matches)) meta = t('chat:activity.meta.matches', { count: result.matches.length })
    else if (typeof result.count === 'number') meta = t('chat:activity.meta.matches', { count: result.count })
    return make('search', verbs(key === 'find' ? 'find' : key === 'ls' ? 'list' : 'search'), key === 'ls' ? path || text(args.dir) || '.' : t('chat:activity.subject.quoted', { query }), { meta, metaDetail, monospace: key === 'grep' || key === 'find' })
  }
  if (key === 'board_list' || key === 'map_list' || key === 'lock_list') return make(key === 'board_list' ? 'board' : key === 'map_list' ? 'map' : 'lock', verbs('list'), key === 'board_list' ? t('chat:activity.subject.boards') : key === 'map_list' ? t('chat:activity.subject.maps') : t('chat:activity.subject.locks'))
  // show_target brings any kind of thing into view: the row takes the icon of
  // what was shown, and names it only when the name is one a person would know.
  if (key === 'show_target' && metadata) {
    const kind = text(object(result.target).kind ?? args.kind)
    const id = text(object(result.target).id ?? args.id)
    const shown: Verbs = [metadata.runningVerb, metadata.doneVerb]
    if (kind === 'file' && id) return make('file', shown, activityPath(id).filename, { path: id, line: typeof args.line === 'number' ? args.line : undefined })
    const family: ActivityFamily = kind === 'board' || kind === 'map' || kind === 'terminal' || kind === 'browser' ? kind : metadata.family
    return make(family, shown, text(result.panelName ?? result.name ?? result.label) || t('chat:activity.subject.panel'))
  }
  if (metadata && key.startsWith('pptx_')) return describeDeckActivity(key, args, result, [metadata.runningVerb, metadata.doneVerb], make)
  if (metadata) {
    const tableVerbs: Verbs = [metadata.runningVerb, metadata.doneVerb]
    let subject = text(result.panelName ?? result.name ?? args.name ?? args.board ?? args.map ?? result.label ?? args.label ?? args.artifact)
    let meta: string | undefined
    switch (metadata.family) {
      case 'terminal': {
        subject = text(result.panelName) || t('chat:activity.subject.terminal')
        if (key === 'terminal_list') subject = t('chat:activity.subject.terminals')
        const action = key === 'terminal_type' ? text(args.text) : key === 'terminal_press' ? text(args.key) : ''
        if (action) subject = withDetail(subject, action)
        meta = text(result.foregroundApp) || undefined
        break
      }
      case 'browser': {
        const page = object(result.page)
        subject = text(result.title ?? result.pageTitle ?? page.title)
        if (!subject) { try { subject = new URL(text(result.url ?? args.url)).host } catch { subject = t('chat:activity.subject.browserPage') } }
        meta = key === 'browser_search' ? text(args.query) : text(result.section ?? args.section) || undefined
        break
      }
      case 'board': {
        const board = object(result.board)
        const card = object(result.card)
        subject = text(board.name ?? args.board ?? args.name) || t('chat:activity.subject.boards')
        const title = text(card.title ?? args.title)
        if (title) subject = withDetail(subject, title)
        // The column's name, not the id or text Pi typed.
        const columns = Array.isArray(board.columns) ? board.columns.map(object) : []
        const columnRef = text(args.column) || text(card.status)
        meta = text(columns.find(column => column.id === columnRef || column.name === columnRef)?.name) || text(args.column) || undefined
        if (key === 'todo_board') return make('board', result.created === true ? ['chat:activity.verb.createTodo.running', 'chat:activity.verb.createTodo.done'] : ['chat:activity.verb.openTodo.running', 'chat:activity.verb.openTodo.done'], text(board.name) || subject)
        break
      }
      case 'map': subject = text(object(result.map).name ?? args.name ?? args.map) || t('chat:activity.subject.maps'); { const changes = Array.isArray(result.changes) ? result.changes : Array.isArray(result.events) ? result.events : undefined; meta = changes ? t('chat:activity.meta.changes', { count: changes.length }) : undefined }; break
      // The label the user sees, never the id or folder the agent typed, when the result gives one.
      case 'artifact': subject = key === 'artifact_list' ? '' : text(result.label ?? args.label ?? args.artifact); break
      case 'agents': {
        subject = text(args.name ?? args.panelId ?? args.agentId ?? args.agent ?? args.goal ?? args.outcome ?? args.text) || (key === 'set_goal' ? t('chat:activity.subject.goal') : t('chat:activity.subject.agents'))
        const workers = activityWorkers(output).length ? activityWorkers(output) : Array.isArray(args.workers) ? args.workers : []
        if (workers.length) subject = workers.map(worker => text(object(worker).name ?? object(worker).displayName ?? object(worker).role)).filter(Boolean).join(', ') || subject
        break
      }
      case 'lock': {
        const resource = text(args.path ?? args.resource ?? args.target ?? object(result.lock).resource ?? result.resource)
        const file = resource.startsWith('file:') ? resource.slice(5) : /^(?:\/|\.\.?\/|[A-Za-z]:[\\/])/.test(resource) ? resource : undefined
        if (file) return make('lock', tableVerbs, activityPath(file).filename, { path: file })
        subject = resource || t('chat:activity.subject.locks'); break
      }
      case 'question': subject = text(object(Array.isArray(args.questions) ? args.questions[0] : undefined).question ?? args.question) || t('chat:activity.subject.user'); break
      // Video Support REQ-021 AC4: the media file's name, never a panel id.
      case 'media': {
        const state = object(result.state)
        // media_transcript names the transcript file, once known (C-16).
        const transcript = key === 'media_transcript' ? text(result.transcriptPath ?? args.transcriptPath) : ''
        const file = transcript || text(state.path ?? result.path ?? args.path)
        subject = file ? activityPath(file).filename : t('chat:activity.subject.media')
        // Seconds read as times, like every other time in the row (C-16, DGAP-021).
        const asTime = (value: unknown) => typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value)) ? formatMediaTime(Number(value)) : String(value)
        const range = args.from !== undefined && args.to !== undefined ? t('chat:activity.meta.mediaRange', { from: asTime(args.from), to: asTime(args.to) }) : undefined
        if (key === 'media_play_range') meta = range
        if (key === 'media_transcript') meta = text(args.query).trim() ? t('chat:activity.subject.quoted', { query: text(args.query).trim() }) : range
        // C-15: "Captured N frames"; the count is known once the result lands.
        if (key === 'media_frame' && Array.isArray(result.frames)) meta = t('chat:activity.meta.frames', { count: result.frames.length })
        // A failed call reads "Capture failed", not "Captured failed" (DGAP-023).
        return make(metadata.family, tableVerbs, subject, { meta, failedVerb: t(`chat:activity.failed.media.${key.slice('media_'.length)}` as AppKey), ...(key === 'media_transcript' ? { iconFamily: 'file' as const } : {}) })
      }

    }
    return make(metadata.family, tableVerbs, subject, { meta })
  }
  if (AGENT_VERBS[key]) {
    let subject = text(result.agentName ?? object(result.run).agentName ?? args.agentName ?? args.name ?? args.runId) || t('chat:activity.subject.codingAgents')
    // A run's status word is the tool's own code, shown as it came.
    let meta = text(result.status) || undefined
    if (key === 'send_to_coding_agent') meta = clipActivity(text(args.prompt).replace(/\s+/g, ' '), 120) || undefined
    if (key === 'review_coding_agent') meta = t('chat:codingAgent.review.changedFiles', { count: Array.isArray(object(result.review).files) ? (object(result.review).files as unknown[]).length : 0 })
    if (key === 'wait_for_coding_agents') {
      const runs = Array.isArray(result.runs) ? result.runs.map(object) : []
      const changed = Array.isArray(result.changedRunIds) ? result.changedRunIds : []
      const changedRuns = runs.filter(run => changed.includes(run.id))
      subject = changedRuns.length === 1 ? text(changedRuns[0].agentName) || t('chat:codingAgent.fallbackName') : t('chat:activity.subject.codingAgentCount', { count: runs.length || (Array.isArray(args.runIds) ? args.runIds.length : 0) })
      meta = result.timedOut === true ? t('chat:activity.meta.noChangeAfter', { seconds: Number(args.timeoutSeconds ?? 60) }) : changedRuns.length === 1 ? text(changedRuns[0].status) : changed.length ? t('chat:activity.meta.changedState', { amount: changed.length }) : undefined
    }
    return make('agents', AGENT_VERBS[key], subject, { meta })
  }
  return make('other', verbs('use'), readableToolName(name), { unworded: true })
}
