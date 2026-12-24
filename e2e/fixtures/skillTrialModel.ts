// Deterministic model at the external API boundary. The app still runs its ordinary trial agent and action worker.
import { createServer } from 'node:http'
import type { ExtensionFixture } from './extensions'
type ModelRequest={messages:Array<{role:string;content?:unknown}>;tools?:Array<{function:{name:string}}>}
type Reply={text:string}|{tool:string,args:Record<string,unknown>}
export async function trialModel(f:ExtensionFixture, action:string,input:Record<string,unknown>, respond?:(request:ModelRequest)=>Reply|undefined){
  const available:string[][]=[]
  const server=createServer(async(req,res)=>{
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'trial-check', object: 'model' }] }))
      return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404)
      res.end()
      return
    }
    let body=''; for await(const chunk of req)body+=chunk
    let request: ModelRequest
    try {
      request = JSON.parse(body) as ModelRequest
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    available.push((request.tools??[]).map(t=>t.function.name))
    const override=respond?.(request)
    const done=override ? 'text' in override : request.messages.some(m=>m.role==='tool')
    const delta=done?{role:'assistant',content:override && 'text' in override ? override.text : 'The requested change would be made.'}:{role:'assistant',tool_calls:[{index:0,id:'preview-action',type:'function',function:{name:override && 'tool' in override ? override.tool : 'extension_call',arguments:JSON.stringify(override && 'args' in override ? override.args : {action,input})}}]}
    const chunk=(delta:unknown,finish_reason:string|null)=>({id:'fixture',object:'chat.completion.chunk',created:1,model:'trial-check',choices:[{index:0,delta,finish_reason}]})
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end([chunk(delta,null),chunk({},done?'stop':'tool_calls')].map(c=>'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n')
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  if(!address || typeof address==='string')throw Error('No local provider port.')
  await f.page.evaluate(async port=>{
    await window.electronAPI.agentCustomModelsSave({id:'custom-openai-trial',name:'Trial model',baseUrl:`http://127.0.0.1:${port}/v1`,apiKey:'',models:['trial-check']})
    await window.electronAPI.settingsSet('agentDefaultModel',{provider:'custom-openai-trial',model:'trial-check'})
  },address.port)
  return {available,async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}}
}
