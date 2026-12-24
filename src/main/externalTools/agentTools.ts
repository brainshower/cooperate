import { displayServerErrorText, serverErrorText } from '../journal/mcpJournal'
import { randomUUID } from 'node:crypto'
import { actionPolicy, isDestructiveAction } from '../../shared/externalTools/actionGroups'
import { toolArgumentError } from '../../shared/externalTools/validation'
import type { AgentTool, ExternalToolActivity, ToolCallEvent } from '../../shared/externalTools/types'
import { englishT, englishText, messageText, type MessageRef } from '../../shared/i18n'
import type { InterruptStore } from '../interrupts/interruptStore'
import { getWorkspaceConfig } from '../workspaceConfigStore'
import { getWorkspaceInfo } from '../workspaceManager'
import { createToolAllowances, toolAllowances } from './allowances'
import { waitForToolApproval, type ToolCaller } from './approvals'
import { askToolQuestion } from './elicitation'
import { ConnectionProblem, externalToolHost } from './toolHost'

interface Scope extends ToolCaller {
  via?: ExternalToolActivity['via']
  alive?: () => boolean
  noninteractive?: boolean
  journalDataSource?: boolean
  acceptsArgs?: (args: Record<string, unknown>) => boolean
}

function offList(workspaceId: string) {
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  return root ? getWorkspaceConfig(root).externalTools.off : []
}

function argsSummary(args: Record<string, unknown>) {
  const text = (key: string) => {
    const value = args[key]
    if (typeof value === 'string') return value.slice(0, 100) || undefined
    if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.join(', ').slice(0, 100) || undefined
  }
  const to = text('to') ?? text('recipient') ?? text('recipients')
  const target = to ? messageText({ key: 'externalTools:chat.reviewTo', params: { target: to } }) : text('channel') ?? text('repository')
  const content = ['subject', 'title', 'name', 'query', 'body', 'description', 'content', 'message'].map(text).find(Boolean)
  const attachment = args.attachments ?? args.files ?? args.attachment ?? args.file
  const count = Array.isArray(attachment) ? attachment.length : Number(attachment != null)
  return [target, content, count ? messageText({ key: 'externalTools:chat.attachmentCount', params: { count } }) : undefined].filter(Boolean).join(' · ')
}

class CallRefused extends Error {}

