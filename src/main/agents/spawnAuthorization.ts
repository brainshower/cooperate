import { englishText, t, type MessageRef, englishT } from '../../shared/i18n'
import type { Actor, CodingModelDescriptor, Interrupt, InterruptQuestion } from '../../shared/types'
import type { SpawnCaller } from '../../shared/teams'
import type { ResolvedWorker } from './spawn'
import { teamError, teamMessage } from './spawn'
import type { ActorCapabilityStore } from '../actorCapabilityStore'
import type { InterruptStore } from '../interrupts/interruptStore'

export const DECLINED_SPAWN = 'The human declined to allow spawning in this workspace. Do not retry; do the work yourself or explain what you would have delegated.'
export const NO_MODEL = 'The human has not chosen a model for workers.'
export const actorKind = (id: string): string => id.startsWith('cate-agent:') ? 'cate-agent' : id.split(':')[1] ?? 'agent'
export const modelKey = (model: CodingModelDescriptor): string => `${model.provider}/${model.id}`
const NOT_NOW: MessageRef = { key: 'context:spawn.approval.notNow' }
/** Grant question choices: `allow` is the answer value that authorises the grant, a fixed
 *  English id; the labels a person sees are resolved from the same resources where shown. */
function grantChoices(kind: string): { allow: string; choices: string[]; choiceLabels: MessageRef[] } {
  const allowRef: MessageRef = { key: 'context:spawn.approval.allow', params: { kind } }
  const allow = englishText(allowRef)
  return { allow, choices: [allow, englishText(NOT_NOW)], choiceLabels: [allowRef, NOT_NOW] }
}

/** External callers keep the workspace spawn approval; native ordinary terminals
 * are command surfaces and do not confer permission to create agents. */
export function createTerminalSpawnAuthorization(deps: { capabilities: ActorCapabilityStore; interrupts: InterruptStore }) {
  return async (actor: Actor, workspaceId: string, panelId?: string): Promise<void> => {
    // Native agents already have command tools; opening a terminal grants no delegation.
    if (actor.id.startsWith('cate-agent:')) return
    const caps = deps.capabilities
    const kind = actorKind(actor.id)
    if (!actor.parentActorId && caps.hasSpawnScope(workspaceId, kind)) caps.grantCapability(actor.id, 'spawn')
    if (caps.hasCapability(actor.id, 'spawn')) return
    // Child actors must receive spawn explicitly from their parent.
    if (actor.kind === 'human' || actor.parentActorId) caps.requireCapability(actor, 'spawn')
    const { allow, choices, choiceLabels } = grantChoices(kind)
    const record = deps.interrupts.create({ actor, workspaceId, askerPanelId: panelId,
      source: 'cate-ask', reason: 'authorize', reversibility: 'reversible',
      narrative: t('context:spawn.approval.openTerminal', { name: actor.displayName }),
      affordances: { accept: true, decline: true, cancel: true },
      payload: { questions: [{
        text: t('main:spawn.authorizeTerminal', { actor: actor.displayName, kind }),
        choices, choiceLabels,
      }] },
    })
    const answered = await new Promise<Interrupt>(resolve => {
      const unsubscribe = deps.interrupts.subscribe((next, event) => {
        if (event === 'resolved' && next.id === record.id) { unsubscribe(); resolve(next) }
      })
      const current = deps.interrupts.get(record.id)
      if (current?.state !== 'pending') { unsubscribe(); resolve(current!) }
    })
    if (answered.resolution !== 'accept' || answered.answer?.choices?.[0]?.[0] !== allow) {
      throw teamError('spawn-declined', englishT('agent:workerSpawnAuthorization.terminalDenied'))
    }
    caps.grantSpawnScope(workspaceId, kind)
    caps.grantCapability(actor.id, 'spawn')
  }
}

