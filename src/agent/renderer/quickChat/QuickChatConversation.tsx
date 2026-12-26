import {CateAgentChatView} from '../AgentChatView'
import {QuickOptions,type ConversationOptions} from './QuickMessages'
import {ArchivedBar} from './ArchivedBar'

export function QuickChatConversation({workspaceId,rootPath,chatId,sourcePanelId,readOnly,preview,beforeMessages,afterMessages,fromIndex,answer,answerId,answerSlot}:ConversationOptions & {
  workspaceId:string; rootPath:string; chatId:string; readOnly?:boolean; preview?:boolean; onClose?:()=>void
}){
  return <QuickOptions.Provider value={{chatId,sourcePanelId,beforeMessages,afterMessages,fromIndex,answer,answerId,answerSlot}}>
    <CateAgentChatView quick wsId={workspaceId} rootPath={rootPath} chatId={chatId} readOnlySlot={readOnly?<ArchivedBar preview={preview}/>:undefined}/>
  </QuickOptions.Provider>
}