export function createAgentTools(host: typeof externalToolHost, interrupts: () => InterruptStore,
  turns: ReturnType<typeof createToolAllowances> = toolAllowances, getOffList = offList,
  recordEvent?: (event: ToolCallEvent) => void) {
  function list(workspaceId: string): AgentTool[] {
    const off = new Set(getOffList(workspaceId))
    return host.list().flatMap(tool => {
      if (off.has(tool.id) || !tool.enabled || !tool.knownActions?.length) return []
      const actions = tool.knownActions.flatMap(action => {
        const { group, setting } = actionPolicy(tool, action)
        return setting === 'off' ? [] : [{ name: action.name, description: action.description, inputSchema: action.inputSchema, group, setting }]
      })
      return actions.length ? [{ id: tool.id, name: tool.name, galleryId: tool.galleryId, status: host.health(tool.id)?.status ?? 'not-working', actions }] : []
    })
  }

  async function call(scope: Scope, toolId: string, name: string, args: Record<string, unknown>, callId?: string) {
    const { actor, workspaceId } = scope
    const terminal = scope.callerKind === 'terminal'
    const turnId = terminal ? turns.touchTerminal(actor.id) : turns.current(actor.id)
    const tool = host.get(toolId)
    const action = tool?.knownActions?.find(action => action.name === name)
    const policy = tool && action ? actionPolicy(tool, action) : undefined
    const details: ExternalToolActivity = {
      toolId, service: tool?.name ?? '', galleryId: tool?.galleryId, icon: host.icon(toolId), action: name, group: policy?.group ?? 'changes', via: scope.via ?? (terminal ? 'script' : 'tool'), outcome: 'ok',
    }
    const id = randomUUID()
    const callRef = callId ?? (!terminal && details.via === 'script' ? id : undefined)
    const verbKind = details.group === 'reads' ? 'read' : details.group !== 'sends' ? 'change'
      : (action && isDestructiveAction(action)) ? 'delete' : 'send'
    let announced = false
    const emit = (phase: ToolCallEvent['phase'], extra: Partial<ToolCallEvent> = {}) => {
      if (!recordEvent || !tool || !action) return
      announced = true
      recordEvent({ id, at: Date.now(), actorId: actor.id, color: actor.color, callerKind: terminal ? 'terminal' : 'agent',
        panelId: scope.surfaceId ?? scope.panelId, workspaceId, toolId, service: details.service, galleryId: details.galleryId,
        icon: host.icon(toolId), action: name, verbKind, via: details.via, phase, callRef, turnId, subject: details.subject, fix: details.fix,
        ...(details.diagnostic && { diagnostic: details.diagnostic }), ...extra })
    }
    const failure = (code: string, message: MessageRef, outcome: ExternalToolActivity['outcome'] = 'failed', serverText?: string) => {
      if (announced || outcome === 'failed') emit(outcome === 'failed' ? 'failed' : 'end', { outcome, message })
      const summary = englishText(message)
      const reply = serverText
        ? englishT('externalTools:agent.failedWithServerText', { summary, text: displayServerErrorText(serverText) })
        : summary
      return { error: `${code}: ${reply}`, details: { externalTool: { ...details, outcome, message } } }
    }
    const refused = () => failure('REFUSED_OFF', { key: 'externalTools:agent.off', params: { action: name } }, 'refused')
    const declined = (count: number) => failure('DECLINED', terminal
      ? { key: (tool?.galleryId === 'gmail' || toolId === 'gmail') ? 'externalTools:agent.refusedSends' : 'externalTools:agent.refusedCalls', params: { service: details.service, count } }
      : { key: 'externalTools:agent.declined' }, 'declined')
    const invalid = (detail: string) => {
      if (detail === '$schema') return failure('SCHEMA_INVALID', { key: 'externalTools:agent.schemaInvalid' })
      // The argument check's own message is kept for the journal (REQ-055 AC5); the agent's
      // reply stays the plain refusal.
      details.validation = { message: detail.slice(0, 400) }
      return failure('INVALID_ARGS', { key: 'externalTools:agent.invalidArgs' })
    }
    const credentialInArgs = () => failure('CREDENTIAL_IN_ARGS', { key: 'externalTools:agent.credentialInArgs' })
    const current = () => {
      if (getOffList(workspaceId).includes(toolId)) throw new CallRefused()
      const latest = host.get(toolId)
      const present = latest?.knownActions?.find(item => item.name === name)
      if (scope.signal?.aborted || !turnId || (!terminal && turns.current(actor.id) !== turnId) || scope.alive?.() === false || !latest?.enabled || !present ||
        actionPolicy(latest, present).setting === 'off') throw new CallRefused()
      return { tool: latest, action: present, policy: actionPolicy(latest, present) }
    }

    let questionDeclined = false
    const declinedQuestion = () => failure('DECLINED', {
      key: 'externalTools:question.declined', params: { service: details.service },
    }, 'declined')
    let chosenArgs = args
    let accepted = false
    try {
      if (!tool) return failure('UNKNOWN_TOOL', { key: 'externalTools:errors.missingTool' })
      if (getOffList(workspaceId).includes(toolId) || !tool.enabled) return refused()
      if (!action || !policy) return failure('UNKNOWN_TOOL', { key: 'externalTools:errors.missingAction' })
      current()
      const argumentError = toolArgumentError(action.inputSchema, args)
      if (argumentError) return invalid(argumentError)
      if (await host.containsCredential(toolId, args)) return credentialInArgs()
      details.subject = argsSummary(args)
      const pending = current()
      if (scope.noninteractive && pending.policy.setting === 'ask') return { error: 'APPROVAL_REQUIRED: ' + englishT('extensions:mcpSources.approvalAsk', { tool: pending.tool.name, group: pending.policy.group }), details: { externalTool: details } }
      if (pending.policy.setting === 'ask' && !accepted && !turns.covers(actor.id, turnId!, toolId, name)) {
        const { record: approval, itemId } = await turns.waitForApproval(actor.id, turnId!, () => waitForToolApproval(interrupts(), {
          ...scope,
          onApproval: interruptId => {
            emit('waiting-approval', { interruptId })
            scope.onApproval?.(interruptId)
          },
        }, {
          callId: callRef, toolId, service: pending.tool.name, galleryId: pending.tool.galleryId, icon: host.icon(toolId), action: name,
          group: pending.policy.group, catchAll: pending.policy.catchAll,
        }, args, pending.action.inputSchema, details.subject!))
        const answer = approval.answer?.toolApproval
        const reply = answer?.items?.find(item => item.id === itemId)
        if (approval.resolution !== 'accept' || !answer || reply?.dropped || (answer.items && !reply)) {
          const count = approval.resolution === 'accept' ? answer?.items?.filter(item => item.dropped).length
            : 'toolApproval' in approval.payload ? approval.payload.toolApproval.items.length : undefined
          return declined(count || 1)
        }
        const edits = reply?.args ?? answer.args
        if (edits !== undefined) {
          const argumentError = toolArgumentError(pending.action.inputSchema, edits)
          if (argumentError) return invalid(argumentError)
          if (await host.containsCredential(toolId, edits)) return credentialInArgs()
          chosenArgs = edits
          details.edited = changedFields(args, chosenArgs)
          details.subject = argsSummary(chosenArgs)
        }
        if (JSON.stringify(current().action.inputSchema) !== JSON.stringify(pending.action.inputSchema)) {
          return failure('SCHEMA_CHANGED', { key: 'externalTools:agent.schemaChanged' })
        }
        accepted = true
        details.approved = true
        if (answer.choice === 'allow-turn') turns.allow(actor.id, turnId!, toolId, name)
      }
      // Connection establishment can yield while the user changes a setting.
      // Keep the final check in the host immediately before sending.
      const result = await host.call(toolId, name, chosenArgs, () => {
        const latest = current()
        if (scope.acceptsArgs?.(chosenArgs) === false || toolArgumentError(latest.action.inputSchema, chosenArgs)) throw new CallRefused()
        if (latest.policy.setting === 'ask' && !accepted && !turns.covers(actor.id, turnId!, toolId, name)) throw new ApprovalRequired()
        details.icon = host.icon(toolId)
        emit('start')
      }, async (params, signal, pulse) => {
        if (scope.noninteractive) return { action: 'decline' as const }
        pulse()
        let asked = false
        try {
          return await askToolQuestion(interrupts(), scope, {
            toolId, service: details.service, galleryId: details.galleryId, icon: details.icon, action: name,
            actionTitle: action.title ?? action.description, callRef: callRef ?? id,
          }, params, signal, interruptId => {
            asked = true
            emit('waiting-question', { interruptId })
          }, input => host.containsCredential(toolId, input), () => { questionDeclined = true })
        } finally {
          if (asked && !signal.aborted) emit('start')
        }
      }, scope.signal, diagnostic => { details.diagnostic = diagnostic }, scope.journalDataSource)
      if (questionDeclined) {
        if (result.isError) return declinedQuestion()
        emit('end', { outcome: 'declined' })
        return { result, details: { externalTool: { ...details, outcome: 'declined' as const,
          message: { key: 'externalTools:question.declined' as const, params: { service: details.service } } } } }
      }
      if (result.isError) {
        return failure('TOOL_FAILED', { key: 'externalTools:agent.failed', params: { service: details.service } }, 'failed', serverErrorText(result.content))
      }
      const data = result.structuredContent as { results?: unknown[] } | undefined
      const count = Array.isArray(data?.results) ? data.results.length : undefined
      if (count !== undefined) details.meta = messageText({ key: 'externalTools:agent.found', params: { count } })
      emit('end', { outcome: 'ok', count })
      return { result, details: { externalTool: details } }
    } catch (error) {
      if (error instanceof ApprovalRequired) return call(scope, toolId, name, args, callId)
      if (scope.signal?.aborted || error instanceof CallRefused || !host.get(toolId)?.enabled) return refused()
      if (questionDeclined) return declinedQuestion()
      const health = error instanceof ConnectionProblem ? error.health : host.health(toolId)
      if (error instanceof ConnectionProblem) details.diagnostic = error.diagnostic
      const currentHealth = host.health(toolId)
      if (currentHealth && currentHealth.status !== 'connected') details.fix = currentHealth
      const code = health?.status === 'needs-sign-in' || health?.status === 'needs-key' ? 'NOT_CONNECTED' : 'TOOL_FAILED'
      return failure(code, health?.reason ?? { key: 'externalTools:agent.failed', params: { service: details.service } },
        'failed', error instanceof ConnectionProblem ? error.serverText : undefined)
    }
  }

  return { list, call, touchTerminal: turns.touchTerminal }
}