export async function authorizeTerminalSpawn(actor: Actor, workspaceId: string, panelId?: string): Promise<void> {
  const [{ actorCapabilityStore }, { getInterruptStore }] = await Promise.all([
    import('../actorCapabilityStore'), import('../interrupts/ipcInterrupts'),
  ])
  return createTerminalSpawnAuthorization({ capabilities: actorCapabilityStore, interrupts: getInterruptStore() })(actor, workspaceId, panelId)
}
export function createSpawnAuthorization(deps: {
  capabilities: ActorCapabilityStore; interrupts: InterruptStore
  models(): Promise<CodingModelDescriptor[]>; saveModel(model: { provider: string; model: string }): void
}) {
  return async (caller: SpawnCaller, workers: ResolvedWorker[]): Promise<{ commentary?: string }> => {
    const caps = deps.capabilities
    const kind = actorKind(caller.actor.id)
    if (!caller.actor.parentActorId && caps.hasSpawnScope(caller.workspaceId, kind)) caps.grantCapability(caller.actor.id, 'spawn')
    const needGrant = !caps.hasCapability(caller.actor.id, 'spawn')
    if (needGrant && (caller.actor.kind === 'human' || caller.actor.parentActorId)) caps.requireCapability(caller.actor, 'spawn')
    const unresolved = workers.filter(worker => !worker.model)
    if (!needGrant && !unresolved.length) return {}
    const models = unresolved.length ? await deps.models() : []
    if (unresolved.length && !models.length) throw teamMessage('provider-unavailable', { key: 'context:spawn.reason.noProvider' })
    if (caller.actor.kind === 'human') {
      // The dialog is the human's model answer, never a second authorization.
      if (unresolved.length) throw teamError('model-unresolved', NO_MODEL)
      return {}
    }
    const narrative = workers.map(worker => worker.narrative).find(value => value?.trim())
    if (needGrant && !narrative) throw teamError('bad-args', englishT('agent:workerSpawnAuthorization.narrativeRequired'))
    const { allow, choices, choiceLabels } = grantChoices(kind)
    // One numbered row per worker: data, joined by punctuation only. The slideout splits on these rows.
    const list = workers.map((worker, index) => `${index + 1}. ${worker.role} · ${worker.model ?? modelKey(models[0])} — ${(worker.approvalSummary ?? worker.taskText).slice(0, 80)}`).join('\n')
    const question = narrative
      ? t('context:spawn.approval.question', { name: caller.actor.displayName, workers: workers.length, list, why: narrative })
      : t('context:spawn.approval.questionChooseModel', { name: caller.actor.displayName, workers: workers.length, list })
    const questions: InterruptQuestion[] = [
      ...(needGrant ? [{ text: question, choices, choiceLabels }] : []),
      ...(unresolved.length ? [{ text: t('context:spawn.approval.model'), choices: models.map(modelKey), modelPicker: models, suggestedModel: modelKey(models[0]) }] : []),
    ]
    const record = deps.interrupts.create({ actor: caller.actor, workspaceId: caller.workspaceId, askerPanelId: caller.panelId,
      source: 'cate-ask', reason: 'authorize', reversibility: 'reversible', narrative,
      affordances: { accept: true, decline: true, cancel: true }, payload: { questions } })
    const answered = await new Promise<Interrupt>(resolve => {
      const unsubscribe = deps.interrupts.subscribe((next, event) => { if (event === 'resolved' && next.id === record.id) { unsubscribe(); resolve(next) } })
      const current = deps.interrupts.get(record.id)
      if (current?.state !== 'pending') { unsubscribe(); resolve(current!) }
    })
    const text = answered.answer?.text?.trim()
    const grantChoice = needGrant ? answered.answer?.choices?.[0]?.[0] : undefined
    const modelChoice = unresolved.length ? answered.answer?.choices?.[needGrant ? 1 : 0]?.[0] : undefined
    if (answered.resolution !== 'accept' || (needGrant && grantChoice === choices[1])) throw teamError('spawn-declined', needGrant ? DECLINED_SPAWN : NO_MODEL)
    if (needGrant && grantChoice !== allow) throw teamError('spawn-not-authorized', text ? englishT('agent:workerSpawnAuthorization.fanOutDenied', { detail: String(text) }) : DECLINED_SPAWN)
    if (unresolved.length) {
      const selected = models.find(model => modelKey(model) === modelChoice)
      if (!selected) throw teamError('model-unresolved', text ?? NO_MODEL)
      deps.saveModel({ provider: selected.provider, model: selected.id })
      for (const worker of unresolved) worker.model = modelKey(selected)
    }
    if (needGrant) { caps.grantSpawnScope(caller.workspaceId, kind); caps.grantCapability(caller.actor.id, 'spawn') }
    return text ? { commentary: text } : {}
  }
}
export async function authorizeSpawn(caller: SpawnCaller, workers: ResolvedWorker[]): Promise<{ commentary?: string }> {
  const [{ actorCapabilityStore }, { getInterruptStore }, { authManager }, { setSetting }] = await Promise.all([
    import('../actorCapabilityStore'), import('../interrupts/ipcInterrupts'), import('../../agent/main/authManager'), import('../settingsFile'),
  ])
  return createSpawnAuthorization({ capabilities: actorCapabilityStore, interrupts: getInterruptStore(), models: () => authManager.listAvailableModels(), saveModel: model => { setSetting('agentDefaultModel', model) } })(caller, workers)
}
