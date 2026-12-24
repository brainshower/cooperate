import {sourceEntry} from '../QuickOutcomeLines'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { showTransientNotice } from '../../../renderer/ui/transientNoticeStore'
import { stripContextBlocks } from '../../../shared/contextCapture'
import { t } from '../../../shared/i18n'
import type { Chat } from '../../../shared/types'
import { useCodingStore, type CodingMessage } from '../codingStore'
import { directAgentKey, promptDirectChat } from '../directChatSession'

type Selection = NonNullable<Chat['quickSource']>

export function selectionPrompt({quote,instruction}: Selection, messages: CodingMessage[]) {
  const conversation = messages.flatMap(message => {
    if (message.type !== 'user' && message.type !== 'assistant') return []
    const text = stripContextBlocks(message.text).trim()
    return text ? [t(`chat:selection.${message.type}`) + '\n' + text] : []
  }).join('\n\n').slice(-48000)
  return t('chat:selection.prompt', {quote,instruction,conversation})
}

export async function actOnSelection(workspaceId:string, rootPath:string, panelId:string, source:Selection, messages:CodingMessage[]) {
  try {
    const prompt = selectionPrompt(source, messages)
    const parent = useChatsStore.getState().getChat(rootPath,source.chatId)
    if(parent?.sessionFile && messages.some(m=>m.id===source.entryId)){
      const saved = await window.electronAPI.agentLoadSessionMessages(parent.sessionFile,workspaceId) as CodingMessage[]
      const entryId=sourceEntry(source.entryId,messages,saved)
      const store=useCodingStore.getState()
      const key=directAgentKey(parent.id)
      const live=store.panels[key]?.messages
      if(live && entryId!==source.entryId) {
        store.loadMessages(key,live.map(m=>m.type==='assistant' && m.id===source.entryId?{...m,entryId}:m))
      }
      source = {...source,entryId}
    }
    const chat = await window.electronAPI.attachedChat(workspaceId,panelId,'act',source)
    if (!chat) throw new Error()
    const app = useAppStore.getState()
    const panel = app.workspaces.find(w=>w.id===workspaceId)?.panels[panelId]
    if (!panel) {
      await window.electronAPI.attachedChat(workspaceId,panelId,'close',undefined,chat.id)
      return
    }
    useChatsStore.getState().setAttachedChat(rootPath,panelId,chat)
    app.setPanelQuickChats(workspaceId,panelId,[...(panel.quickChats??[]),{chatId:chat.id}])
    const key = directAgentKey(chat.id)
    useCodingStore.getState().init(key)
    useCodingStore.getState().setAttachedSubmitting(key,true)
    try {
      if (!await promptDirectChat(chat,workspaceId,rootPath,prompt)) throw new Error()
    } finally {
      useCodingStore.getState().setAttachedSubmitting(key,false)
    }
  } catch {
    const text = t('canvas:attachedChat.openFailed')
    showTransientNotice({state:'error',lead:text,text})
  }
}