class ApprovalRequired extends Error {}

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
}

export function dispatchExternalTools(tools: ReturnType<typeof createAgentTools>, scope: Scope, method: string, args: unknown) {
  const input = args as { tool?: unknown; action?: unknown; args?: unknown; items?: unknown; callId?: unknown; script?: unknown } | undefined
  if (scope.callerKind === 'terminal') tools.touchTerminal(scope.actor.id)
  if (method === 'cate.tools.list') return { tools: tools.list(scope.workspaceId) }
  if (method === 'cate.tools.describe') {
    return tools.list(scope.workspaceId).find(tool => tool.id === input?.tool)
      ?? { error: englishT('externalTools:agentExecution.unknownTool', { tool: String(englishText({ key: 'externalTools:errors.missingTool' })) }) }
  }
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  const invalid = () => ({ error: englishT('externalTools:agentExecution.invalidArgs', { detail: String(englishText({ key: 'externalTools:agent.invalidArgs' })) }) })
  if (typeof input?.tool !== 'string' || typeof input.action !== 'string') return invalid()
  const { tool, action } = input
  if (method === 'cate.tools.callMany') {
    if (!Array.isArray(input.items) || !input.items.length || !input.items.every(object)) return invalid()
    return Promise.all(input.items.map(item => tools.call({ ...scope, via: 'script' }, tool, action, item))).then(results => ({ results }))
  }
  if (method !== 'cate.tools.call') return { error: 'unsupported-method', method }
  if (!object(input.args)) return invalid()
  return tools.call(input.script === true ? { ...scope, via: 'script' } : scope, tool, action, input.args,
    scope.callerKind !== 'terminal' && typeof input.callId === 'string' ? input.callId : undefined)
}
