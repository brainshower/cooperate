import { actionHelp, extensionHelp, extensionIndex, formatActionHelp, formatExtensionHelp, formatIndex } from '../shared/actionHelp'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { actionFlagInputs, type ActionFlags } from '../shared/actionArguments'
import type { ActionDeclaration } from '../shared/actionSchema'
import { BRAND } from '../shared/brand'
import { ENV_NAMES } from '../shared/processEnvNames'
import { MAP_COMMANDS } from '../shared/mapCommands'
import { ARTIFACT_COMMANDS, ARTIFACT_INTEGER_OPTIONS, ARTIFACT_KINDS } from '../shared/artifactCommands'
import { DATA_COMMANDS, DATA_USAGE, isItemDeleteSpelling, parseWhere, type CommandDefinition } from '../shared/dataCommands'
import { BUILTIN_COMMAND_NAMES, SOURCE_WAIT_HEADER } from '../shared/actionSchema'
import { EXTENSION_COMMANDS, EXTENSION_REMOVE_SPELLINGS, EXTENSION_USAGE } from '../shared/extensionCommands'
import { formatDataHuman } from '../shared/dataFormat'
import { formatExtensionHuman } from '../shared/extensionFormat'
import { cliText } from '../shared/i18n/cliText'
// `cate` is a small client for the per-workspace loopback API injected into
// Cate terminals. Browser page commands deliberately use agent-browser's
// native argv. Cate only owns panel/tab lifecycle and canvas presentation.

import {
  agentBrowserCommandAccess,
  validateAgentBrowserCommand,
} from '../shared/agentBrowserCommand'
import { isBrowserPanelSize, matchingPanelIds, PANEL_DEFINITIONS } from '../shared/panels'
import { createInterface } from 'node:readline/promises'
import { framingLine } from '../shared/contextCapture'
import type { Writable } from 'node:stream'
import { runDevJournal } from './devJournal'
import { JOURNAL_RUN_METHOD } from '../shared/journalRun'

export const CLI_VERSION = '12'
export const DEFAULT_TIMEOUT_MS = 30_000
export const SHORT_ID_LEN = 8

import { formatMediaTime } from '../shared/media/time'

export class UsageError extends Error {}
export class EnvError extends Error {}
export class ApiError extends Error {
  /** `refusal`: the host's whole refusal (`{ ok: false, code, … }`), which `--json` prints as it is. */
  constructor(public readonly method: string, public readonly detail: string, public readonly refusal?: Record<string, unknown>) {
    super(cliText('errors.refusal', { method, detail }))
  }
}

interface ConfirmationPayload {
  actor: { id: string; displayName: string; kind: string }
  activity: string
  panel?: { id: string; displayName?: string; kind: string }
  currentTarget?: { id: string; displayName?: string; kind: string }
}

export class ConfirmationRequiredError extends Error {
  constructor(public readonly payload: ConfirmationPayload) {
    super(cliText('errors.confirmationRequired'))
  }
}

export interface Flags {
  workspaceModes?: string[]
  includes?: string[]
  excludes?: string[]
  cursor?: string
  chatId?: string
  includeTools?: boolean
  refresh?: boolean
  section?: string
  matchCase?: boolean
  wholeWord?: boolean
  noIgnore?: boolean
  panel?: string
  json: boolean
  toolJson?: string
  toolJsonl?: string
  help: boolean
  version: boolean
  agentId?: string
  title?: string
  worktreeId?: string
  newWorktree?: string
  baseRef?: string
  foreground: boolean
  waitTimeout?: string
  provider?: string
  limit?: string
  markdown: boolean
  name?: string
  noClaim?: boolean
  browserSize?: string
  agentName?: string
  actor?: string
  force?: boolean
  choices?: string[]
  multi?: boolean
  reason?: string
  /** `cate context --live`: read now instead of the last hotkey capture. */
  live?: boolean
  irreversible?: boolean
  timeout?: string
  onTimeout?: string
  count?: string
  wait?: string
  heldBy?: string
  resource?: string
  holder?: string
  narrative?: string
  card?: string
  goal?: string
  role?: string
  persona?: string
  task?: string
  cards?: string[]
  deliverables?: string[]
  board?: string
  model?: string
  tools?: string
  grants?: string[]
  host?: string
  lifetime?: string
  outcome?: string
  summary?: string
  team?: boolean
  closePanel?: boolean
  ifUnshared?: boolean
}

export interface Parsed {
  positionals: string[]
  flags: Flags
}

export interface Request {
  method: string
  args: Record<string, unknown>
  resolvePanel?: 'browser' | 'terminal' | 'panel'
  resolveAgentRuns?: boolean
  resolveActor?: boolean
}

function need(value: string | undefined, name: string): string {
  if (!value) throw new UsageError(cliText('errors.usage.missing', { name }))
  return value
}

/** A command group's subcommand: `missing <map command>` when it is left out. */
function needCommand(value: string | undefined, group: string): string {
  if (!value) throw new UsageError(cliText('errors.usage.missingCommand', { group }))
  return value
}

function exact(args: string[], count: number): string[] {
  if (args.length < count) throw new UsageError(cliText('errors.usage.missingArgument', { index: args.length + 1 }))
  if (args.length > count) throw new UsageError(cliText('errors.usage.unexpectedArgument', { value: args[count] }))
  return args
}

function positiveInt(value: string | undefined, name: string): number {
  const number = Number(need(value, name))
  if (!Number.isInteger(number) || number <= 0) {
    throw new UsageError(cliText('errors.usage.invalidValue', { name, value: String(value) }))
  }
  return number
}

export function parseFileTarget(target: string): Record<string, unknown> {
  const pdfPage = /^(.+?\.pdf):([+-]?\d+)$/i.exec(target)
  if (pdfPage) return { path: pdfPage[1], page: Number(pdfPage[2]) }
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(target)
  if (!match) return { path: target }
  return {
    path: match[1],
    line: Number(match[2]),
    ...(match[3] === undefined ? {} : { column: Number(match[3]) }),
  }
}

/** Extract only Cate's four global flags. Everything else remains byte-for-byte
 * native agent-browser argv after `cate browser`. */
export function parseCli(argv: string[]): Parsed {
  const flags: Flags = {
    json: false,
    help: false,
    version: false,
    foreground: false,
    markdown: false,
  }
  const positionals: string[] = []
  const agentCommand = argv[0] === 'coding-agent'
  const panelMessagesCommand = argv[0] === 'panel' && argv[1] === 'messages'
  const panelClaimCommand = argv[0] === 'panel' && argv[1] === 'claim'
  const browserCreateCommand = argv[0] === 'browser'
    && (argv[1] === 'open' || argv[1] === 'new-panel')
  const browserPanelCreate = argv[0] === 'panel' && argv[1] === 'create' && argv[2] === 'browser'
  const panelCreateCommand = argv[0] === 'panel' && argv[1] === 'create'
  const terminalSpawnCommand = argv[0] === 'terminal' && argv[1] === 'spawn'
  const actorCapabilitiesCommand = argv[0] === 'agent' && argv[1] === 'capabilities'
  const panelForceReleaseCommand = argv[0] === 'panel' && argv[1] === 'force-release'
  const destructiveCommand = panelForceReleaseCommand
    || (argv[0] === 'agent' && argv[1] === 'terminate')
    || (argv[0] === 'browser' && argv[1] === 'close')
    || (argv[0] === 'terminal' && argv[1] === 'close')
  // Scoped like the agent flags: `cate browser` argv stays byte-for-byte native
  // agent-browser syntax, so --provider/--limit must not be consumed there.
  const workspaceCommand = argv[0] === 'workspace'
  const browserSearchCommand = argv[0] === 'browser' && argv[1] === 'search'
  const searchCommand = argv[0] === 'search'
  const askCommand = argv[0] === 'ask'
  const lockCommand = argv[0] === 'lock'
  const workerCommand = argv[0] === 'agent' && ['spawn', 'wait', 'return', 'terminate'].includes(argv[1])
  const closeCommand = ['panel', 'browser', 'terminal'].includes(argv[0]) && argv[1] === 'close'
  const requestClaimCommand = argv[0] === 'panel' && argv[1] === 'request-claim'
  const contextCommand = argv[0] === 'context'
  const actionTarget = extensionActionTarget(argv)
  for (let index = 0; index < argv.length; index += 1) {
    const part = argv[index]
    if (contextCommand && part === '--live') {
      flags.live = true
    } else if (part === '--panel' && !actionTarget) {
      flags.panel = need(argv[index + 1], 'panel')
      index += 1
    } else if (argv[0] === 'tool' && ((argv[1] === 'call' && part === '--json') || (argv[1] === 'call-many' && part === '--jsonl'))) {
      flags[part === '--json' ? 'toolJson' : 'toolJsonl'] = need(argv[index + 1], part)
      index += 1
    } else if (part === '--json') {
      flags.json = true
    } else if (part === '--help' || part === '-h') {
      flags.help = true
    } else if (part === '--version') {
      flags.version = true
    } else if (closeCommand && part === '--if-unshared') {
      flags.ifUnshared = true
    } else if (workerCommand && argv[1] === 'terminate' && part === '--close-panel') {
      flags.closePanel = true
    } else if (workerCommand && argv[1] === 'terminate' && part === '--team') {
      flags.team = true
    } else if (workerCommand && argv[1] === 'return' && part === '--deliverable') {
      flags.deliverables = [...(flags.deliverables ?? []), need(argv[index + 1], 'deliverable')]
      index += 1
    } else if (workerCommand && ['--card', '--grant'].includes(part)) {
      const key = part === '--card' ? 'cards' : 'grants'
      flags[key] = [...(flags[key] ?? []), need(argv[index + 1], part.slice(2))]
      index += 1
    } else if ((workerCommand || requestClaimCommand) && ['--goal', '--role', '--persona', '--task', '--board', '--model', '--tools', '--name', '--host', '--lifetime', '--outcome', '--summary', '--narrative', '--timeout', '--reason'].includes(part)) {
      const key = part.slice(2) as 'role' | 'persona' | 'task' | 'board' | 'model' | 'tools' | 'name' | 'host' | 'lifetime' | 'outcome' | 'summary' | 'narrative' | 'timeout' | 'reason'
      flags[key] = key === 'summary' && argv[index + 1] === '' ? '' : need(argv[index + 1], key)
      index += 1
    } else if (agentCommand && part === '--agent') {
      flags.agentId = need(argv[index + 1], 'agent')
      index += 1
    } else if (agentCommand && part === '--title') {
      flags.title = need(argv[index + 1], 'title')
      index += 1
    } else if (agentCommand && part === '--worktree') {
      flags.worktreeId = need(argv[index + 1], 'worktree')
      index += 1
    } else if (agentCommand && part === '--new-worktree') {
      flags.newWorktree = need(argv[index + 1], 'new-worktree')
      index += 1
    } else if (agentCommand && part === '--base-ref') {
      flags.baseRef = need(argv[index + 1], 'base-ref')
      index += 1
    } else if (agentCommand && part === '--foreground') {
      flags.foreground = true
    } else if (agentCommand && part === '--wait-timeout') {
      flags.waitTimeout = need(argv[index + 1], 'wait-timeout')
      index += 1
    } else if (workspaceCommand && ['--rank', '--regex', '--literal', '--files'].includes(part)) {
      flags.workspaceModes = [...(flags.workspaceModes ?? []), part.slice(2)]
    } else if (workspaceCommand && ['--include', '--exclude'].includes(part)) {
      const key = part === '--include' ? 'includes' : 'excludes'
      flags[key] = [...(flags[key] ?? []), need(argv[++index], part.slice(2))]
    } else if (panelMessagesCommand && part === '--include-tools') {
      flags.includeTools = true
    } else if (panelMessagesCommand && ['--chat', '--limit', '--cursor'].includes(part)) {
      flags[part === '--chat' ? 'chatId' : part.slice(2) as 'limit' | 'cursor'] = need(argv[++index], part.slice(2))
    } else if (workspaceCommand && ['--limit', '--cursor', '--section'].includes(part)) {
      flags[part.slice(2) as 'limit' | 'cursor' | 'section'] = need(argv[++index], part.slice(2))
    } else if (workspaceCommand && part === '--match-case') {
      flags.matchCase = true
    } else if (workspaceCommand && part === '--whole-word') {
      flags.wholeWord = true
    } else if (workspaceCommand && part === '--no-ignore') {
      flags.noIgnore = true
    } else if (browserSearchCommand && part === '--refresh') {
      flags.refresh = true
    } else if (browserSearchCommand && part === '--limit') {
      flags.limit = need(argv[++index], 'limit')
    } else if (searchCommand && part === '--provider') {
      flags.provider = need(argv[index + 1], 'provider')
      index += 1
    } else if (searchCommand && part === '--markdown') {
      flags.markdown = true
    } else if (searchCommand && part === '--limit') {
      flags.limit = need(argv[index + 1], 'limit')
      index += 1
    } else if ((panelClaimCommand || panelCreateCommand || browserCreateCommand || terminalSpawnCommand) && part === '--name') {
      flags.name = need(argv[index + 1], 'name')
      index += 1
    } else if (browserCreateCommand && part === '--no-claim') {
      flags.noClaim = true
    } else if ((browserCreateCommand || browserPanelCreate) && part === '--size') {
      if (flags.browserSize !== undefined) throw new UsageError(cliText('errors.usage.duplicateOption', { option: '--size' }))
      flags.browserSize = need(argv[++index], 'size')
    } else if (terminalSpawnCommand && part === '--agent-name') {
      flags.agentName = need(argv[index + 1], 'agent-name')
      index += 1
    } else if ((actorCapabilitiesCommand || panelForceReleaseCommand) && part === '--actor') {
      flags.actor = need(argv[index + 1], 'actor')
      index += 1
    } else if (destructiveCommand && part === '--force') {
      flags.force = true
    } else if (lockCommand && ['--count', '--wait', '--held-by', '--for', '--holder'].includes(part)) {
      const keys = { '--count': 'count', '--wait': 'wait', '--held-by': 'heldBy', '--for': 'resource', '--holder': 'holder' } as const
      flags[keys[part as keyof typeof keys]] = need(argv[index + 1], part.slice(2))
      index += 1
    } else if (askCommand && (part === '--narrative' || part === '--card')) {
      flags[part === '--narrative' ? 'narrative' : 'card'] = need(argv[index + 1], part.slice(2))
      index += 1
    } else if (askCommand && part === '--choice') {
      flags.choices = [...(flags.choices ?? []), need(argv[index + 1], 'choice')]
      index += 1
    } else if (askCommand && part === '--multi') {
      flags.multi = true
    } else if (askCommand && part === '--reason') {
      flags.reason = need(argv[index + 1], 'reason')
      index += 1
    } else if (askCommand && part === '--irreversible') {
      flags.irreversible = true
    } else if (askCommand && part === '--timeout') {
      flags.timeout = need(argv[index + 1], 'timeout')
      index += 1
    } else if (askCommand && part === '--on-timeout') {
      flags.onTimeout = need(argv[index + 1], 'on-timeout')
      index += 1
    } else {
      positionals.push(part)
    }
  }
  return { positionals, flags }
}

