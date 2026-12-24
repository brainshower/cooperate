// Whether a chat should wait to start Pi because its provider sign-in is not
// usable. Its saved history still loads; Pi starts once the sign-in is renewed.
// Started without a usable sign-in, Pi would report the model as unavailable.

import type { CateAgentModelRef, Chat, ProviderVerification } from '../../shared/types'
import { useCodingReadiness } from '../../renderer/stores/providerReadinessStore'
import { useReadinessScope, useScopedProviders } from '../../renderer/stores/readinessScope'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { useCodingStore } from './codingStore'
import { savedDirectChatModel, usesTranscriptModel } from './directChatSession'
import { previewDefaultModel } from './codingModelPrefs'

/** Pure decision (exported for tests). Waits while the sign-in is unchecked or
 *  refused, or when no provider is connected at all. A provider that is not
 *  connected, or a check that failed for another reason, keeps today's path. */
export function holdsForSignIn(
  loaded: boolean,
  anyConnected: boolean,
  providerConnected: boolean,
  health: ProviderVerification['health'] | undefined,
): boolean {
  if (!loaded) return true
  if (!anyConnected) return true
  if (!providerConnected) return false
  return health === undefined || health === 'needsReauth'
}

/** The model the chat will start with, and whether starting must wait. With a
 *  workspace joined to a server app, the server's sign-ins decide (REQ-012). */
export function useChatSignInHold(agentKey: string, chat: Chat | undefined, models: readonly CateAgentModelRef[], workspaceId: string): boolean {
  const panel = useCodingStore(state => state.panels[agentKey])
  const defaultModel = useSettingsStore(state => state.agentDefaultModel)
  const liveModel = panel?.sessionReady || panel?.modelUnavailable || (chat && !usesTranscriptModel(chat)) ? panel?.model : undefined
  const model = liveModel ?? (chat && savedDirectChatModel(chat, panel)) ?? previewDefaultModel(defaultModel, models)
  // Verifies the provider, so its health arrives in the store below.
  const scope = useReadinessScope(workspaceId)
  useCodingReadiness(model, scope)
  const { loaded, anyConnected, providerConnected, verification } = useScopedProviders(scope, model?.provider)
  return holdsForSignIn(loaded, anyConnected, providerConnected, verification?.health)
}
