import { rememberServerWrite, restoreFilesAfterServerFailure, type SourceActionWorkspace } from '../sources/snapshots'
import { ActionError } from './runner'
import { sourceText, type SourceError } from '../sources/fileSafety'

export interface ServerWrite { source:string; tool:string; args:Record<string,unknown> }

export async function writeServersLast(workspace:SourceActionWorkspace, remote:ServerWrite[], change:string|undefined, changed:string[], linesWritten?:number[], declaredErrors?:Record<string,string>) {
  const acknowledged:string[]=[]
  let savingReceipt=false
  try {
    for (const step of remote) {
      savingReceipt=false
      await workspace.mcpSources![step.source].write(step.tool,step.args)
      const name=step.source+':'+step.tool
      acknowledged.push(name)
      savingReceipt=true
      rememberServerWrite(workspace,change,name)
    }
    return acknowledged
  } catch (error) {
    const cause=error as SourceError
    const remoteSources=new Set(remote.map(step=>step.source))
    let remaining=changed.filter(id=>!remoteSources.has(id.split(':')[0]))
    let putBack:string[]=[],notPutBack:string[]=[],recordingError:string|undefined
    const publicId=(id:string)=>id.startsWith('$side:')?id.slice(6):id
    if (change) {
      try {
        const rollback=await restoreFilesAfterServerFailure(workspace,change)
        recordingError=rollback.recordingError
        putBack=rollback.putBack.map(publicId)
        notPutBack=rollback.notPutBack.map(publicId)
        const kept=new Set(rollback.remaining.map(publicId))
        remaining=remaining.filter(id=>kept.has(id.split(':')[0]))
      } catch {
        notPutBack=[...new Set(remaining.map(id=>id.split(':')[0]))]
      }
    }
    const code=savingReceipt?'write-failed':cause.code??'unreachable'
    const declared=declaredErrors?.[code]
    const message=[declared??cause.message]
    if(putBack.length)message.push(sourceText({ key: 'sources:server.restored', params: { sources: [...new Set(putBack)].join(', ') } }))
    if(notPutBack.length)message.push(sourceText({ key: 'sources:server.notConfirmed', params: { sources: [...new Set(notPutBack)].join(', ') } }))
    if(recordingError)message.push(sourceText({ key: 'sources:server.historyFailed', params: { reason: String(recordingError) } }))
    if(acknowledged.length)message.push(sourceText({ key: 'sources:server.changesRemain' }))
    const failure=new ActionError(code,message.join(' '),{
      ...cause.details,...(declared&&{engine:cause.message}),putBack,notPutBack,changed:remaining,serverChanges:acknowledged,
      ...(remaining.length&&change?{change}:{}),...(linesWritten&&{linesWritten:remaining.length||acknowledged.length?linesWritten:[]}),
    })
    // This action's wording already includes its declared message and the actual rollback outcome.
    failure.fromAction=true
    throw failure
  }
}