function codingAgentRequest(args: string[], flags: Flags): Request {
  const command = needCommand(args[0], 'coding-agent')
  const rest = args.slice(1)
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: `coding-agent ${command}` }))
  const hasCreateOptions = Boolean(
    flags.agentId || flags.title || flags.worktreeId || flags.newWorktree || flags.baseRef || flags.foreground,
  )
  if (command !== 'create' && hasCreateOptions) {
    throw new UsageError(cliText('errors.usage.createOptionsInvalid', { subcommand: command }))
  }
  if (command !== 'wait' && flags.waitTimeout) {
    throw new UsageError(cliText('errors.usage.waitTimeoutOnlyForWait'))
  }

  if (command === 'list') {
    exact(rest, 0)
    return { method: 'cate.codingAgent.list', args: {} }
  }
  if (command === 'create') {
    const prompt = need(rest.join(' '), 'prompt')
    if (flags.worktreeId && flags.newWorktree) {
      throw new UsageError(cliText('errors.usage.worktreeConflict'))
    }
    if (flags.baseRef && !flags.newWorktree) {
      throw new UsageError(cliText('errors.usage.baseRefNeedsNewWorktree'))
    }
    return {
      method: 'cate.codingAgent.create',
      args: {
        prompt,
        ...(flags.agentId ? { agentId: flags.agentId } : {}),
        ...(flags.title ? { title: flags.title } : {}),
        ...(flags.worktreeId ? { worktreeId: flags.worktreeId } : {}),
        ...(flags.newWorktree ? { newWorktree: flags.newWorktree } : {}),
        ...(flags.baseRef ? { baseRef: flags.baseRef } : {}),
        ...(flags.foreground ? { background: false } : {}),
      },
    }
  }
  if (command === 'wait') {
    const runIds = rest.map((runId) => need(runId, 'runId'))
    const timeoutMs = flags.waitTimeout === undefined
      ? undefined
      : positiveInt(flags.waitTimeout, 'wait-timeout')
    if (timeoutMs !== undefined && (timeoutMs < 5_000 || timeoutMs > 60_000)) {
      throw new UsageError(cliText('errors.usage.waitTimeoutRange'))
    }
    return {
      method: 'cate.codingAgent.wait',
      args: {
        ...(runIds.length > 0 ? { runIds } : {}),
        ...(timeoutMs !== undefined ? { timeoutSeconds: timeoutMs / 1_000 } : {}),
      },
      resolveAgentRuns: runIds.length > 0,
    }
  }
  if (command === 'send') {
    const runId = need(rest[0], 'runId')
    const prompt = need(rest.slice(1).join(' '), 'prompt')
    return {
      method: 'cate.codingAgent.send',
      args: { runId, prompt },
      resolveAgentRuns: true,
    }
  }
  if (
    command === 'inspect' || command === 'review' || command === 'apply'
    || command === 'keep' || command === 'discard' || command === 'stop'
  ) {
    return {
      method: `cate.codingAgent.${command}`,
      args: { runId: need(exact(rest, 1)[0], 'runId') },
      resolveAgentRuns: true,
    }
  }
  throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'coding-agent', name: command }))
}

function actorRequest(args: string[], flags: Flags): Request {
  const command = needCommand(args[0], 'agent')
  const rest = args.slice(1)
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: `agent ${command}` }))
  if (command === 'spawn') {
    exact(rest, 0)
    const role = need(flags.role, 'role')
    const goal = need(flags.goal, 'goal').trim()
    if (!goal || [...goal].length > 110) throw new UsageError(cliText('errors.usage.goalLength'))
    if (!flags.task && !flags.cards?.length && !flags.board) throw new UsageError(cliText('errors.usage.spawnNeedsWork'))
    if (flags.board && (flags.task || flags.cards?.length)) throw new UsageError(cliText('errors.usage.boardAlone'))
    if (flags.grants?.some(grant => grant !== 'spawn')) throw new UsageError(cliText('errors.usage.unknownGrant'))
    if (flags.host && !['pi', 'terminal'].includes(flags.host)) throw new UsageError(cliText('errors.usage.hostChoice'))
    if (flags.lifetime && !['one-shot', 'persistent'].includes(flags.lifetime)) throw new UsageError(cliText('errors.usage.lifetimeChoice'))
    return { method: 'cate.agent.spawn', args: {
      role, goal,
      ...Object.fromEntries(['persona', 'task', 'board', 'model', 'name', 'host', 'lifetime', 'narrative'].filter(key => flags[key as keyof Flags] !== undefined).map(key => [key, flags[key as keyof Flags]])),
      ...(flags.cards ? { cardIds: flags.cards } : {}),
      ...(flags.grants ? { grants: flags.grants } : {}),
      ...(flags.tools !== undefined ? { tools: flags.tools.split(',').map(tool => tool.trim()).filter(Boolean) } : {}),
    } }
  }
  if (command === 'wait') {
    const timeoutSeconds = flags.timeout === undefined ? 60 : positiveInt(flags.timeout, 'timeout')
    if (timeoutSeconds > 60) throw new UsageError(cliText('errors.usage.timeoutMax'))
    return { method: 'cate.agent.wait', args: { actorId: need(exact(rest, 1)[0], 'actor'), timeoutSeconds }, resolveActor: true }
  }
  if (command === 'return') {
    exact(rest, 0)
    if (!['done', 'incomplete', 'escalate', 'handoff', 'failed'].includes(flags.outcome ?? '')) throw new UsageError(cliText('errors.usage.outcomeChoice'))
    const summary = flags.summary ?? ''
    return { method: 'cate.agent.return', args: { outcome: flags.outcome, summary, ...(flags.narrative ? { narrative: flags.narrative } : {}), ...(flags.deliverables ? { deliverables: flags.deliverables } : {}) } }
  }
  if (command === 'list') {
    if (rest.some(arg => arg !== '--tree' && arg !== '--all')) throw new UsageError(cliText('errors.usage.unexpectedArgument', { value: String(rest.find(arg => arg !== '--tree' && arg !== '--all')) }))
    return { method: 'cate.actor.list', args: { ...(rest.includes('--tree') ? { tree: true } : {}), ...(rest.includes('--all') ? { all: true } : {}) } }
  }
  if (command === 'overview') {
    if (rest.length > 1) throw new UsageError(cliText('errors.usage.overviewOneActor'))
    return { method: 'cate.agent.overview', args: rest.length ? { actor: rest[0] } : {} }
  }
  if (command === 'whoami') {
    exact(rest, 0)
    return { method: `cate.actor.${command}`, args: {} }
  }
  if (command === 'capabilities') {
    exact(rest, 0)
    return {
      method: 'cate.actor.capabilities',
      args: flags.actor ? { actorId: flags.actor } : {},
      resolveActor: Boolean(flags.actor),
    }
  }
  if (command === 'status' || command === 'history') {
    return {
      method: `cate.actor.${command}`,
      args: { actorId: need(exact(rest, 1)[0], 'actor') },
      resolveActor: true,
    }
  }
  if (command === 'name') {
    return {
      method: 'cate.actor.name',
      args: { displayName: need(rest.join(' ').trim(), 'label') },
    }
  }
  if (command === 'rename') {
    const [actorId, displayName] = exact(rest, 2)
    return {
      method: 'cate.actor.rename',
      args: { actorId: need(actorId, 'id-or-name'), displayName: need(displayName, 'label') },
      resolveActor: true,
    }
  }
  if (command === 'terminate') {
    return {
      method: 'cate.agent.terminate',
      args: {
        actorId: need(exact(rest, 1)[0], 'actor'),
        ...(flags.team ? { cascade: true } : {}),
        ...(flags.closePanel ? { closePanel: true } : {}),
        ...(flags.reason ? { reason: flags.reason } : {}),
        ...(flags.force ? { force: true } : {}),
      },
    }
  }
  throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'agent', name: command }))
}

function withPanel(
  request: Request,
  panel: string | undefined,
  kind: 'browser' | 'terminal',
): Request {
  if (!panel) return request
  request.args.panelId = panel
  request.resolvePanel = kind
  return request
}

function parseBrowserSize(flag: string): { width: number; height: number } {
  const parts = /^(\d+)[xX](\d+)$/.exec(flag)
  const size = { width: Number(parts?.[1]), height: Number(parts?.[2]) }
  if (!isBrowserPanelSize(size)) {
    throw new UsageError(cliText('errors.usage.browserSize', PANEL_DEFINITIONS.browser.minimumSize))
  }
  return size
}

function browserRequest(args: string[], flags: Flags): Request {
  const command = needCommand(args[0], 'browser')
  const rest = args.slice(1)

  if (command === 'search') {
    const query = need(rest.join(' ').trim(), 'query')
    const limit = flags.limit === undefined ? 5 : positiveInt(flags.limit, 'limit')
    if (limit > 20) throw new UsageError(cliText('errors.usage.searchLimit'))
    return withPanel({ method: 'cate.browser.search', args: { query, ...(flags.limit === undefined ? {} : { limit }), ...(flags.refresh ? { refresh: true } : {}) } }, flags.panel, 'browser')
  }

  if (command === 'close') {
    exact(rest, 0)
    return withPanel(
      {
        method: 'cate.panel.close',
        args: { panelType: 'browser', ...(flags.force ? { force: true } : {}), ...(flags.ifUnshared ? { ifUnshared: true } : {}) },
      },
      flags.panel,
      'browser',
    )
  }

  if (command === 'open' || command === 'navigate' || command === 'new-panel') {
    const url = need(exact(rest, 1)[0], 'url')
    const createsPanel = command === 'new-panel' || (command === 'open' && !flags.panel)
    if (createsPanel) {
      if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'browser new-panel' }))
      return {
        method: 'cate.browser.open',
        args: {
          url,
          newPanel: true,
          ...(flags.name ? { name: flags.name } : {}),
          ...(flags.noClaim ? { noClaim: true } : {}),
          ...(flags.browserSize !== undefined ? { size: parseBrowserSize(flags.browserSize) } : {}),
        },
      }
    }
    if (flags.name || flags.noClaim) throw new UsageError(cliText('errors.usage.newPanelOptions'))
    if (flags.browserSize !== undefined) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--size', target: 'browser open --panel' }))
    return withPanel({
      method: 'cate.browser.open',
      args: { url, ...(command === 'open' ? { newTab: true } : {}) },
    }, flags.panel, 'browser')
  }

  if (command === 'tabs') {
    exact(rest, 0)
    return withPanel({ method: 'cate.browser.tabs', args: {} }, flags.panel, 'browser')
  }
  if (command === 'new-tab') {
    if (rest.length > 1) throw new UsageError(cliText('errors.usage.unexpectedArgument', { value: rest[1] }))
    return withPanel({
      method: 'cate.browser.tabNew',
      args: rest[0] ? { url: rest[0] } : {},
    }, flags.panel, 'browser')
  }
  if (command === 'select-tab' || command === 'close-tab') {
    const tabId = need(exact(rest, 1)[0], 'tabId')
    return withPanel({
      method: command === 'select-tab' ? 'cate.browser.tabSelect' : 'cate.browser.tabClose',
      args: { tabId },
    }, flags.panel, 'browser')
  }
  if (command === 'viewport') {
    const preset = rest[0]
    let viewport: Record<string, unknown>
    if (preset === 'compact') {
      exact(rest, 1)
      viewport = { preset }
    } else if (preset === 'desktop' || preset === 'mobile') {
      exact(rest, 1)
      viewport = preset === 'desktop'
        ? { preset, width: 1280, height: 800 }
        : { preset, width: 390, height: 844 }
    } else {
      exact(rest, 2)
      viewport = {
        preset: 'custom',
        width: positiveInt(rest[0], 'width'),
        height: positiveInt(rest[1], 'height'),
      }
    }
    return withPanel({ method: 'cate.browser.viewport', args: viewport }, flags.panel, 'browser')
  }
  if (command === 'resize') {
    exact(rest, 2)
    return withPanel({
      method: 'cate.browser.resize',
      args: {
        width: positiveInt(rest[0], 'width'),
        height: positiveInt(rest[1], 'height'),
      },
    }, flags.panel, 'browser')
  }

  let native: string[]
  try {
    native = validateAgentBrowserCommand(args)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : cliText('errors.usage.browserCommandInvalid'))
  }
  // Envelope by tier, not by read-only-ness. Navigate verbs (back / forward /
  // reload) are not read-only, but routing them through the acting envelope
  // would resolve them to Control and make them fail whenever Control is off —
  // which is the posture REQ-024 requires to work. The read envelope's argv
  // inspection classifies them as Navigate; it still forces Control for acting
  // verbs, so nothing can be smuggled through it.
  return withPanel({
    method: agentBrowserCommandAccess(native) === 'Control'
      ? 'cate.browser.command'
      : 'cate.browser.readCommand',
    args: { command: native },
  }, flags.panel, 'browser')
}

/** `cate search <query...> [--provider <name>] [--limit <n>]` (REQ-008).
 *  A new top-level group: search never touches a panel, so it takes no --panel
 *  and cannot open anything (REQ-009). */
function searchRequest(args: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'search' }))
  // Unquoted multi-word queries work, matching `cate coding-agent create <prompt...>`.
  const query = need(args.join(' ').trim(), 'query')
  return {
    method: 'cate.search.query',
    args: {
      query,
      ...(flags.provider ? { provider: flags.provider } : {}),
      ...(flags.limit === undefined ? {} : { limit: positiveInt(flags.limit, 'limit') }),
      // Absent unless asked for, so the default request is byte-identical to
      // what shipped before REQ-033.
      ...(flags.markdown ? { markdown: true } : {}),
    },
  }
}

function askRequest(args: string[], flags: Flags): Request {
  const question = need(exact(args, 1)[0], 'question')
  const choices = flags.choices ?? []
  if (choices.length > 20) throw new UsageError(cliText('errors.usage.tooManyChoices'))
  const reasons: Record<string, string> = {
    authorize: 'authorize',
    goal: 'disambiguate-goal',
    input: 'disambiguate-input',
    acquire: 'acquire',
  }
  const reasonFlag = flags.reason ?? 'input'
  const reason = reasons[reasonFlag]
  if (!reason) throw new UsageError(cliText('errors.usage.unknownReason', { reason: reasonFlag }))
  if (reason === 'acquire' && !flags.panel) throw new UsageError(cliText('errors.usage.acquireNeedsPanel'))
  if ((flags.timeout === undefined) !== (flags.onTimeout === undefined)) {
    throw new UsageError(cliText('errors.usage.timeoutPair'))
  }
  const timeoutSeconds = flags.timeout === undefined ? undefined : positiveInt(flags.timeout, 'timeout')
  if (flags.onTimeout !== undefined && !['proceed', 'abandon', 'escalate'].includes(flags.onTimeout)) {
    throw new UsageError(cliText('errors.usage.invalidValue', { name: 'on-timeout', value: flags.onTimeout }))
  }
  return {
    method: 'cate.ask.create',
    args: {
      questions: [{
        text: question,
        ...(choices.length > 0 ? { choices } : {}),
        ...(flags.multi ? { multi: true } : {}),
      }],
      reason,
      ...(flags.narrative !== undefined ? { narrative: flags.narrative } : {}),
      ...(flags.card !== undefined ? { cardId: flags.card } : {}),
      ...(flags.panel ? { panelId: flags.panel } : {}),
      ...(flags.irreversible ? { irreversible: true } : {}),
      ...(timeoutSeconds !== undefined ? { timeoutSeconds, onTimeout: flags.onTimeout } : {}),
    },
  }
}

function notifyRequest(args: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'notify' }))
  return {
    method: 'cate.notify',
    args: { message: need(exact(args, 1)[0], 'message') },
  }
}

function lockRequest(args: string[], flags: Flags): Request {
  const command = needCommand(args[0], 'lock')
  const rest = args.slice(1)
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'lock' }))
  if (command === 'acquire') return { method: 'cate.lock.acquire', args: {
    resource: need(exact(rest, 1)[0], 'resource'),
    ...(flags.count === undefined ? {} : { count: positiveInt(flags.count, 'count') }),
    ...(flags.wait === undefined ? {} : { waitSeconds: positiveInt(flags.wait, 'wait') }),
  } }
  if (command === 'release') return { method: 'cate.lock.release', args: { lockId: need(exact(rest, 1)[0], 'lock-id') } }
  if (command === 'list') { exact(rest, 0); return { method: 'cate.lock.list', args: {
    ...(flags.heldBy === undefined ? {} : { holder: flags.heldBy }),
    ...(flags.resource === undefined ? {} : { resource: flags.resource }),
  } } }
  if (command === 'force-release') return { method: 'cate.lock.forceRelease', args: {
    resource: need(exact(rest, 1)[0], 'resource'), ...(flags.holder === undefined ? {} : { holder: flags.holder }),
  } }
  throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'lock', name: command }))
}

function commentIndex(value: string): number {
  const index = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(index)) throw new UsageError(cliText('errors.usage.commentIndex'))
  return index
}

function validateMoveArgs(args: Record<string, unknown>, singular: string, plural: string, destination: string) {
  if ((args[singular] !== undefined) === (args[plural] !== undefined)) throw new UsageError(cliText('errors.usage.moveExactlyOne', { singular, plural }))
  if (args[destination] === undefined && args.position === undefined && args.after === undefined) throw new UsageError(cliText('errors.usage.moveDestination'))
  if (args.after !== undefined && args.position !== undefined) throw new UsageError(cliText('errors.usage.afterOrPosition'))
  if (args[plural] !== undefined && (args.after !== undefined || args.ifVersion !== undefined)) throw new UsageError(cliText('errors.usage.groupMove'))
  if (args[singular] !== undefined && args.ifVersions !== undefined) throw new UsageError(cliText('errors.usage.singleMove'))
}

