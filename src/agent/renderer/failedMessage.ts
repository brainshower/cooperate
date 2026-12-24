import type { CodingMessage, UserMessage } from './codingStore'
export function userMessageBeforeError(messages:CodingMessage[],errorId:string):UserMessage|undefined {
  const index=messages.findIndex(message=>message.id===errorId)
  if(index<0)return undefined
  return messages.slice(0,index).reverse().find((message):message is UserMessage=>message.type==='user')
}
