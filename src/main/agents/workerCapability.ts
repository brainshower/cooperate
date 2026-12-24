import { englishText, t, type MessageRef, englishT } from '../../shared/i18n'
import type { Actor, Interrupt, InterruptQuestion } from '../../shared/types'
import type { ActorCapabilityStore } from '../actorCapabilityStore'

/** The answer value is the fixed English the asking agent receives; the label
 *  a person sees is resolved from the same resource where it is shown. */
const ALLOW: MessageRef = { key: 'context:spawn.approval.workerAllow' }
const NOT_NOW: MessageRef = { key: 'context:spawn.approval.notNow' }
interface CapabilityRequest { capability?: unknown; reason?: unknown; narrative?: unknown }
/** The host supplies the question; model-authored labels never authorize a grant. */
export function workerSpawnQuestion(request: CapabilityRequest, actor: Actor): InterruptQuestion[] | undefined {
  if (request.capability === undefined) return undefined
  if (request.capability !== 'spawn' || request.reason !== 'authorize' || typeof request.narrative !== 'string' || !request.narrative.trim()) {
    throw new Error(englishT('agent:workerCapability.spawnRequestShape'))
  }
  if (!actor.parentActorId || !actor.id.startsWith('cate-agent:')) throw new Error(englishT('agent:workerCapability.nativeWorkerRequired'))
  return [{ text: t('context:spawn.approval.workerQuestion', { name: actor.displayName }), choices: [englishText(ALLOW), englishText(NOT_NOW)], choiceLabels: [ALLOW, NOT_NOW] }]
}
export function grantWorkerSpawnAnswer(request: CapabilityRequest, actor: Actor, answered: Interrupt, caps: ActorCapabilityStore): void {
  const allow = workerSpawnQuestion(request, actor)?.[0].choices?.[0]
  if (allow === undefined) return
  if (answered.resolution === 'accept' && answered.answer?.choices?.[0]?.length === 1 && answered.answer.choices[0][0] === allow) {
    caps.grantCapability(actor.id, 'spawn')
  }
}