function mapRequest(raw: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'map' }))
  const command = needCommand(raw[0], 'map')
  const operation = ({ 'archive-map': 'archiveMap', 'delete-map': 'deleteMap' } as Record<string, string>)[command] ?? command
  const definition = (MAP_COMMANDS as Record<string, { fields: string[]; options: string[]; required?: string[] }>)[operation]
  if (!definition) throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'map', name: command }))
  const args: Record<string, unknown> = {}; const positionals: string[] = []
  for (let index = 1; index < raw.length; index++) {
    const part = raw[index]
    if (!part.startsWith('--')) { positionals.push(part); continue }
    const option = part.slice(2)
    if (!definition.options.includes(option) && option !== 'map') throw new UsageError(cliText('errors.usage.unknownOption', { group: 'map', subcommand: command, option: part }))
    const key = option === 'if-version' ? 'ifVersion' : option === 'if-versions' ? 'ifVersions' : option
    if (key in args) throw new UsageError(cliText('errors.usage.duplicateOption', { option: part }))
    if (['archived', 'unarchive'].includes(option)) { args[key] = true; continue }
    if (option === 'ids') {
      const refs: string[] = []
      while (index + 1 < raw.length && !raw[index + 1].startsWith('--')) refs.push(need(raw[++index], 'node reference'))
      if (!refs.length) throw new UsageError(cliText('errors.usage.idsNeedRefs'))
      args.ids = refs; continue
    }
    const value = raw[++index]
    if (value === undefined || value.startsWith('--')) throw new UsageError(cliText('errors.usage.missing', { name: option }))
    if (option === 'if-versions') {
      try { args[key] = JSON.parse(value) } catch { throw new UsageError(cliText('errors.usage.ifVersionsObject')) }
      const versions = args[key]
      if (!versions || typeof versions !== 'object' || Array.isArray(versions) || Object.entries(versions).some(([id, version]) => !id.trim() || typeof version !== 'string' || !version.trim())) throw new UsageError(cliText('errors.usage.ifVersionsObject'))
      continue
    }
    args[key] = option === 'position' ? (['top', 'bottom'].includes(value) ? value : positiveInt(value, option)) : option === 'index' ? commentIndex(value) : ['depth', 'limit'].includes(option) ? positiveInt(value, option) : option === 'after' && value === 'null' ? null : value
  }
  const fields = operation === 'move' && args.ids !== undefined ? [] : definition.fields
  exact(positionals, fields.length)
  fields.forEach((key, index) => {
    if (key in args) throw new UsageError(cliText('errors.usage.duplicateArgument', { name: key }))
    args[key] = need(positionals[index], key)
  })
  for (const key of definition.required ?? []) if (!(key in args)) throw new UsageError(cliText('errors.usage.required', { name: key }))
  if (args.visibility !== undefined && !['private', 'workspace'].includes(String(args.visibility))) throw new UsageError(cliText('errors.usage.visibilityChoice'))
  if (args.format !== undefined && !['outline', 'json', 'markdown'].includes(String(args.format))) throw new UsageError(cliText('errors.usage.formatChoice'))
  if (operation === 'move') validateMoveArgs(args, 'id', 'ids', 'parent')
  if (operation === 'apply' && args.ops !== '-') throw new UsageError(cliText('errors.usage.mapApplyStdin'))
  return { method: `cate.map.${operation}`, args }
}

/** `cate artifact <op>`: table-driven from ARTIFACT_COMMANDS, like maps. */
function artifactRequest(raw: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'artifact' }))
  const operation = needCommand(raw[0], 'artifact')
  const definition = (ARTIFACT_COMMANDS as Record<string, { fields: string[]; optionalFields?: string[]; options: string[] }>)[operation]
  if (!definition || !Object.prototype.hasOwnProperty.call(ARTIFACT_COMMANDS, operation)) throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'artifact', name: operation }))
  const args: Record<string, unknown> = {}; const positionals: string[] = []
  for (let index = 1; index < raw.length; index++) {
    const part = raw[index]
    if (!part.startsWith('--')) { positionals.push(part); continue }
    const option = part.slice(2)
    if (!definition.options.includes(option)) throw new UsageError(cliText('errors.usage.unknownOption', { group: 'artifact', subcommand: operation, option: part }))
    if (option in args) throw new UsageError(cliText('errors.usage.duplicateOption', { option: part }))
    const value = raw[++index]
    if (value === undefined || value.startsWith('--')) throw new UsageError(cliText('errors.usage.missing', { name: option }))
    args[option] = (ARTIFACT_INTEGER_OPTIONS as readonly string[]).includes(option) ? positiveInt(value, option) : value
  }
  const optional = (definition.optionalFields ?? []).filter(key => !(key in args))
  if (positionals.length > definition.fields.length + optional.length) throw new UsageError(cliText('errors.usage.unexpectedArgument', { value: positionals[definition.fields.length + optional.length] }))
  definition.fields.forEach((key, index) => { args[key] = need(positionals[index], key) })
  optional.forEach((key, index) => { const value = positionals[definition.fields.length + index]; if (value !== undefined) args[key] = value })
  for (const key of definition.optionalFields ?? []) if (!(key in args) || !String(args[key]).trim()) throw new UsageError(cliText('errors.usage.missing', { name: key }))
  if (operation === 'create' && !String(args.label).trim()) throw new UsageError(cliText('errors.usage.missing', { name: 'label' }))
  if (args.kind !== undefined && !(ARTIFACT_KINDS as readonly string[]).includes(String(args.kind))) throw new UsageError(cliText('errors.usage.kindChoice'))
  if (args.folder !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(args.folder))) throw new UsageError(cliText('errors.usage.folderName'))
  return { method: `cate.artifact.${operation}`, args }
}

/** `--set color=pink` → ['color', 'pink']. The value stays text: the host reads
 *  it by the field's declared type. */
function fieldValue(option: string, value: string): [string, string] {
  const at = value.indexOf('=')
  const field = at < 0 ? '' : value.slice(0, at).trim()
  if (!field || /\s/.test(field)) throw new UsageError(option === 'setting' ? cliText('errors.usage.settingValue', { option, value }) : cliText('errors.usage.fieldValue', { option, value }))
  return [field, value.slice(at + 1)]
}

/** `cate data <command>` and `cate extension <command>`: one parser, driven by
 *  DATA_COMMANDS and EXTENSION_COMMANDS. A `-` (stdin) is left in place for
 *  run() to fill in. */
function commandTableRequest(family: 'data' | 'extension', table: Record<string, CommandDefinition>, raw: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: family }))
  const command = needCommand(raw[0], family)
  // Deleting an item and removing an extension are the user's alone: the host says so (`human-only`,
  // with what to do instead), which tells an agent more than "unknown command" would.
  if (family === 'data' ? isItemDeleteSpelling(command) : EXTENSION_REMOVE_SPELLINGS.includes(command)) return { method: `cate.${family}.${command}`, args: {} }
  if (!Object.prototype.hasOwnProperty.call(table, command)) throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: family, name: command }))
  const definition = table[command]
  const args: Record<string, unknown> = {}; const positionals: string[] = []
  const set: Record<string, string> = {}; const settings: Record<string, string> = {}
  const unset: string[] = []; const where: string[] = []
  let setFromStdin = false
  for (let index = 1; index < raw.length; index++) {
    const part = raw[index]
    if (!part.startsWith('--')) { positionals.push(part); continue }
    const option = part.slice(2)
    const kind = Object.prototype.hasOwnProperty.call(definition.options, option) ? definition.options[option] : undefined
    if (!kind) throw new UsageError(cliText('errors.usage.unknownOption', { group: family, subcommand: command, option: part }))
    const repeatable = kind === 'set' || kind === 'unset' || kind === 'where' || kind === 'setting'
    if (!repeatable && option in args) throw new UsageError(cliText('errors.usage.duplicateOption', { option: part }))
    if (kind === 'flag') { args[option] = true; continue }
    const value = raw[++index]
    // A record's text may start with anything; every other value that looks like an option is a slip.
    if (value === undefined || (kind !== 'body' && value.startsWith('--'))) throw new UsageError(cliText('errors.usage.missing', { name: option }))
    if (kind === 'object') args[option] = jsonObject(value)
    else if (kind === 'int') args[option] = positiveInt(value, option)
    else if (kind === 'text' || kind === 'body') args[option] = value
    else if (kind === 'unset') {
      if (!value.trim()) throw new UsageError(cliText('errors.usage.missing', { name: 'unset' }))
      unset.push(value.trim())
    } else if (kind === 'where') {
      if (!parseWhere(value)) throw new UsageError(cliText('errors.usage.whereShape', { value }))
      where.push(value)
    } else if (kind === 'set' && value === '-') {
      if (setFromStdin) throw new UsageError(cliText('errors.usage.duplicateOption', { option: '--set -' }))
      setFromStdin = true
    } else {
      const [field, text] = fieldValue(option, value)
      const target = kind === 'set' ? set : settings
      if (Object.prototype.hasOwnProperty.call(target, field)) throw new UsageError(cliText('errors.usage.duplicateField', { option, field }))
      target[field] = text
    }
  }
  const optional = definition.optionalFields ?? []
  const most = definition.fields.length + optional.length
  if (positionals.length > most) throw new UsageError(cliText('errors.usage.unexpectedArgument', { value: positionals[most] }))
  definition.fields.forEach((key, index) => { args[key] = need(positionals[index]?.trim() ? positionals[index] : undefined, key) })
  optional.forEach((key, index) => {
    const value = positionals[definition.fields.length + index]
    if (value !== undefined) args[key] = need(value.trim() ? value : undefined, key)
  })
  for (const key of definition.required ?? []) if (typeof args[key] !== 'string' || !args[key].trim()) throw new UsageError(cliText('errors.usage.required', { name: key }))
  if (setFromStdin && Object.keys(set).length) throw new UsageError(cliText('errors.usage.setBothForms'))
  if (setFromStdin && args.body === '-') throw new UsageError(cliText('errors.usage.setBodyStdin'))
  if (setFromStdin) args.set = '-'
  else if (Object.keys(set).length) args.set = set
  if (Object.keys(settings).length) args.settings = settings
  // Values typed on a command line are text; the host reads them by declared type.
  if ((args.set && !setFromStdin) || args.settings) args.fromText = true
  if (unset.length) args.unset = unset
  if (where.length) args.where = where
  if (family === 'data' && command === 'records') {
    if (args.item !== undefined && args.extension !== undefined) throw new UsageError(cliText('errors.usage.recordsBoth'))
    if (args.item === undefined && (args.extension === undefined || args.kind === undefined)) throw new UsageError(cliText('errors.usage.recordsNone'))
  }
  if (family === 'data' && command === 'apply' && args.ops !== '-') throw new UsageError(cliText('errors.usage.dataApplyStdin'))
  return { method: `cate.${family}.${command}`, args }
}

/** Board flags are scoped here so native browser arguments remain untouched. */
function boardRequest(raw: string[], flags: Flags): Request {
  if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'board' }))
  const command = needCommand(raw[0], 'board')
  const columnCommand = command === 'column' ? needCommand(raw[1], 'column') : undefined
  const operation = columnCommand ? `column${columnCommand[0].toUpperCase()}${columnCommand.slice(1)}`
    : ({ 'set-blocked': 'setBlocked', 'archive-board': 'archiveBoard', 'delete-board': 'deleteBoard' } as Record<string, string>)[command] ?? command
  const definitions: Record<string, { fields: string[]; options?: string[] }> = {
    create: { fields: ['name'], options: ['columns', 'template', 'at', 'visibility', 'description', 'temporary'] },
    list: { fields: [], options: ['archived'] }, show: { fields: ['board'], options: ['column'] }, open: { fields: ['path'] },
    add: { fields: ['board', 'title'], options: ['column', 'assign', 'position', 'description'] },
    edit: { fields: ['card'], options: ['title', 'description'] },
    move: { fields: ['card', 'column'], options: ['cards', 'column', 'position'] }, reorder: { fields: ['card'], options: ['position'] },
    uncomment: { fields: ['card'], options: ['index', 'timestamp', 'author', 'text'] },
    assign: { fields: ['card', 'actor'] }, comment: { fields: ['card', 'text'] },
    link: { fields: ['card'], options: ['blocks', 'waits-for'] }, unlink: { fields: ['card'], options: ['blocks', 'waits-for'] },
    setBlocked: { fields: ['card', 'blockedOn'] }, archive: { fields: ['card'] }, restore: { fields: ['card'] }, delete: { fields: ['card'] },
    next: { fields: ['board'], options: ['column'] }, relocate: { fields: ['board', 'path'], options: ['visibility'] },
    invite: { fields: ['board', 'actor'] }, remove: { fields: ['board', 'actor'] }, join: { fields: ['board'], options: ['narrative'] },
    rename: { fields: ['board', 'name'] }, columnAdd: { fields: ['board', 'name'], options: ['after', 'wip', 'terminal'] },
    columnRename: { fields: ['board', 'column', 'name'] }, columnRemove: { fields: ['board', 'column'] }, columnReorder: { fields: ['board'], options: ['columns'] },
    settings: { fields: ['board'], options: ['stalled-after', 'long-running-after', 'visibility', 'unarchive', 'description'] },
    changes: { fields: ['board'], options: ['since', 'limit'] }, release: { fields: ['board'], options: ['note', 'role', 'model'] }, seen: { fields: ['board', 'id'] },
    archiveBoard: { fields: ['board'] }, deleteBoard: { fields: ['board'] },
  }
  const definition = definitions[operation]
  if (!definition) throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'board', name: columnCommand ? `${command} ${columnCommand}` : command }))
  const args: Record<string, unknown> = {}
  const positionals: string[] = []
  const rest = raw.slice(columnCommand ? 2 : 1)
  const names: Record<string, string> = { 'waits-for': 'waitsFor', 'stalled-after': 'stalledAfter', 'long-running-after': 'longRunningAfter' }
  let literal = false
  for (let index = 0; index < rest.length; index++) {
    const part = rest[index]
    if (part === '--' && !literal) { literal = true; continue }
    if (!part.startsWith('--') || literal) { positionals.push(part); continue }
    const option = part.slice(2)
    if (!definition.options?.includes(option)) throw new UsageError(cliText('errors.usage.unknownOption', { group: 'board', subcommand: command, option: part }))
    const key = names[option] ?? option
    if (key in args) throw new UsageError(cliText('errors.usage.duplicateOption', { option: part }))
    if (['archived', 'terminal', 'unarchive', 'temporary'].includes(option)) { args[key] = true; continue }
    if (option === 'cards') {
      const refs: string[] = []
      while (index + 1 < rest.length && !rest[index + 1].startsWith('--')) refs.push(need(rest[++index], 'card reference'))
      if (!refs.length) throw new UsageError(cliText('errors.usage.cardsNeedRefs'))
      args.cards = refs; continue
    }
    const value = rest[++index]
    if (value === undefined || value.startsWith('--')) throw new UsageError(cliText('errors.usage.missing', { name: option }))
    if (option === 'index') args[key] = commentIndex(value)
    else if (['wip', 'stalled-after', 'long-running-after'].includes(option)) args[key] = positiveInt(value, option)
    else if (option === 'position') args[key] = ['top', 'bottom'].includes(value) ? value : positiveInt(value, option)
    else if (option === 'columns') {
      const values = value.split(',').map(item => item.trim())
      if (option === 'columns' && values.some(item => !item)) throw new UsageError(cliText('errors.usage.emptyColumnName'))
      args[key] = values.filter(Boolean)
    } else args[key] = value
  }
  const fields = operation === 'move' ? args.cards !== undefined ? [] : positionals.length === 2 ? ['card', 'column'] : ['card'] : definition.fields
  exact(positionals, fields.length)
  fields.forEach((key, index) => { if (key in args) throw new UsageError(cliText('errors.usage.duplicateArgument', { name: key })); args[key] = need(positionals[index], key) })
  if (operation === 'move') validateMoveArgs(args, 'card', 'cards', 'column')
  if (args.columns !== undefined && args.template !== undefined) throw new UsageError(cliText('errors.usage.columnsOrTemplate'))
  if (args.visibility !== undefined && !['private', 'workspace'].includes(String(args.visibility))) throw new UsageError(cliText('errors.usage.visibilityChoice'))
  if (operation === 'uncomment' && (args.index === undefined || args.timestamp === undefined)) throw new UsageError(cliText('errors.usage.uncommentRequired'))
  if (operation === 'columnReorder' && args.columns === undefined) throw new UsageError(cliText('errors.usage.required', { name: 'columns' }))
  if (operation === 'reorder' && args.position === undefined) throw new UsageError(cliText('errors.usage.required', { name: 'position' }))
  if (['link', 'unlink'].includes(operation) && (args.blocks !== undefined) === (args.waitsFor !== undefined)) throw new UsageError(cliText('errors.usage.blocksOrWaitsFor'))
  if (operation === 'assign' && args.actor === 'none') args.actor = null
  if (operation === 'setBlocked' && args.blockedOn === 'none') args.blockedOn = null
  return { method: `cate.board.${operation}`, args }
}

