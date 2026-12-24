import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { resolveVoiceModel, voiceThinking } from '../../../renderer/voice/voiceModel'
import { useCodingStore } from '../codingStore'
import { directAgentKey } from '../directChatSession'
import { t } from '../../../shared/i18n'

/** The model chosen in Settings → Voice is gone. Callers tell it by its type,
 *  not by its words. */
export class VoiceModelUnavailable extends Error {
  constructor() { super(t('voice:model.unavailable')) }
}

/** Apply Settings → Voice before an independent turn, after the session is ready. */
export async function prepareVoiceTurn(rootPath: string, chatId: string): Promise<void> {
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (!chat?.voice) return
  const panelId = directAgentKey(chatId)
  const busy = () => {
    const panel = useCodingStore.getState().panels[panelId]
    return panel?.running || !!panel?.uiRequests.length
  }
  if (busy()) return
  const selected = useSettingsStore.getState().voiceModel
  const models = await window.electronAPI.agentListModels()
  const model = resolveVoiceModel(models, selected)
  if (!model) throw new VoiceModelUnavailable()
  if (busy()) return
  const thinkingLevel = voiceThinking(model).level
  const panel = useCodingStore.getState().panels[panelId]
  const changed = panel?.modelUnavailable || panel?.model?.provider !== model.provider || panel?.model?.model !== model.id
    || chat.voice.model.provider !== model.provider || chat.voice.model.id !== model.id
  const ref = { provider: model.provider, model: model.id }
  if (changed) await window.electronAPI.agentSetModel(panelId, ref)
  if (thinkingLevel && (changed || chat.voice.thinkingLevel !== thinkingLevel)) {
    await window.electronAPI.agentSetThinkingLevel(panelId, thinkingLevel)
  }
  // Commit only after the backend acknowledges both changes. Preserve metadata
  // that may have arrived while the model calls were in flight.
  const current = useChatsStore.getState().getChat(rootPath, chatId)
  if (current?.voice && (changed || current.voice.thinkingLevel !== thinkingLevel)) {
    useChatsStore.getState().patchChat(rootPath, chatId, {
      model: ref,
      voice: { ...current.voice, model: { provider: model.provider, id: model.id }, thinkingLevel },
    })
  }
  if (changed) useCodingStore.getState().setModel(panelId, ref)
  if (thinkingLevel) useCodingStore.getState().setThinkingLevel(panelId, thinkingLevel)
}
