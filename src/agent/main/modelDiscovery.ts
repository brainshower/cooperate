import type { CateAgentModelRef, CodingModelDescriptor } from '../../shared/types'
import { isCodingThinkingLevel } from '../../shared/codingThinkingLevels'
import type { PiModel, PiRpcClient } from './piRpcClient'
import { AgentFailure } from '../../shared/agentErrorMessage'

/** The chosen model is gone. Recognised by its code, never by its wording. */
export function modelUnavailable(model: CateAgentModelRef): AgentFailure {
  return new AgentFailure('modelGone', { provider: model.provider, model: model.model })
}

/** Whether Pi or a provider said it does not know the model. */
export function isUnknownModelError(message: string): boolean {
  return /model[^\n]*(?:not found|unknown|does not exist)/i.test(message)
}

export async function checkSessionModel(
  client: Pick<PiRpcClient, 'getState' | 'getAvailableModels' | 'setModel'>,
  requested?: CateAgentModelRef,
): Promise<void> {
  const state = await client.getState() as { model?: PiModel }
  if (!requested) return
  if (state.model?.provider !== requested.provider || state.model?.id !== requested.model) {
    throw modelUnavailable(requested)
  }
  const models = await client.getAvailableModels()
  if (!models.some(model => model.provider === requested.provider && model.id === requested.model)) {
    // Stock Pi can synthesize a CLI model absent from its registry. set_model
    // validates that explicit choice against the live registry instead.
    try { await client.setModel(requested.provider, requested.model) }
    catch { throw modelUnavailable(requested) }
  }
}

export function describeModels(models: PiModel[]): CodingModelDescriptor[] {
  return models.map(({ provider, id, name, contextWindow, reasoning }) => ({ provider, id, label: name ?? id, contextWindow: contextWindow ?? 0, reasoning: reasoning ?? false }))
}

export function knownThinkingLevels(levels: string[], info: (message: string) => void) {
  return levels.filter(level => {
    if (isCodingThinkingLevel(level)) return true
    info(`Ignoring unknown Pi thinking level: ${level}`)
    return false
  }).filter(isCodingThinkingLevel)
}