// --- cate pptx (PPTX Presentations REQ-004 AC5) ---------------------------------

export const PPTX_USAGE = cliText('help.pptx')

function pptxUsageError(message: string): UsageError {
  return new UsageError(cliText('errors.usage.withHelp', { message, help: PPTX_USAGE }))
}

export function pptxRequest(raw: string[], flags: Flags, readText: (path: string) => string = path => readFileSync(path, 'utf8')): Request {
  const verb = raw[0]
  if (!verb) throw pptxUsageError(cliText('errors.usage.missingCommand', { group: 'pptx' }))
  if (flags.panel) throw pptxUsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'pptx' }))
  const values: Record<string, string> = {}
  const slides: number[] = []
  const switches = new Set<string>()
  const positionals: string[] = []
  const valueOptions: Record<string, string[]> = { outline: ['cursor'], run: ['from'], render: ['slide', 'out'], pdf: ['out'] }
  const switchOptions: Record<string, string[]> = { outline: [], run: ['keep-slides'], render: [], pdf: ['hidden', 'no-open'] }
  if (!valueOptions[verb]) throw pptxUsageError(cliText('errors.usage.unknownSubcommand', { group: 'pptx', name: verb }))
  for (let index = 1; index < raw.length; index++) {
    const part = raw[index]!
    if (!part.startsWith('--')) { positionals.push(part); continue }
    const option = part.slice(2)
    if (switchOptions[verb]!.includes(option)) { switches.add(option); continue }
    if (!valueOptions[verb]!.includes(option)) throw pptxUsageError(cliText('errors.usage.notValidFor', { option: `--${option}`, target: `pptx ${verb}` }))
    const value = raw[++index]
    if (value === undefined || value.startsWith('--')) throw pptxUsageError(cliText('errors.usage.missing', { name: option }))
    if (option === 'slide') {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 1) throw pptxUsageError(cliText('errors.usage.slideNumber', { value }))
      slides.push(n)
      continue
    }
    if (values[option] !== undefined) throw pptxUsageError(cliText('errors.usage.duplicateOption', { option: part }))
    values[option] = value
  }
  const path = positionals[0]
  if (!path) throw pptxUsageError(cliText('errors.usage.missing', { name: 'deck' }))
  const expect = (count: number) => { if (positionals.length > count) throw pptxUsageError(cliText('errors.usage.unexpectedArgument', { value: positionals[count] })) }
  switch (verb) {
    case 'outline':
      expect(1)
      return { method: 'cate.pptx.outline', args: { path, ...(values.cursor ? { cursor: values.cursor } : {}) } }
    case 'run': {
      const scriptFile = positionals[1]
      if (!scriptFile) throw pptxUsageError(cliText('errors.usage.missing', { name: 'script.ts' }))
      expect(2)
      let script: string
      try { script = readText(scriptFile) } catch (error) { throw pptxUsageError(cliText('errors.usage.cannotRead', { file: scriptFile, message: error instanceof Error ? error.message : String(error) })) }
      return { method: 'cate.pptx.run', args: { path, script, ...(values.from ? { from: values.from } : {}), ...(switches.has('keep-slides') ? { keepSlides: true } : {}) } }
    }
    case 'render':
      expect(1)
      if (!slides.length) throw pptxUsageError(cliText('errors.usage.missingSlide'))
      return { method: 'cate.pptx.render', args: { path, slides, ...(values.out ? { out: values.out } : {}) } }
    default:
      expect(1)
      return { method: 'cate.pptx.pdf', args: { path, ...(values.out ? { out: values.out } : {}), ...(switches.has('hidden') ? { hidden: true } : {}), ...(switches.has('no-open') ? { open: false } : {}) } }
  }
}

// --- cate media (Video Support REQ-020) -----------------------------------------

export const MEDIA_USAGE = cliText('help.media')

const MEDIA_VALUE_OPTIONS = ['at', 'from', 'to', 'out', 'query', 'speaker', 'limit', 'cursor', 'transcript'] as const
type MediaOption = typeof MEDIA_VALUE_OPTIONS[number] | 'loop'

function mediaUsageError(message: string): UsageError {
  return new UsageError(cliText('errors.usage.withHelp', { message, help: MEDIA_USAGE }))
}

function mediaRequest(raw: string[], flags: Flags): Request {
  const verb = raw[0]
  if (!verb) throw mediaUsageError(cliText('errors.usage.missingCommand', { group: 'media' }))
  const options: Partial<Record<Exclude<MediaOption, 'at' | 'loop'>, string>> & { at?: string[]; loop?: boolean } = {}
  const positionals: string[] = []
  for (let index = 1; index < raw.length; index++) {
    const part = raw[index]
    if (!part.startsWith('--')) { positionals.push(part); continue }
    const option = part.slice(2) as MediaOption
    if (option === 'loop') { options.loop = true; continue }
    if (!(MEDIA_VALUE_OPTIONS as readonly string[]).includes(option)) throw mediaUsageError(cliText('errors.usage.unknownMediaOption', { option: part }))
    const value = raw[++index]
    if (value === undefined || value.startsWith('--')) throw mediaUsageError(cliText('errors.usage.missing', { name: option }))
    if (option === 'at') { options.at = [...(options.at ?? []), value]; continue }
    if (options[option] !== undefined) throw mediaUsageError(cliText('errors.usage.duplicateOption', { option: part }))
    options[option] = value
  }
  const allowed = (...names: MediaOption[]) => {
    for (const name of [...MEDIA_VALUE_OPTIONS, 'loop'] as MediaOption[]) {
      if (name === 'transcript' || names.includes(name)) continue
      if (name === 'at' ? options.at : options[name as keyof typeof options] !== undefined) throw mediaUsageError(cliText('errors.usage.notValidFor', { option: `--${name}`, target: `media ${verb}` }))
    }
  }
  const transcript = options.transcript ? { transcriptPath: options.transcript } : {}
  const noMore = (count: number) => {
    if (positionals.length > count) throw mediaUsageError(cliText('errors.usage.unexpectedArgument', { value: positionals[count] }))
  }
  /** `[<path>|--panel <id>]`: exactly one of them. */
  const target = (path: string | undefined): Request => {
    if (path && flags.panel) throw mediaUsageError(cliText('errors.usage.pathOrPanel'))
    if (!path && !flags.panel) throw mediaUsageError(cliText('errors.usage.missingPathOrPanel'))
    return path ? { method: '', args: { path } } : { method: '', args: { panelId: flags.panel }, resolvePanel: 'panel' }
  }
  const build = (method: string, base: Request, args: Record<string, unknown>): Request =>
    ({ ...base, method, args: { ...base.args, ...args, ...transcript } })

  switch (verb) {
    case 'open': {
      allowed('at')
      if (flags.panel) throw mediaUsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'media open' }))
      const path = positionals[0]
      if (!path) throw mediaUsageError(cliText('errors.usage.missing', { name: 'path' }))
      noMore(1)
      if ((options.at?.length ?? 0) > 1) throw mediaUsageError(cliText('errors.usage.oneAt'))
      return { method: 'cate.media.open', args: { path, ...(options.at ? { at: options.at[0] } : {}), ...transcript } }
    }
    case 'play':
    case 'pause': {
      noMore(1)
      if (verb === 'play' && (options.from !== undefined || options.to !== undefined)) {
        allowed('from', 'to', 'loop')
        if (options.from === undefined) throw mediaUsageError(cliText('errors.usage.missing', { name: 'from' }))
        if (options.to === undefined) throw mediaUsageError(cliText('errors.usage.missing', { name: 'to' }))
        return build('cate.media.playRange', target(positionals[0]), { from: options.from, to: options.to, ...(options.loop ? { loop: true } : {}) })
      }
      allowed()
      return build('cate.media.control', target(positionals[0]), { action: verb })
    }
    case 'seek':
    case 'speed': {
      allowed()
      const value = positionals[0]
      if (!value) throw mediaUsageError(cliText('errors.usage.missing', { name: verb === 'seek' ? 'time' : 'rate' }))
      noMore(2)
      return build('cate.media.control', target(positionals[1]), { action: verb, value: verb === 'speed' ? Number(value) : value })
    }
    case 'state': {
      allowed()
      noMore(1)
      return build('cate.media.state', target(positionals[0]), {})
    }
    case 'frame': {
      allowed('at', 'out')
      noMore(1)
      if (!options.at?.length) throw mediaUsageError(cliText('errors.usage.missingAt'))
      return build('cate.media.frame', target(positionals[0]), {
        at: options.at.length === 1 ? options.at[0] : options.at,
        ...(options.out ? { savePath: options.out } : {}),
      })
    }
    case 'transcript': {
      allowed('query', 'speaker', 'from', 'to', 'limit', 'cursor')
      noMore(1)
      if (options.cursor !== undefined && !/^\d+$/.test(options.cursor)) throw mediaUsageError(cliText('errors.usage.invalidValue', { name: 'cursor', value: options.cursor }))
      if ((options.from === undefined) !== (options.to === undefined)) throw mediaUsageError(cliText('errors.usage.fromToTogether'))
      let limit: number | undefined
      if (options.limit !== undefined) {
        limit = Number(options.limit)
        if (!Number.isInteger(limit) || limit <= 0) throw mediaUsageError(cliText('errors.usage.invalidValue', { name: 'limit', value: options.limit }))
      }
      return build('cate.media.transcript', target(positionals[0]), {
        ...(options.query ? { query: options.query } : {}),
        ...(options.speaker ? { speaker: options.speaker } : {}),
        ...(options.from !== undefined ? { from: options.from, to: options.to } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      })
    }
    default:
      throw mediaUsageError(cliText('errors.usage.unknownSubcommand', { group: 'media', name: verb }))
  }
}

interface MediaStateView {
  path?: string; open?: boolean; media?: string; timeLabel?: string; durationLabel?: string | null
  playing?: boolean; speed?: number; muted?: boolean; volume?: number
  range?: { from: number; to: number; loop: boolean } | null
  transcript?: { path: string } | null
}

/** One line per media state: `colors.mp4 · 0:04 / 0:06 · playing · 2×`. */
function renderMediaState(state: MediaStateView): string {
  const name = state.path ? state.path.split(/[\\/]/).pop() : 'media'
  if (state.open === false) return [name, state.durationLabel ?? 'duration unknown', 'not open', ...(state.transcript ? [`transcript ${state.transcript.path}`] : [])].join(' · ')
  return [
    name,
    `${state.timeLabel ?? '?'} / ${state.durationLabel ?? '?'}`,
    state.playing ? 'playing' : 'paused',
    ...(state.speed !== undefined && state.speed !== 1 ? [`${state.speed}×`] : []),
    ...(state.muted ? ['muted'] : []),
    ...(state.range ? [`range ${state.range.from}–${state.range.to}${state.range.loop ? ' (loop)' : ''}`] : []),
    ...(state.transcript ? [`transcript ${state.transcript.path}`] : []),
  ].join(' · ')
}

/** Human output for cate.media.* results; null when the shape is not known. */
function renderMedia(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const v = value as {
    state?: MediaStateView; open?: boolean; panelId?: string; created?: boolean; clamped?: boolean
    cues?: Array<{ start: number; speaker?: string; text: string; startLabel?: string }>; nextCursor?: string
    hits?: Array<{ startLabel: string; speakers: string[]; snippet: string; firstLine?: number }>
    transcriptPath?: string | null; candidates?: Array<{ path: string; reason: string }>
    frames?: Array<{ timeLabel: string; path: string }>; failed?: Array<{ requested: number; error: string }>
  }
  if (Array.isArray(v.frames)) {
    return [
      ...v.frames.map(frame => `[${frame.timeLabel}] ${frame.path}`),
      ...(v.failed ?? []).map(miss => `${miss.requested}s: ${miss.error}`),
    ].join('\n') || '(no frames)'
  }
  if (v.transcriptPath === null) {
    return ['no transcript found', ...(v.candidates ?? []).map(c => `  ${c.path.split(/[\\/]/).pop()}: ${c.reason}`)].join('\n')
  }
  if (Array.isArray(v.hits)) {
    return v.hits.map(hit => `[${hit.startLabel}] ${hit.speakers.length ? `${hit.speakers.join(', ')} · ` : ''}${hit.snippet.replace(/\s+/g, ' ').trim()}${hit.firstLine ? ` (line ${hit.firstLine})` : ''}`).join('\n') || '(no matches)'
  }
  if (Array.isArray(v.cues)) {
    const lines = v.cues.map(cue => `[${cue.startLabel ?? formatMediaTime(cue.start, 3600)}] ${cue.speaker ? `${cue.speaker}: ` : ''}${cue.text}`)
    if (v.nextCursor) lines.push(cliText('mediaResult.more', { cursor: v.nextCursor }))
    return lines.join('\n') || '(no cues)'
  }
  const state = v.state ?? (typeof v.open === 'boolean' ? v as MediaStateView : null)
  if (!state) return null
  const lines = [renderMediaState(state)]
  if (v.created) lines.push(cliText('mediaResult.openedPanel', { panelId: String(v.panelId) }))
  if (v.clamped) lines.push(cliText('mediaResult.clamped'))
  return lines.join('\n')
}

function jsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* Usage errors have one exit status. */ }
  throw new UsageError(cliText('errors.actionInputObject'))
}

/** `cooperate <group> …` names an extension when the group is no built-in command (REQ-043). */
function extensionGroup(group: string | undefined): group is string {
  return !!group && /^[a-z][a-z0-9-]*$/.test(group) && !(BUILTIN_COMMAND_NAMES as readonly string[]).includes(group)
}

function extensionActionTarget(parts: string[]): string | undefined {
  const [group, verb, extension, action] = parts
  if (group === 'extension') {
    if (verb === 'call' && extension && action) return `${extension}.${action}`
    if ((verb === 'undo' || verb === 'refresh') && extension) return `${extension}.${verb}`
    return undefined
  }
  if (verb && extensionGroup(group)) return `${group}.${verb}`
  return undefined
}

function extensionActionRequest(extension: string, action: string, rest: string[]): Request {
  const args: Record<string, unknown> = {extension, action}
  const fields: ActionFlags = Object.create(null)
  if (action === 'undo' && rest[0] && !rest[0].startsWith('--')) {
    args.input = {change: rest[0]}
    rest = rest.slice(1)
  }
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    if (flag === '--dry-run') { args.dryRun = true; continue }
    if (!flag.startsWith('--') || flag.length < 3) throw new UsageError(cliText('errors.actionUnexpectedArgument', { flag }))
    const key = flag.slice(2)
    if (!['--item','--wait','--input','--jsonl','--limit','--cursor'].includes(flag) && (rest[i+1] === undefined || rest[i+1].startsWith('--'))) {
      const positive = !key.startsWith('no-')
      ;(fields[positive ? key : key.slice(3)] ??= []).push(positive)
      continue
    }
    const value = rest[++i]
    if (value === undefined || value.startsWith('--')) throw new UsageError(cliText('errors.actionFlagValue', { flag }))
    if (flag === '--input' && value.startsWith('@')) args.inputFile = value.slice(1)
    else if (flag === '--input') args.input = jsonObject(value)
    else if (flag === '--item') args.item = value
    else if (flag === '--jsonl') args.jsonlFile = value
    else if (flag === '--cursor') args.cursor = value
    else if (flag === '--limit') {
      const limit = Number(value)
      if (!Number.isSafeInteger(limit) || limit < 1) throw new UsageError(cliText('errors.actionLimit'))
      args.limit = Math.min(limit, 200)
    }
    else if (flag === '--wait') {
      const ms = Number(value) * 1000
      if (!Number.isSafeInteger(ms) || ms < 0) throw new UsageError(cliText('errors.actionWait'))
      args.waitMs = ms
    } else (fields[flag.slice(2)] ??= []).push(value)
  }
  if (args.jsonlFile && (args.input || args.inputFile || Object.keys(fields).length)) throw new UsageError(cliText('errors.actionJsonlExclusive'))
  if (Object.keys(fields).length) {
    if (args.input || args.inputFile) throw new UsageError(cliText('errors.actionInputExclusive'))
    args.cliFlags = fields
  }
  return {method: 'cate.extension.call', args}
}

export function buildRequest(positionals: string[], flags: Flags): Request {
  const group = need(positionals[0], 'command')
  const args = positionals.slice(1)

  if (group === 'tool') {
    const [verb, ...rest] = args
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'tool' }))
    if (verb === 'list') {
      exact(rest, 0)
      return { method: 'cate.tools.list', args: {} }
    }
    if (verb === 'describe') return { method: 'cate.tools.describe', args: { tool: exact(rest, 1)[0] } }
    if (verb === 'call' || verb === 'call-many') {
      const [tool, action] = exact(rest, 2)
      if (verb === 'call-many') return { method: 'cate.tools.callMany', args: { tool, action, items: need(flags.toolJsonl, '--jsonl') } }
      const source = need(flags.toolJson, '--json')
      return { method: 'cate.tools.call', args: { tool, action, args: source === '-' ? source : toolJsonObject(source), script: true } }
    }
    throw new UsageError(cliText('errors.usage.unknownSubcommand', { group, name: needCommand(verb, group) }))
  }

  if (group === 'show') {
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'show' }))
    const [kind, id, subtarget] = args
    if (!kind || !['panel', 'board', 'map', 'extension', 'file', 'artifact', 'terminal', 'browser'].includes(kind)) throw new UsageError(cliText('errors.usage.showKind'))
    if (args.length > 3 || (['panel', 'artifact'].includes(kind) && subtarget)) throw new UsageError(cliText('errors.usage.showExtra'))
    // A time-shaped value (1:05, 0:05:03, 12.5) on a file is a time to show a
    // video or audio file at (Video Support REQ-030); a whole number is a line.
    const fileTarget = (value: string) => /[:.]/.test(value) ? { at: value } : { line: positiveInt(value, 'line') }
    return { method: 'cate.show', args: { kind, id: need(id, 'id or path'), ...(subtarget ? kind === 'file' ? fileTarget(subtarget) : { itemId: subtarget } : {}) } }
  }

  if (group === 'workspace') {
    const verb = needCommand(args[0], 'workspace')
    const rest = args.slice(1)
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'workspace' }))
    if (verb === 'search') {
      if ((flags.workspaceModes?.length ?? 0) > 1) throw new UsageError(cliText('errors.usage.workspaceModes'))
      if (flags.section) throw new UsageError(cliText('errors.usage.sectionOnlyRead'))
      const mode = flags.workspaceModes?.[0] ?? 'rank'
      if (flags.cursor !== undefined && !/^\d+$/.test(flags.cursor)) throw new UsageError(cliText('errors.usage.invalidCursor'))
      return { method: 'cate.workspace.search', args: {
        query: need(rest.join(' ').trim(), 'query'), mode: mode === 'files' ? 'filename' : mode,
        ...(flags.limit ? { limit: positiveInt(flags.limit, 'limit') } : {}),
        ...(flags.cursor !== undefined ? { cursor: flags.cursor } : {}),
        ...(flags.includes ? { includes: flags.includes } : {}), ...(flags.excludes ? { excludes: flags.excludes } : {}),
        ...(flags.matchCase ? { matchCase: true } : {}), ...(flags.wholeWord ? { wholeWord: true } : {}),
        ...(flags.noIgnore ? { respectIgnore: false } : {}),
      } }
    }
    if (flags.workspaceModes || flags.limit || flags.cursor || flags.includes || flags.excludes || flags.matchCase || flags.wholeWord || flags.noIgnore) throw new UsageError(cliText('errors.usage.searchOptionsOnlySearch'))
    if (verb === 'status') { exact(rest, 0); if (flags.section) throw new UsageError(cliText('errors.usage.sectionOnlyRead')); return { method: 'cate.workspace.status', args: {} } }
    if (verb === 'read' || verb === 'outline') {
      if (verb === 'outline' && flags.section) throw new UsageError(cliText('errors.usage.sectionOnlyRead'))
      return { method: `cate.workspace.${verb}`, args: { path: need(exact(rest, 1)[0], 'path'), ...(flags.section ? { section: flags.section } : {}) } }
    }
    throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'workspace', name: verb }))
  }
  if (group === 'lock') return lockRequest(args, flags)
  if (group === 'map') return mapRequest(args, flags)
  if (group === 'artifact') return artifactRequest(args, flags)
  if (group === 'data') return commandTableRequest('data', DATA_COMMANDS, args, flags)
  if (group === 'extension' && args[0] === 'call') return extensionActionRequest(need(args[1],'extension'), need(args[2],'action'), args.slice(3))
  if (group === 'extension' && ['undo','refresh'].includes(args[0])) return extensionActionRequest(need(args[1],'extension'), args[0], args.slice(2))
  if (group === 'extension') return commandTableRequest('extension', EXTENSION_COMMANDS, args, flags)
  if (group === 'board') return boardRequest(args, flags)
  if (group === 'ask') return askRequest(args, flags)
  if (group === 'notify') return notifyRequest(args, flags)
  if (group === 'search') return searchRequest(args, flags)
  if (group === 'browser') return browserRequest(args, flags)
  if (group === 'media') return mediaRequest(args, flags)
  if (group === 'pptx') return pptxRequest(args, flags)
  if (group === 'agent') return actorRequest(args, flags)
  if (group === 'coding-agent') return codingAgentRequest(args, flags)
  if (group === 'version') {
    exact(args, 0)
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'version' }))
    return { method: 'cate.version', args: {} }
  }
  if (group === 'flag') {
    if (args.length !== 1) throw new UsageError(cliText('errors.usage.flag'))
    if (args[0].length > 60_000) throw new UsageError(cliText('errors.flagTooLong'))
    return { method: 'journal.flag', args: { note: args[0] } }
  }
  if (group === 'context') {
    // Context Service (REQ-029, REQ-030): the last hotkey capture, or a live
    // read from the most recently focused window with --live.
    exact(args, 0)
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'context' }))
    return { method: 'cate.context.get', args: flags.live ? { live: true } : {} }
  }
  if (group === 'editor') {
    if (needCommand(args[0], 'editor') !== 'open') throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'editor', name: args[0] }))
    const rest = args.slice(1)
    const preview = rest.includes('--preview')
    const outline = rest.includes('--outline')
    const target = need(exact(rest.filter(arg => arg !== '--preview' && arg !== '--outline'), 1)[0], 'path')
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'editor open' }))
    return { method: 'cate.editor.openFile', args: { ...parseFileTarget(target), ...(preview ? { preview: true } : {}), ...(outline ? { outline: true } : {}) } }
  }
  if (group === 'panel') {
    const command = needCommand(args[0], 'panel')
    const rest = args.slice(1)
    if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: `panel ${command}` }))
    if (command === 'list') {
      exact(rest, 0)
      return { method: 'cate.panel.list', args: {} }
    }
    if (command === 'create') {
      const type = need(rest[0], 'terminal|canvas|browser')
      if (type !== 'terminal' && type !== 'canvas' && type !== 'browser') {
        throw new UsageError(cliText('errors.usage.panelCreateType', { type }))
      }
      // Only `browser` takes a trailing url (REQ-025). With none, the renderer
      // opens the configured new-tab page (`createBrowser`'s
      // `url ?? BROWSER_NEW_TAB_URL`), so send no url key rather than an empty
      // one. No jar travels in args: the responder hard-codes the research jar
      // for every cate.* creation (REQ-027), and an agent able to name its own
      // jar would be the REQ-028 hole.
      const url = type === 'browser' ? rest[1] : undefined
      exact(rest, url === undefined ? 1 : 2)
      return {
        method: 'cate.canvas.createPanel',
        args: {
          type, ...(url === undefined ? {} : { url }),
          ...(type === 'browser' && flags.browserSize !== undefined ? { size: parseBrowserSize(flags.browserSize) } : {}),
          // The panel's registered name, as `panel claim --name` sets it: `panel close <name>` finds it.
          ...(flags.name ? { name: flags.name } : {}),
        },
      }
    }
    if (command === 'set') {
      return {
        method: 'cate.panel.target.set',
        args: { panelId: need(exact(rest, 1)[0], 'panelId') },
        resolvePanel: 'panel',
      }
    }
    if (command === 'current' || command === 'clear') {
      exact(rest, 0)
      return { method: `cate.panel.target.${command}`, args: {} }
    }
    if (command === 'request-claim') {
      return { method: 'cate.panel.requestClaim', args: {
        panelId: need(exact(rest, 1)[0], 'panelId'), narrative: need(flags.narrative, 'narrative'),
      }, resolvePanel: 'panel' }
    }
    if (command === 'claim') {
      return {
        method: 'cate.panel.claim',
        args: {
          panelId: need(exact(rest, 1)[0], 'id-or-name'),
          ...(flags.name ? { name: flags.name } : {}),
        },
        resolvePanel: 'panel',
      }
    }
    if (command === 'release') {
      if (rest[0] === '--all') {
        exact(rest, 1)
        return { method: 'cate.panel.release', args: { all: true } }
      }
      return {
        method: 'cate.panel.release',
        args: { panelId: need(exact(rest, 1)[0], 'id-or-name') },
        resolvePanel: 'panel',
      }
    }
    if (command === 'claims') {
      exact(rest, 0)
      return { method: 'cate.panel.claims', args: {} }
    }
    if (command === 'rename') {
      const [panelId, name] = exact(rest, 2)
      return {
        method: 'cate.panel.rename',
        args: { panelId: need(panelId, 'id-or-name'), name: need(name, 'new-name') },
        resolvePanel: 'panel',
      }
    }
    if (command === 'find') {
      return { method: 'cate.panel.find', args: { name: need(exact(rest, 1)[0], 'name') } }
    }
    if (command === 'messages') {
      const limit = flags.limit === undefined ? undefined : Number(flags.limit)
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) throw new UsageError(cliText('errors.usage.messagesLimit'))
      return { method: 'cate.panel.messages', args: {
        panelId: need(exact(rest, 1)[0], 'id-or-name'),
        ...(flags.chatId ? { chatId: flags.chatId } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(flags.cursor ? { cursor: flags.cursor } : {}),
        ...(flags.includeTools ? { includeTools: true } : {}),
      }, resolvePanel: 'panel' }
    }
    if (command === 'history') {
      return {
        method: 'cate.panel.history',
        args: { panelId: need(exact(rest, 1)[0], 'id-or-name') },
        resolvePanel: 'panel',
      }
    }
    if (command === 'force-release') {
      return {
        method: 'cate.panel.forceRelease',
        args: {
          panelId: need(exact(rest, 1)[0], 'panel'),
          ...(flags.actor ? { actorId: flags.actor } : {}),
          ...(flags.force ? { force: true } : {}),
        },
        resolvePanel: 'panel',
        resolveActor: Boolean(flags.actor),
      }
    }
    if (command === 'close') {
      return {
        method: 'cate.panel.close',
        args: { panelId: need(exact(rest, 1)[0], 'panelId'), ...(flags.ifUnshared ? { ifUnshared: true } : {}) },
        resolvePanel: 'panel',
      }
    }
    throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'panel', name: command }))
  }
  if (group === 'terminal') {
    const command = needCommand(args[0], 'terminal')
    const rest = args.slice(1)
    if (command === 'spawn') {
      exact(rest, 0)
      if (flags.panel) throw new UsageError(cliText('errors.usage.notValidFor', { option: '--panel', target: 'terminal spawn' }))
      return {
        method: 'cate.terminal.spawn',
        args: {
          ...(flags.name ? { name: flags.name } : {}),
          ...(flags.agentName ? { agentName: flags.agentName } : {}),
        },
      }
    }
    if (command === 'close') {
      exact(rest, 0)
      return withPanel(
      {
        method: 'cate.panel.close',
        args: { panelType: 'terminal', ...(flags.force ? { force: true } : {}), ...(flags.ifUnshared ? { ifUnshared: true } : {}) },
      },
        flags.panel,
      'terminal',
    )
    }
    if (command === 'read') {
      exact(rest, 0)
      return withPanel({ method: 'cate.terminal.read', args: {} }, flags.panel, 'terminal')
    }
    if (command === 'type') {
      return withPanel({
        method: 'cate.terminal.type',
        args: { text: need(rest.join(' '), 'text') },
      }, flags.panel, 'terminal')
    }
    if (command === 'press') {
      return withPanel({
        method: 'cate.terminal.press',
        args: { key: need(exact(rest, 1)[0], 'key') },
      }, flags.panel, 'terminal')
    }
    throw new UsageError(cliText('errors.usage.unknownSubcommand', { group: 'terminal', name: command }))
  }
  if (args[0] && extensionGroup(group)) return extensionActionRequest(group, args[0], args.slice(1))
  throw new UsageError(cliText('errors.usage.unknownCommand', { name: group }))
}

export function unwrap(method: string, status: number, body: unknown): unknown {
  const object = asObject(body)
  if (object && 'result' in object) {
    const result = object.result
    const resultObject = asObject(result)
    if (resultObject?.code === 'confirmation-required') {
      const confirmation = asObject(resultObject.confirmation)
      const actor = asObject(confirmation?.actor)
      if (confirmation && actor && typeof actor.id === 'string'
        && typeof actor.displayName === 'string' && typeof actor.kind === 'string'
        && typeof confirmation.activity === 'string') {
        throw new ConfirmationRequiredError(confirmation as unknown as ConfirmationPayload)
      }
    }
    // A refusal that also carries a code and message is shown by them: the message says why.
    if (resultObject && 'error' in resultObject
      && !(resultObject.ok === false && typeof resultObject.code === 'string' && typeof resultObject.message === 'string')) {
      throw new ApiError(method, String(resultObject.error))
    }
    if (resultObject?.ok === false && typeof resultObject.code === 'string') {
      throw new ApiError(method, typeof resultObject.message === 'string' ? cliText('errors.codeMessage', { code: resultObject.code, message: resultObject.message }) : resultObject.code, resultObject)
    }
    return result
  }
  if (object && 'error' in object) throw new ApiError(method, String(object.error))
  throw new ApiError(method, status === 200 ? cliText('errors.malformedResponse') : cliText('errors.httpStatus', { status }))
}

function toolJsonObject(input: string) {
  let value: unknown
  try { value = JSON.parse(input) } catch { throw new UsageError(cliText('errors.toolObject')) }
  const object = asObject(value)
  if (!object) throw new UsageError(cliText('errors.toolObject'))
  return object
}

const toolCallRequest = (method: string) => method === 'cate.tools.call' || method === 'cate.tools.callMany' || method === JOURNAL_RUN_METHOD

function toolExitCode(detail: string): number {
  return /^(DECLINED|REFUSED_OFF|cli-tools-(read|control)-disabled|cli-disabled|disabled)(:|$)/.test(detail) ? 2 : 1
}

export interface SendDeps {
  fetch: typeof fetch
  env: Record<string, string | undefined>
  timeout: number
  onToolApproval?: () => void
  onSourceWait?: (file: string) => void
  cwd?: string
}

export async function send(
  method: string,
  args: Record<string, unknown>,
  deps: SendDeps,
): Promise<unknown> {
  const api = deps.env[ENV_NAMES.API]
  const token = deps.env[ENV_NAMES.TOKEN]
  const toolCall = deps.env[ENV_NAMES.TOOL_CALL_ID]
  if (!api || !token) {
    throw new EnvError(cliText('errors.endpointUnavailable', { apiVar: ENV_NAMES.API, tokenVar: ENV_NAMES.TOKEN }))
  }
  const placementGroupId = deps.env[ENV_NAMES.PANEL_ID] ?? deps.env[ENV_NAMES.PLACEMENT_GROUP]
  const clientId = deps.env[ENV_NAMES.CLI_SESSION_ID] ?? deps.env[ENV_NAMES.PLACEMENT_GROUP] ?? deps.env[ENV_NAMES.PANEL_ID]
  const grouped = method.startsWith('cate.browser.')
    || method === 'cate.terminal.spawn'
    || method === 'cate.editor.openFile'
    || method === 'cate.canvas.createPanel'
    || method === 'cate.artifact.open'
    || method === 'cate.artifact.create'
    || method === 'cate.data.new'
    || method === 'cate.extension.open'
  const requestArgs = grouped && placementGroupId && args.placementGroupId === undefined
    ? { ...args, placementGroupId }
    : args

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    [BRAND.pinned.cliMarkerHeader]: 'cli'
  }
  const actorToken = deps.env[ENV_NAMES.ACTOR_TOKEN]
  if (actorToken) headers[BRAND.pinned.actorHeader] = actorToken
  if (toolCall) headers[BRAND.pinned.toolCallHeader] = toolCall

  const connects = (method === 'cate.data.new' || method === 'cate.data.set') && 'sources' in args
  let response: Response
  try {
    response = await deps.fetch(api, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        method,
        args: requestArgs,
        clientId,
        callerPanelId: deps.env[ENV_NAMES.PANEL_ID],
        originCwd: deps.cwd,
      }),
      // Connecting files runs the extension's tests on copies of them, and one install request can run several independent model trials before the approval card is ready.
      signal: method.startsWith('cate.workspace.') || method === 'cate.extension.add' || connects || toolCallRequest(method) ? undefined : AbortSignal.timeout(deps.timeout),
    })
  } catch (error) {
    // The host took the call and may still do it.
    if ((method.startsWith('cate.data.') || method.startsWith('cate.extension.')) && error instanceof Error
      && (error.name === 'TimeoutError' || /^UND_ERR_(HEADERS|BODY)_TIMEOUT$/.test(String((error.cause as { code?: unknown } | undefined)?.code))))
      throw new EnvError(cliText('agentExtensions.stillWorking'))
    throw new EnvError(cliText('errors.requestFailed', { api, message: error instanceof Error ? error.message : String(error) }))
  }
  try {
    if (method === 'cate.extension.call') {
      const file = response.headers?.get(SOURCE_WAIT_HEADER)
      if (file) deps.onSourceWait?.(decodeURIComponent(file))
    }
    if (!toolCallRequest(method) || !response.body) return unwrap(method, response.status, await response.json())
    // A tab in the leading JSON whitespace signals a live approval wait.
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let readingPrefix = true
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      const text = decoder.decode(chunk.value, { stream: true })
      if (readingPrefix) {
        const firstJson = text.search(/[^ \t\r\n]/)
        const prefix = firstJson < 0 ? text : text.slice(0, firstJson)
        if (prefix.includes('\t')) {
          deps.onToolApproval?.()
          readingPrefix = false
        }
        if (firstJson >= 0) readingPrefix = false
      }
      body += text
    }
    return unwrap(method, response.status, JSON.parse(body + decoder.decode()))
  } catch (error) {
    if (error instanceof ApiError || error instanceof ConfirmationRequiredError) throw error
    throw new EnvError(cliText('errors.badHttpResponse', { api, status: response.status }))
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null
}

export function shortId(id: string): string {
  return id.length > SHORT_ID_LEN ? id.slice(0, SHORT_ID_LEN) : id
}

export async function resolvePanel(
  prefix: string,
  kind: 'browser' | 'terminal' | 'panel',
  deps: SendDeps,
): Promise<string> {
  const listed = await send('cate.panel.list', {}, deps)
  const panels = (Array.isArray(listed) ? listed : [])
    .map(asObject)
    .filter((panel): panel is Record<string, unknown> => panel !== null)
    .filter((panel) => kind === 'panel' || panel.type === kind)
    .filter((panel): panel is Record<string, unknown> & { panelId: string; name?: string } =>
      typeof panel.panelId === 'string' && (panel.name === undefined || typeof panel.name === 'string'))
  const matches = matchingPanelIds(panels, prefix)
  if (matches.length === 1) return matches[0]
  // Do not turn an invisible exact id/name into a client-side "no matching"
  // error. Forward unresolved input so the centralized gate can return the same
  // no-such-panel response as a genuinely absent panel (REQ-039).
  if (matches.length === 0) return prefix
  throw new UsageError(kind === 'panel'
    ? cliText('errors.resolve.ambiguousPanel', { prefix, matches: matches.map(shortId).join(', ') })
    : cliText('errors.resolve.ambiguousKindPanel', { kind, prefix, matches: matches.map(shortId).join(', ') }))
}

export async function resolveAgentRuns(prefixes: string[], deps: SendDeps): Promise<string[]> {
  const listed = await send('cate.codingAgent.list', {}, deps)
  const ids = (Array.isArray(listed) ? listed : [])
    .map(asObject)
    .map((run) => run?.id)
    .filter((id): id is string => typeof id === 'string')
  return prefixes.map((prefix) => {
    if (ids.includes(prefix)) return prefix
    const matches = ids.filter((id) => id.startsWith(prefix))
    if (matches.length === 1) return matches[0]
    if (matches.length === 0) throw new UsageError(cliText('errors.resolve.noAgentRun', { prefix }))
    throw new UsageError(cliText('errors.resolve.ambiguousAgentRun', { prefix, matches: matches.map(shortId).join(', ') }))
  })
}

export async function resolveAgentRun(prefix: string, deps: SendDeps): Promise<string> {
  return (await resolveAgentRuns([prefix], deps))[0]
}

export async function resolveActor(input: string, deps: SendDeps, includeEnded = false): Promise<string> {
  const listed = await send('cate.actor.list', includeEnded ? { all: true } : {}, deps)
  const actors = (Array.isArray(listed) ? listed : [])
    .map(asObject)
    .filter((actor): actor is Record<string, unknown> => actor !== null)
  const exactId = actors.find((actor) => actor.id === input)?.id
  if (typeof exactId === 'string') return exactId
  const folded = input.toLocaleLowerCase()
  const matches = actors.filter(
    (actor) => typeof actor.displayName === 'string' && actor.displayName.toLocaleLowerCase() === folded,
  )
  if (matches.length === 1 && typeof matches[0].id === 'string') return matches[0].id
  if (matches.length === 0) throw new UsageError(cliText('errors.resolve.noActor', { input }))
  throw new UsageError(cliText('errors.resolve.ambiguousActor', { input }))
}

/** `cate context` output (Context Service REQ-029 AC3–AC4, REQ-030 AC4): the
 *  framing line then the envelope as indented JSON, or the explicit no-capture
 *  statement naming the resolved bindings. */
function renderContext(value: unknown): string {
  const response = asObject(value)
  const capture = response?.capture
  if (!capture || typeof capture !== 'object') {
    const keys = asObject(response?.keys)
    const darwin = asObject(keys?.darwin)
    const linux = asObject(keys?.linux)
    const label = (platform: Record<string, unknown> | null | undefined, key: string, fallback: string): string => {
      const raw = platform?.[key]
      return typeof raw === 'string' ? (raw || '(unbound)') : fallback
    }
    return cliText('output.noContext', {
      macCopy: label(darwin, 'copy', '⌃⌘C'), macReadout: label(darwin, 'readout', '⌃⌘E'),
      linuxCopy: label(linux, 'copy', 'Ctrl+Alt+C'), linuxReadout: label(linux, 'readout', 'Ctrl+Alt+E'),
    })
  }
  const envelope = capture as { capturedAt?: unknown }
  const capturedAt = typeof envelope.capturedAt === 'string' ? envelope.capturedAt : ''
  return `${framingLine(response?.live === true ? 'live' : 'last', capturedAt)}\n${JSON.stringify(capture, null, 2)}`
}

function renderPanelList(value: unknown): string {
  if (!Array.isArray(value)) return renderGeneric(value)
  return value.map((item) => {
    const panel = asObject(item)
    if (!panel) return String(item)
    const label = panel.filePath ?? panel.url ?? panel.title ?? ''
    // An extension panel also says which extension it is and which item it shows.
    const shown = asObject(panel.item)
    const extension = typeof panel.extensionId === 'string' ? `\t${panel.extensionId}${shown?.id ? ` ${shown.id}` : ''}` : ''
    return `${panel.focused ? '*' : ' '} ${shortId(String(panel.panelId ?? '?'))}\t${panel.type ?? '?'}${label ? `\t${label}` : ''}${extension}`
  }).join('\n') || '(no panels)'
}

function renderTabs(value: unknown): string {
  const tabs = asObject(value)?.tabs
  if (!Array.isArray(tabs)) return renderGeneric(value)
  return tabs.map((item) => {
    const tab = asObject(item)
    if (!tab) return String(item)
    return `${tab.active ? '*' : ' '} ${shortId(String(tab.id ?? '?'))}\t${tab.url ?? tab.title ?? '(new tab)'}`
  }).join('\n') || '(no tabs)'
}

function renderAgentRuns(value: unknown): string {
  if (!Array.isArray(value)) return renderGeneric(value)
  return value.map((item) => {
    const run = asObject(item)
    if (!run) return String(item)
    const title = run.title ?? run.agentName ?? run.agentId ?? ''
    return `${shortId(String(run.id ?? '?'))}\t${run.status ?? '?'}${title ? `\t${title}` : ''}`
  }).join('\n') || '(no agent runs)'
}

function renderActors(value: unknown): string {
  if (!Array.isArray(value)) return renderGeneric(value)
  return value.map((item) => {
    const actor = asObject(item)
    if (!actor) return String(item)
    const displayName = typeof actor.displayName === 'string' ? actor.displayName : '?'
    const kind = actor.kind === 'human' ? 'human' : 'agent'
    const id = typeof actor.id === 'string' ? actor.id : '?'
    const indent = typeof actor.treeDepth === 'number' ? '  '.repeat(actor.treeDepth) : ''
    const ended = actor.endedAt ? ' (ended)' : ''
    const outcome = actor.outcome ? ` — ${actor.outcome}${actor.outcomeSummary ? `: ${actor.outcomeSummary}` : ''}` : ''
    return `${indent}${displayName} (${kind})${ended}\t${id}${actor.isSelf === true ? '\t(you)' : ''}${outcome}`
  }).join('\n') || '(no actors)'
}

function renderWhoami(value: unknown): string {
  const actor = asObject(value)
  if (!actor) return renderGeneric(value)
  const displayName = typeof actor.displayName === 'string' ? actor.displayName : '?'
  const kind = actor.kind === 'human' ? 'human' : 'agent'
  const capabilities = Array.isArray(actor.capabilities) ? actor.capabilities : []
  const renderedCapabilities = capabilities.map((entry) => {
    const capability = asObject(entry)
    if (!capability || typeof capability.capability !== 'string') return null
    return `${capability.capability}${typeof capability.targetActorId === 'string' ? `:${capability.targetActorId}` : ''}`
  }).filter((entry): entry is string => entry !== null)
  return `${displayName} (${kind})\ncapabilities: ${renderedCapabilities.join(', ') || '(none)'}`
}

function renderCapabilities(value: unknown): string {
  if (!Array.isArray(value)) return renderGeneric(value)
  return value.map((entry) => {
    const grant = asObject(entry)
    if (!grant) return String(entry)
    return `${grant.capability ?? '?'}${typeof grant.targetActorId === 'string' ? `\t${grant.targetActorId}` : ''}`
  }).join('\n') || '(no capabilities)'
}

function renderActorStatus(value: unknown): string {
  const status = asObject(value)
  if (!status) return renderGeneric(value)
  const lines = [`lifecycle: ${status.lifecycle ?? '?'}`, `activity: ${status.activity ?? '?'}`]
  const target = asObject(status.currentTarget)
  if (target) lines.push(cliText('actorStatus.target', { name: String(target.displayName ?? target.id ?? '?'), kind: String(target.kind ?? '?') }))
  lines.push(cliText('actorStatus.parent', { actorId: String(status.parentActorId ?? 'none') }), cliText('actorStatus.workers', { count: String(status.workers ?? 0) }))
  return lines.join('\n')
}

function renderActorHistory(value: unknown): string {
  if (!Array.isArray(value)) return renderGeneric(value)
  return value.map((entry) => {
    const record = asObject(entry)
    if (!record) return String(entry)
    return `${record.timestamp ?? '?'}\t${record.action ?? '?'}\t${record.targetId ?? '?'}`
  }).join('\n') || '(no history)'
}

function renderGeneric(value: unknown): string {
  if (value === undefined || value === null) return 'ok'
  if (typeof value === 'string') return value
  const object = asObject(value)
  if (object?.ok === true && Object.keys(object).length === 1) return 'ok'
  return JSON.stringify(value)
}

/** Exit code for a `read` that found nothing. Distinct from success (0), usage
 *  (2) and transport failure (1/3) so a caller can tell an empty page from a
 *  broken one without parsing stdout (REQ-005). */
export const EMPTY_EXTRACTION_EXIT = 4

/** The `cate.browser.readCommand` extraction payload, if this is one. */
export function asExtractionResult(
  value: unknown,
): { empty: true; reason: string } | { empty: false; markdown: string; chars: number; estimatedTokens: number } | null {
  const object = asObject(value)
  if (!object) return null
  if (object.empty === true && typeof object.reason === 'string') {
    return { empty: true, reason: object.reason }
  }
  if (
    object.empty === false
    && typeof object.markdown === 'string'
    && typeof object.chars === 'number'
    && typeof object.estimatedTokens === 'number'
  ) {
    return {
      empty: false,
      markdown: object.markdown,
      chars: object.chars,
      estimatedTokens: object.estimatedTokens,
    }
  }
  return null
}

/** The `cate.search.query` payload, if this is one (Requirements §7.2). */
export function asSearchResponse(
  value: unknown,
): { results: Array<Record<string, unknown>>; provider: string; queryCount: number } | null {
  const object = asObject(value)
  if (!object || !Array.isArray(object.results)) return null
  if (typeof object.provider !== 'string' || typeof object.queryCount !== 'number') return null
  return {
    results: object.results.map(asObject).filter((r): r is Record<string, unknown> => r !== null),
    provider: object.provider,
    queryCount: object.queryCount,
  }
}

function renderSearch(response: NonNullable<ReturnType<typeof asSearchResponse>>): string {
  // Header first, blank line, then the hits — the same separable shape `read`
  // uses, so a caller parsing stdout can take the counts without the body.
  const header = [`provider: ${response.provider}`, `queries: ${response.queryCount}`]
  if (response.results.length === 0) {
    // Zero results is a successful search, not an error (REQ-016).
    return [...header, '', '(no results)'].join('\n')
  }
  const body = response.results.map((result, index) => {
    const content = typeof result.content === 'string' ? result.content : ''
    return [
      `${index + 1}. ${result.title ?? ''}`,
      `   ${result.url ?? ''}`,
      ...(result.snippet ? [`   ${result.snippet}`] : []),
      // The provider returned page text in the same call. Human output names it
      // rather than printing pages of Markdown; --json carries the text itself.
      ...(content ? [`   content: ${content.length} chars (use --json)`] : []),
    ].join('\n')
  })
  return [...header, '', body.join('\n\n')].join('\n')
}

export function formatHuman(method: string, value: unknown): string {
  if (method.startsWith('cate.media.')) {
    const rendered = renderMedia(value)
    if (rendered !== null) return rendered
  }
  if (method === 'cate.browser.search') {
    const result = value as import('../shared/browserPageSearch').BrowserPageSearchResult
    if (result && Array.isArray(result.hits)) return [
      `panel: ${result.panelId}`, `url: ${result.url}`, '',
      ...result.hits.map(hit => `${hit.sectionLabel} (${hit.section})\n${hit.snippet}`),
      ...(result.hits.length ? [] : [result.empty ? `empty: ${result.reason}` : '(no matches)']),
    ].join('\n\n')
  }
  if (method === 'cate.agent.overview') return JSON.stringify(value, null, 2)
  if (method === 'cate.panel.messages') {
    const result = value as import('../shared/panelMessages').PanelMessagesResult
    return [
      `${result.title} (chat ${result.chatId}) · ${result.state} · ${result.source}`,
      ...result.messages.map(message => `[${message.role}${message.name ? ` ${message.name}` : ''}${message.parts ? ` part ${message.part}/${message.parts}` : ''}] ${message.text}${message.attachments?.length ? `\nAttachments: ${JSON.stringify(message.attachments)}` : ''}`),
      ...(result.messages.length ? [] : ['(no messages)']),
      ...(result.hasMore ? [`More messages: --chat ${result.chatId} --cursor ${result.nextCursor}${result.includeTools ? ' --include-tools' : ''}`] : []),
    ].join('\n\n')
  }
  if ((method === 'cate.map.list' || method === 'cate.board.list') && value && typeof value === 'object') {
    const entries = method === 'cate.map.list' ? (value as { maps?: import('../shared/maps').MapListEntry[] }).maps : (value as { boards?: import('../shared/boards').BoardListEntry[] }).boards
    if (Array.isArray(entries)) return entries.map(entry => `${entry.name} (${entry.id}) · ${entry.visibility} · ${entry.access}${entry.archived_at ? ' · archived' : ''}${'description' in entry && entry.description ? ` — ${entry.description}` : ''}`).join('\n')
  }
  if (method === 'cate.map.search' && value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes)) {
    const rows = value.nodes.map((node: { id: string; title: string; path: string }) => `- ${node.title} (${node.id}) — ${node.path}`)
    if ('archivedMatches' in value && typeof value.archivedMatches === 'number' && value.archivedMatches > 0) rows.push(`${value.archivedMatches} archived also match`)
    return rows.join('\n')
  }
  if (method === 'cate.artifact.list' && value && typeof value === 'object' && Array.isArray((value as { artifacts?: unknown }).artifacts)) {
    const rows = (value as { artifacts: import('../shared/artifacts').ArtifactSummary[] }).artifacts
      .map(item => `${item.id}  ${item.label}  ${item.folder}${item.missing ? '  (missing)' : item.ready ? '' : '  (writing)'}${item.open ? '  (open)' : ''}`)
    return rows.length ? rows.join('\n') : '(no artifacts)'
  }
  if (method === 'cate.artifact.screenshot' && value && typeof value === 'object' && typeof (value as { path?: unknown }).path === 'string') {
    const shot = value as import('../shared/artifacts').ArtifactScreenshotResult
    return [`${shot.path} (${shot.width}×${shot.height})${shot.timedOut ? ' · timed out' : ''}`,
      ...(shot.errors ?? []).map(error => `error: ${error.message}${error.line ? ` (line ${error.line})` : ''}`),
      ...(shot.loadFailures ?? []).map(url => `blocked: ${url}`),
      shot.outline ? `outline:\n${shot.outline}` : 'outline: (empty — the artifact rendered blank)'].join('\n')
  }
  if (method === 'cate.map.export' && value && typeof value === 'object' && 'markdown' in value) return String(value.markdown)
  if (method === 'cate.map.show' && value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes)) {
    return value.nodes.map((node: { id: string; title: string; depth: number }) => `${'  '.repeat(Math.max(0, node.depth - 1))}- ${node.title} (${node.id})`).join('\n')
  }
  if (method === 'cate.map.relocate') {
    const result = value as { map?: import('../shared/maps').MapRecord }
    if (result.map) return `Map ${result.map.name} is now a ${result.map.class} map, ${result.map.visibility === 'workspace' ? 'visible to every agent in the workspace' : 'private to its owner and participants'}. Folder: ${result.map.path}`
  }
  if (method === 'cate.board.relocate') {
    const result = value as { board?: import('../shared/boards').BoardRecord }
    if (result.board) return `Board ${result.board.name} is now a ${result.board.class} board, ${result.board.visibility === 'workspace' ? 'visible to every agent in the workspace' : 'private to its owner and participants'}. Folder: ${result.board.path}`
  }
  if (method === 'cate.board.show') {
    const result = value as import('../shared/boards').BoardShowResult
    const rows = [`${result.board.name} · owner: ${result.board.owner} · ${result.board.class}`, ...(result.board.description ? [result.board.description] : [])]
    for (const { column, cards } of result.columns) {
      rows.push(`\n${column.name}`)
      for (const card of cards) {
        const elapsed = card.work_started_at
          ? `${Math.floor(Math.max(0, (column.terminal ? Date.parse(card.entered_column_at) : Date.now()) - Date.parse(card.work_started_at)) / 60_000)}m` : '—'
        rows.push(`${card.order}  ${card.title} · ${card.assignee ?? 'Unassigned'} · elapsed: ${elapsed} · waits-for: ${card.waits_for.length} · comments: ${card.comment_count}`)
      }
    }
    return rows.join('\n')
  }

  if (method === 'cate.search.query') {
    const search = asSearchResponse(value)
    if (search) return renderSearch(search)
  }
  // `read`: size report first, blank line, then the Markdown body — the same
  // heading-then-body shape `snapshot` uses below. Keeping the counts out of the
  // body is what makes them separable by a caller parsing stdout (REQ-006).
  const extraction = asExtractionResult(value)
  if (extraction) {
    if (extraction.empty) return `empty: ${extraction.reason}`
    return [`chars: ${extraction.chars}`, `tokens: ${extraction.estimatedTokens}`, '', extraction.markdown].join('\n')
  }
  if (method === 'cate.agent.spawn' || method === 'cate.agent.return' || method === 'cate.agent.terminate') return JSON.stringify(value, null, 2)
  if (method === 'journal.flag') return cliText('output.flagSaved')
  if (method === 'cate.context.get') return renderContext(value)
  if (method === 'cate.panel.list') return renderPanelList(value)
  if (method === 'cate.actor.list') return renderActors(value)
  if (method === 'cate.actor.capabilities') return renderCapabilities(value)
  if (method === 'cate.actor.status') return renderActorStatus(value)
  if (method === 'cate.actor.history') return renderActorHistory(value)
  if (method === 'cate.actor.whoami' || method === 'cate.actor.name' || method === 'cate.actor.rename') {
    return renderWhoami(value)
  }
  if (method === 'cate.browser.tabs') return renderTabs(value)
  if (method === 'cate.codingAgent.list') return renderAgentRuns(value)
  if (method === 'cate.codingAgent.wait') {
    return renderAgentRuns(asObject(value)?.runs)
  }
  if (method === 'cate.codingAgent.inspect' || method === 'cate.codingAgent.review') {
    return JSON.stringify(value, null, 2)
  }
  if (
    (
      method === 'cate.codingAgent.create' || method === 'cate.codingAgent.send'
      || method === 'cate.codingAgent.apply' || method === 'cate.codingAgent.keep'
      || method === 'cate.codingAgent.discard' || method === 'cate.codingAgent.stop'
    )
    && asObject(value)
  ) return renderAgentRuns([value])
  if (method === 'cate.terminal.read') {
    const text = asObject(value)?.text
    return typeof text === 'string' ? text : renderGeneric(value)
  }
  const object = asObject(value)
  if (object && typeof object.snapshot === 'string') {
    const heading = [
      typeof object.url === 'string' ? `url: ${object.url}` : '',
      typeof object.title === 'string' ? `title: ${object.title}` : '',
      typeof object.snapshotId === 'string' ? `snapshot: ${object.snapshotId}` : '',
    ].filter(Boolean)
    return [...heading, object.snapshot].join('\n')
  }
  if (object && typeof object.path === 'string') return object.path
  if (method === 'cate.browser.open' && object && typeof object.url === 'string') return object.url
  if (
    (method === 'cate.editor.openFile' || method === 'cate.canvas.createPanel')
    && object
    && typeof object.panelId === 'string'
  ) return shortId(object.panelId)
  if (method === 'cate.panel.target.set' || method === 'cate.panel.target.current') {
    return object && typeof object.panelId === 'string' ? shortId(object.panelId) : '(no panel selected)'
  }
  return renderGeneric(value)
}

export function formatJson(method: string, value: unknown): string {
  const actor = asObject(value)
  if (
    (method === 'cate.actor.whoami' || method === 'cate.actor.name')
    && actor?.kind === 'human'
  ) {
    const { id: _humanId, ...redacted } = actor
    return JSON.stringify(redacted)
  }
  return JSON.stringify(value)
}

// Help text lives in the CLI resources (src/shared/i18n/cli/en.json), English
// only, with the command name as `{{command}}`.
const USAGE = cliText('help.main')
const CONTEXT_USAGE = cliText('help.context')
const BROWSER_USAGE = cliText('help.browser')
const ACTOR_USAGE = cliText('help.agent')
const CODING_AGENT_USAGE = cliText('help.codingAgent')
const SEARCH_USAGE = cliText('help.search')
const ASK_USAGE = cliText('help.ask')
const NOTIFY_USAGE = cliText('help.notify')
const MAP_USAGE = cliText('help.map', {
  commands: Object.entries(MAP_COMMANDS).map(([operation, definition]) => `  ${operation.replace('Map', '-map')} ${definition.fields.map(field => `<${field}>`).join(' ')} ${definition.options.map(option => operation === 'relocate' ? '[--visibility private|workspace]' : `--${option}`).join(' ')}`).join('\n'),
})
const ARTIFACT_USAGE = cliText('help.artifact')
const BOARD_USAGE = cliText('help.board')

/** The help for `<command> [subcommand] --help`; the full usage otherwise. */
function helpFor(positionals: string[]): string {
  const help: Record<string, string> = {
    map: MAP_USAGE,
    board: BOARD_USAGE,
    artifact: ARTIFACT_USAGE,
    data: DATA_USAGE,
    extension: EXTENSION_USAGE,
    show: cliText('help.show'),
    ask: ASK_USAGE,
    media: MEDIA_USAGE,
    pptx: PPTX_USAGE,
    notify: NOTIFY_USAGE,
    browser: BROWSER_USAGE,
    agent: ACTOR_USAGE,
    'coding-agent': CODING_AGENT_USAGE,
    panel: cliText('help.panel'),
    search: SEARCH_USAGE,
    tool: cliText('help.tool'),
    context: CONTEXT_USAGE,
    editor: cliText('help.editor'),
    terminal: cliText('help.terminal'),
  }
  const subcommand = positionals[0]
  return subcommand !== undefined && Object.hasOwn(help, subcommand) ? help[subcommand]! : USAGE
}

/** `cate.data.add` → the data command `add`; null for every other method. */
function tableCommand(method: string): { family: 'data' | 'extension'; name: string } | null {
  const match = /^cate\.(data|extension)\.([A-Za-z]+)$/.exec(method)
  return match ? { family: match[1] as 'data' | 'extension', name: match[2] } : null
}

export interface RunDeps {
  fetch: typeof fetch
  env: Record<string, string | undefined>
  stdout: (text: string) => void
  stderr: (text: string) => void
  stdoutStream?: Writable
  stderrStream?: Writable
  cwd?: string
  confirm?: (prompt: string) => Promise<boolean>
  readStdin?: () => Promise<string>
}

export function formatConfirmation(payload: ConfirmationPayload): string {
  const lines = [
    cliText('output.confirm.interrupt', { name: payload.actor.displayName, kind: payload.actor.kind }),
    cliText('output.confirm.activity', { activity: payload.activity }),
  ]
  if (payload.panel) {
    lines.push(cliText('output.confirm.panel', { name: payload.panel.displayName || payload.panel.id, id: payload.panel.id }))
  }
  if (payload.currentTarget) {
    lines.push(cliText('output.confirm.currentTarget', { name: payload.currentTarget.displayName || payload.currentTarget.id, id: payload.currentTarget.id }))
  }
  return lines.join('\n')
}

async function confirmOnTty(prompt: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await terminal.question(cliText('output.confirm.question', { prompt }))
    return answer.trim().toLocaleLowerCase() === 'y' || answer.trim().toLocaleLowerCase() === 'yes'
  } finally {
    terminal.close()
  }
}

/** `<command>: <message>`, the form of every error line the CLI prints. */
function errorLine(message: string): string {
  return cliText('errors.prefix', { message })
}

function actionError(deps: RunDeps, target: string, json: boolean, refusal: Record<string, unknown>): number {
  const line = String(refusal.message).replace(/\s*[\r\n]+\s*/g, ' ')
  deps.stderr(errorLine(cliText('errors.actionRefused', { target, code: String(refusal.code), line })))
  if (json) deps.stdout(JSON.stringify(refusal))
  if (refusal.code === 'invalid-input') deps.stderr(cliText('errors.actionTryHelp', { target: target.replace('.', ' ') }))
  switch (refusal.code) {
    case 'disabled': return 4
    case 'unexpected': return 3
    case 'invalid-input': return 2
    default: return 1
  }
}

/** A group that is neither built in nor an installed extension (REQ-043). */
function unknownCommand(deps: RunDeps, group: string): number {
  deps.stderr(errorLine(cliText('errors.usage.unknownCommand', { name: group })))
  deps.stderr(cliText('errors.listExtensions'))
  return 2
}

/** Whether `cooperate <group> …` would be an extension command but no installed extension has
 *  that id or name. Unknown without a connection, or when the list can't be read: then false, so
 *  the error the command already has is shown. */
async function notAnExtension(group: string | undefined, deps: Pick<SendDeps, 'fetch' | 'env'> & Partial<SendDeps>): Promise<boolean> {
  if (!extensionGroup(group) || !deps.env[ENV_NAMES.API] || !deps.env[ENV_NAMES.TOKEN]) return false
  try {
    const { extensions } = await send('cate.extension.list', {}, { timeout: DEFAULT_TIMEOUT_MS, ...deps }) as { extensions?: Array<{ id: string; name?: string }> }
    return !(extensions ?? []).some(extension => extension.id === group || extension.name?.toLowerCase() === group)
  } catch { return false }
}

function usageError(deps: RunDeps, error: unknown, target?: string, json = false): number {
  const message = error instanceof Error ? error.message : String(error)
  if (target) return actionError(deps, target, json, { ok: false, code: 'invalid-input', message, details: {} })
  deps.stderr(errorLine(message))
  deps.stderr(cliText('errors.tryHelp'))
  return 2
}

export async function run(argv: string[], deps: RunDeps): Promise<number> {
  if (argv[0] === 'dev') {
    try {
      return await runDevJournal(argv.slice(1), deps, (method, args) => send(method, args, { ...deps, timeout: DEFAULT_TIMEOUT_MS }))
    } catch (error) {
      deps.stderr(errorLine(error instanceof Error ? error.message : String(error)))
      return 1
    }
  }
  let parsed: Parsed
  try {
    parsed = parseCli(argv)
  } catch (error) {
    if (argv[0] === 'tool') {
      deps.stderr(error instanceof Error ? error.message : String(error))
      return 1
    }
    if (await notAnExtension(argv[0], deps)) return unknownCommand(deps, argv[0])
    return usageError(deps, error, extensionActionTarget(argv), argv.includes('--json'))
  }
  if (parsed.flags.version) {
    deps.stdout(cliText('output.version', { version: CLI_VERSION }))
    return 0
  }
  const [group, action] = parsed.positionals
  const extensionCommand = extensionGroup(group)
  if (parsed.flags.help || (extensionCommand && !action)) {
    const host = {...deps, timeout:DEFAULT_TIMEOUT_MS}
    if (!group) {
      let index: ReturnType<typeof extensionIndex> = []
      if (deps.env[ENV_NAMES.API] && deps.env[ENV_NAMES.TOKEN]) {
        try {
          const response = await send('cate.extension.list', {}, host) as {extensions:Array<{id:string;whenToUse:string}>}
          index = extensionIndex(response.extensions ?? [])
        } catch { /* Built-in help remains available when the workspace is disconnected. */ }
      }
      deps.stdout(parsed.flags.json ? JSON.stringify({commands:BUILTIN_COMMAND_NAMES,extensions:index}) : [USAGE,formatIndex(index)].join('\n\n'))
    } else if (extensionCommand) {
      if (!deps.env[ENV_NAMES.API] || !deps.env[ENV_NAMES.TOKEN]) return usageError(deps,new UsageError(cliText('errors.usage.unknownCommand',{name:group})))
      try {
        const response = await send('cate.extension.describe', {extension:group,...(action && {action})},host)
        const help = action ? response as NonNullable<ReturnType<typeof actionHelp>> : (response as {help:ReturnType<typeof extensionHelp>}).help
        deps.stdout(parsed.flags.json ? JSON.stringify(help) : action ? formatActionHelp(help as NonNullable<ReturnType<typeof actionHelp>>) : formatExtensionHelp(help as ReturnType<typeof extensionHelp>))
      } catch (error) {
        if (error instanceof ApiError && error.refusal && await notAnExtension(group, host)) return unknownCommand(deps, group)
        deps.stderr(errorLine(cliText('errors.extensionHelpFailure', { reason: error instanceof Error ? error.message : String(error) })))
        return error instanceof ApiError ? 1 : 3
      }
    } else deps.stdout(helpFor(parsed.positionals))
    return 0
  }
  if (parsed.positionals.length === 0) {
    deps.stderr(USAGE)
    return 2
  }

  let request: Request
  try {
    request = buildRequest(parsed.positionals, parsed.flags)
  } catch (error) {
    if (parsed.positionals[0] === 'tool') {
      deps.stderr(error instanceof Error ? error.message : String(error))
      return 1
    }
    if (await notAnExtension(parsed.positionals[0], deps)) return unknownCommand(deps, parsed.positionals[0])
    return usageError(deps, error, extensionActionTarget(parsed.positionals), parsed.flags.json)
  }

  const sendDeps: SendDeps = {
    fetch: deps.fetch,
    env: deps.env,
    timeout: request.method === 'cate.terminal.spawn'
      || (request.method === 'cate.canvas.createPanel' && request.args.type === 'terminal')
      ? 120_000
      // A data command may wait up to 30 s for an item's upgrade to finish.
      : request.method === 'cate.extension.call' ? Math.max(45_000, Number(request.args.waitMs ?? 0) + 15_000)
      : tableCommand(request.method) ? 45_000
      : request.method === 'cate.agent.wait' ? 65_000 : request.method === 'cate.codingAgent.wait'
      ? Math.max(DEFAULT_TIMEOUT_MS, Number(request.args.timeoutSeconds ?? 10) * 1_000 + 5_000)
      : DEFAULT_TIMEOUT_MS,
    cwd: deps.cwd,
    onToolApproval: () => deps.stderr(cliText('output.toolWaiting')),
    onSourceWait: file => deps.stderr(cliText('output.sourceWaiting', { file })),
  }
  try {
    const readStdin = deps.readStdin ?? (async () => {
        let text = ''
        for await (const chunk of process.stdin) text += chunk
        return text
      })
    if (request.method === 'cate.extension.call') {
      const absolute = (path: string) => resolve(deps.cwd ?? process.cwd(), path)
      const read = (path: string) => readFileSync(absolute(path), 'utf8')
      const {inputFile, cliFlags, extension, item, action} = request.args
      if (typeof request.args.jsonlFile === 'string') {
        try {
          const text = request.args.jsonlFile === '-' ? await readStdin() : read(request.args.jsonlFile)
          const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
          if (!text.trim()) throw new UsageError(cliText('errors.actionJsonlEmpty'))
          // Keep each original line for validation in order under the batch's one hold.
          request.args.inputLines = lines
          delete request.args.jsonlFile
        } catch (error) { return usageError(deps,error,extensionActionTarget(parsed.positionals),parsed.flags.json) }
      }
      if (typeof inputFile === 'string') {
        try { request.args.input = jsonObject(read(inputFile)) } catch (error) { return usageError(deps, error, extensionActionTarget(parsed.positionals), parsed.flags.json) }
        delete request.args.inputFile
      }
      if (cliFlags) {
        const info = await send('cate.extension.describeActions', {extension,item}, sendDeps) as {result: Record<string,ActionDeclaration>}
        try { request.args.input = await actionFlagInputs(info.result[String(action)], cliFlags as ActionFlags, {read,stdin:readStdin,absolute}) }
        catch (error) { return usageError(deps, error, extensionActionTarget(parsed.positionals), parsed.flags.json) }
        delete request.args.cliFlags
      }
    }
    if (toolCallRequest(request.method)) {
      if (request.args.args === '-') request.args.args = toolJsonObject(await readStdin())
      if (request.method === 'cate.tools.callMany') {
        const source = String(request.args.items)
        const text = source === '-' ? await readStdin() : readFileSync(source, 'utf8')
        const items = text.split(/\r?\n/).filter(line => line.trim()).map(toolJsonObject)
        if (!items.length) throw new UsageError(cliText('errors.toolObject'))
        request.args.items = items
        const batch = asObject(await send(request.method, request.args, sendDeps))
        if (!Array.isArray(batch?.results) || batch.results.length !== items.length) {
          throw new EnvError(cliText('errors.badResponse', { method: request.method }))
        }
        const errors = new Set<string>()
        let exit = 0
        for (const result of batch.results) {
          deps.stdout(JSON.stringify(result))
          const error = asObject(result)?.error
          if (typeof error !== 'string') continue
          errors.add(error)
          const code = toolExitCode(error)
          exit = exit === 1 || code === 1 ? 1 : code
        }
        for (const error of errors) deps.stderr(error.replace(/^DECLINED: /, ''))
        return exit
      }
      const result = await send(request.method, request.args, sendDeps)
      deps.stdout(JSON.stringify(result, null, 2))
      return 0
    }
    const mapFormat = request.method.startsWith('cate.map.') ? request.args.format : undefined
    if (request.method.startsWith('cate.map.')) {
      delete request.args.format
      if (request.args.body === '-' || request.method === 'cate.map.apply') {
        const input = await (deps.readStdin ?? (async () => { let text = ''; for await (const chunk of process.stdin) text += chunk; return text }))()
        if (request.method === 'cate.map.apply') {
          try { request.args.ops = JSON.parse(input) } catch { throw new UsageError(cliText('errors.mapApplyNeedsArray')) }
          if (!Array.isArray(request.args.ops)) throw new UsageError(cliText('errors.mapApplyNeedsArray'))
        } else request.args.body = input
      }
      if (mapFormat === 'json') parsed.flags.json = true
    }
    if (request.method.startsWith('cate.data.') && (request.args.ops === '-' || request.args.set === '-' || request.args.body === '-')) {
      const input = await (deps.readStdin ?? (async () => { let text = ''; for await (const chunk of process.stdin) text += chunk; return text }))()
      if (request.method === 'cate.data.apply') {
        try { request.args.ops = JSON.parse(input) } catch { throw new UsageError(cliText('errors.dataApplyNeedsArray')) }
        if (!Array.isArray(request.args.ops)) throw new UsageError(cliText('errors.dataApplyNeedsArray'))
      } else if (request.args.set === '-') {
        try { request.args.set = JSON.parse(input) } catch { throw new UsageError(cliText('errors.setNeedsObject')) }
        if (!request.args.set || typeof request.args.set !== 'object' || Array.isArray(request.args.set)) throw new UsageError(cliText('errors.setNeedsObject'))
      } else request.args.body = input.replace(/\r?\n$/, '') // the shell's closing newline is not part of the text
    }
    // Rows for reading name things the JSON result doesn't carry ("notes", the item's name): ask for them.
    // With --json the host result is printed as it is, so nothing extra is asked for.
    if ((request.method.startsWith('cate.data.') || request.method.startsWith('cate.extension.')) && !parsed.flags.json) request.args.withLabels = true
    if (request.resolvePanel) {
      request.args.panelId = await resolvePanel(
        String(request.args.panelId),
        request.resolvePanel,
        sendDeps,
      )
    }
    if (request.resolveAgentRuns) {
      if (Array.isArray(request.args.runIds)) {
        request.args.runIds = await resolveAgentRuns(
          request.args.runIds.map((runId) => String(runId)),
          sendDeps,
        )
      } else if (typeof request.args.runId === 'string') {
        request.args.runId = await resolveAgentRun(request.args.runId, sendDeps)
      }
    }
    if (request.resolveActor && typeof request.args.actorId === 'string') {
      request.args.actorId = await resolveActor(request.args.actorId, sendDeps, request.method === 'cate.agent.wait')
    }
    if (request.method === 'cate.agent.wait') {
      while (true) {
        const waited = asObject(await send(request.method, request.args, sendDeps))
        if (!waited) throw new EnvError(cliText('errors.badResponse', { method: request.method }))
        if (waited.pending === true) continue
        if (waited.pending !== false || !waited.result) throw new EnvError(cliText('errors.badResponse', { method: request.method }))
        deps.stdout(JSON.stringify(waited.result, null, 2))
        return 0
      }
    }
    if (request.method.startsWith('cate.lock.')) {
      const deadline = typeof request.args.waitSeconds === 'number' ? Date.now() + request.args.waitSeconds * 1000 : undefined
      let waiterId: string | undefined
      while (true) {
        const result = asObject(await send(request.method, { ...request.args, ...(waiterId ? { waiterId } : {}) }, {
          ...sendDeps, timeout: deadline === undefined ? DEFAULT_TIMEOUT_MS : 65_000,
        }))
        if (!result) throw new EnvError(cliText('errors.badLockResponse'))
        if (result.pending === true) {
          if (typeof result.waiterId !== 'string') throw new EnvError(cliText('errors.lockMissingWaiter'))
          waiterId = result.waiterId
          if (deadline !== undefined && Date.now() >= deadline) throw new ApiError(request.method, cliText('errors.lockWaitTimeout', { resource: String(request.args.resource) }))
          continue
        }
        deps.stdout(JSON.stringify(result.lock ? { lock: result.lock } : result))
        return 0
      }
    }
    if (request.method === 'cate.ask.create') {
      const created = asObject(await send(request.method, request.args, sendDeps))
      if (!created || typeof created.id !== 'string') throw new EnvError(cliText('errors.badResponse', { method: request.method }))
      let result: Record<string, unknown>
      while (true) {
        const waited = asObject(await send('cate.ask.wait', {
          id: created.id,
          timeoutSeconds: 60,
        }, { ...sendDeps, timeout: 65_000 }))
        if (!waited) throw new EnvError(cliText('errors.badResponse', { method: 'cate.ask.wait' }))
        if (waited.pending === true) continue
        if (waited.pending !== false || !['accept', 'decline', 'cancel', 'timeout'].includes(String(waited.resolution))) {
          throw new EnvError(cliText('errors.badResponse', { method: 'cate.ask.wait' }))
        }
        const answer = asObject(waited.answer)
        result = {
          resolution: waited.resolution,
          ...(Array.isArray(waited.mergedWith) ? { mergedWith: waited.mergedWith } : {}),
          ...(typeof answer?.text === 'string' ? { text: answer.text } : {}),
          ...(Array.isArray(answer?.choices) ? { choices: answer.choices } : {}),
          ...(typeof waited.disposition === 'string' ? { disposition: waited.disposition } : {}),
        }
        break
      }
      deps.stdout(JSON.stringify(result))
      return 0
    }
    let value: unknown
    try {
      value = await send(request.method, request.args, sendDeps)
    } catch (error) {
      if (!(error instanceof ConfirmationRequiredError) || parsed.flags.force) throw error
      const confirmed = await (deps.confirm ?? confirmOnTty)(formatConfirmation(error.payload))
      if (!confirmed) {
        deps.stdout(cliText('output.cancelled'))
        return 0
      }
      value = await send(request.method, { ...request.args, confirmed: true }, sendDeps)
    }
    if ((request.method === 'cate.tools.list' || request.method === 'cate.tools.describe') && !parsed.flags.json) {
      const payload = value as import('../shared/externalTools/types').AgentTool | { tools: import('../shared/externalTools/types').AgentTool[] }
      const tools = 'tools' in payload ? payload.tools : [payload]
      const lines = tools.flatMap(tool => [
        `${tool.name} (${tool.id}) · ${tool.status}`,
        ...tool.actions.map(action => request.method === 'cate.tools.list' ? `  ${action.name}`
          : `  ${action.name} · ${action.setting} · ${action.group}\n    ${action.description ?? ''}\n    ${JSON.stringify(action.inputSchema)}`),
      ])
      deps.stdout(lines.join('\n') || cliText('output.noTools'))
      return 0
    }
    if (mapFormat === 'markdown' && value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes)) {
      deps.stdout(value.nodes.map((node: { id: string; title: string; description: string; depth: number }) => `${'#'.repeat(Math.min(6, node.depth + 1))} ${node.title} (${node.id})\n\n${node.description}`).join('\n\n'))
    } else {
      const command = tableCommand(request.method)
      deps.stdout(parsed.flags.json ? formatJson(request.method, value)
        : command?.family === 'data' ? formatDataHuman(command.name, value, request.args)
        : command ? formatExtensionHuman(command.name, value, request.args)
        : formatHuman(request.method, value))
    }
    return asExtractionResult(value)?.empty ? EMPTY_EXTRACTION_EXIT : 0
  } catch (error) {
    if (request.method.startsWith('cate.tools.')) {
      const detail = error instanceof ApiError ? error.detail : error instanceof Error ? error.message : String(error)
      deps.stderr(detail.replace(/^DECLINED: /, ''))
      return toolExitCode(detail)
    }
    if (error instanceof UsageError) return usageError(deps, error, extensionActionTarget(parsed.positionals), parsed.flags.json)
    if (request.method === 'cate.extension.call') {
      const target = `${request.args.extension}.${request.args.action}`
      const [group] = parsed.positionals
      if (error instanceof ApiError && error.refusal?.code === 'not-found' && await notAnExtension(group, sendDeps)) return unknownCommand(deps, group)
      if (error instanceof ApiError && error.refusal) return actionError(deps, target, parsed.flags.json, error.refusal)
      const message = error instanceof ApiError ? error.detail : error instanceof Error ? error.message : String(error)
      const coded = error instanceof ApiError ? /^([a-z][a-z0-9-]*): (.+)$/s.exec(message) : null
      return actionError(deps, target, parsed.flags.json, { ok: false, code: coded?.[1] ?? 'unexpected', message: coded?.[2] ?? message, details: {} })
    }
    if (error instanceof ApiError) {
      // The data and extension commands print every refusal in one form, `cate: <method>: <code>: <message>`
      // (the command reference, "Refusals and exit codes"); only the exit code tells these two apart.
      if (tableCommand(error.method) && (error.detail.startsWith('no-actor: ') || error.detail.startsWith('disabled:'))) {
        deps.stderr(errorLine(cliText('errors.refusal', { method: error.method, detail: error.detail })))
        return error.detail.startsWith('no-actor: ') ? 3 : 4
      }
      if ((error.method === 'cate.ask.create' || error.method === 'cate.notify' || (error.method.startsWith('cate.lock.') || error.method.startsWith('cate.board.') || error.method.startsWith('cate.map.'))) && error.detail.startsWith('no-actor: ')) {
        deps.stderr(error.detail.slice('no-actor: '.length))
        return 3
      }
      if ((error.method.startsWith('cate.lock.') || error.method.startsWith('cate.board.') || error.method.startsWith('cate.map.')) && error.detail.startsWith('disabled:')) { deps.stderr(errorLine(error.detail)); return 4 }
      if (error.method.startsWith('cate.ask.') && error.detail.startsWith('agent-control-disabled:')) {
        deps.stderr(errorLine(error.detail))
        return 4
      }
      // A refused flag prints the message the flag key's notice gives, and where to fix it (REQ-039 AC3, AC4; REQ-057 AC6).
      if (error.method === 'journal.flag' && typeof error.refusal?.message === 'string') {
        deps.stderr(errorLine(error.refusal.message))
        return 1
      }
      if (error.method === 'cate.context.get' && error.detail === 'timeout') {
        deps.stderr(errorLine(cliText('errors.contextLiveTimeout')))
        return 1
      }
      deps.stderr(errorLine(cliText('errors.refusal', { method: error.method, detail: error.detail })))
      // With --json a data or extension refusal is also printed whole, so its details (every problem, the field) can be read.
      if (parsed.flags.json && error.refusal && tableCommand(error.method)) deps.stdout(JSON.stringify(error.refusal))
      return 1
    }
    deps.stderr(errorLine(error instanceof Error ? error.message : String(error)))
    return 3
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  run(process.argv.slice(2), {
    fetch: globalThis.fetch,
    env: process.env,
    cwd: process.cwd(),
    stdoutStream: process.stdout,
    stderrStream: process.stderr,
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  }).then((code) => {
    process.exitCode = code
  }).catch((error) => {
    process.stderr.write(`${errorLine(error instanceof Error ? error.message : String(error))}\n`)
    process.exitCode = 3
  })
}
