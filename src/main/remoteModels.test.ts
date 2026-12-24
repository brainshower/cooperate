import http from 'node:http'
import { afterEach, expect, vi, test } from 'vitest'
import { listRemoteModels } from './remoteModels'
let server:http.Server|undefined
afterEach(async()=>{vi.unstubAllGlobals();vi.restoreAllMocks();if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));server=undefined}})
async function endpoint(status:number,body:unknown,hang=false){
  const seen:{url?:string;authorization?:string}={}
  server=http.createServer((request,response)=>{seen.url=request.url;seen.authorization=request.headers.authorization;if(hang)return;response.writeHead(status,{'Content-Type':'application/json'});response.end(JSON.stringify(body))})
  await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',()=>resolve()))
  return {url:`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/v1`,seen}
}
test('phase17 T-I-137 reads an OpenAI-compatible list from the addressed HTTP endpoint and sends its key only there',async()=>{
  const fixture=await endpoint(200,{data:[{id:'first'},{id:'second'},{id:'first'},{}]})
  await expect(listRemoteModels(fixture.url+'/', 'endpoint-canary')).resolves.toStrictEqual({result:'ok',models:['first','second'],speechModels:['first','second'],typed:false})
  expect(fixture.seen).toStrictEqual({url:'/v1/models',authorization:'Bearer endpoint-canary'})
})
test.each([[200,{unexpected:true},'','unlisted'],[401,{},'','needs-key'],[401,{},'key','rejected'],[403,{},'key','rejected'],[404,{},'','unlisted'],[500,{},'key','unreachable']] as const)('phase17 T-I-137 maps real HTTP %s with key %s',async(status,body,key,result)=>{
  const fixture=await endpoint(status,body)
  await expect(listRemoteModels(fixture.url,key)).resolves.toStrictEqual({result})
})
test('phase17 T-I-137 abandons a hung endpoint at the configured timeout',async()=>{
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  const spy=vi.spyOn(AbortSignal,'timeout').mockReturnValue(timeout(50))
  const fixture=await endpoint(200,{},true)
  await expect(listRemoteModels(fixture.url,'canary')).resolves.toStrictEqual({result:'unreachable'})
  expect(spy).toHaveBeenCalledWith(10_000)
})
test('phase17 T-I-137 a refused connection is unreachable', async () => {
  const fixture = await endpoint(200, {})
  const { url } = fixture
  server!.closeAllConnections()
  await new Promise<void>(resolve => server!.close(() => resolve()))
  server = undefined
  await expect(listRemoteModels(url, 'canary')).resolves.toStrictEqual({ result: 'unreachable' })
})

test('T-U-009 a typed list splits speech-to-text models from chat models; untyped models are offered as both', async () => {
  const fixture = await endpoint(200, { data: [
    { id: 'chat-model', model_type: 'llm' }, { id: 'speech-model-small', model_type: 'audio_stt' },
    { id: 'speech-model-large', model_type: 'audio_stt' }, { id: 'voice-out', model_type: 'audio_tts' }, { id: 'plain-model' },
  ] })
  await expect(listRemoteModels(fixture.url)).resolves.toStrictEqual({ result: 'ok', typed: true,
    models: ['chat-model', 'voice-out', 'plain-model'], speechModels: ['speech-model-small', 'speech-model-large', 'plain-model'] })
})
test('T-U-009 a server that types nothing offers every model as both, and an empty list leaves typed names to the user', async () => {
  const untyped = await endpoint(200, { data: [{ id: 'model-a' }, { id: 'model-b', model_type: '' }, { id: 'model-c', model_type: 7 }] })
  await expect(listRemoteModels(untyped.url)).resolves.toStrictEqual({ result: 'ok', typed: false, models: ['model-a', 'model-b', 'model-c'], speechModels: ['model-a', 'model-b', 'model-c'] })
  server!.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined
  const empty = await endpoint(200, { data: [] })
  await expect(listRemoteModels(empty.url)).resolves.toStrictEqual({ result: 'ok', typed: false, models: [], speechModels: [] })
})
test('T-U-008 lists a bare address under /v1, and keeps a typed path as it is', async () => {
  const fixture = await endpoint(200, { data: [] })
  const origin = new URL(fixture.url).origin
  await listRemoteModels(origin)
  expect(fixture.seen.url).toBe('/v1/models')
  await listRemoteModels(`${origin}/api/v1//`)
  expect(fixture.seen.url).toBe('/api/v1/models')
  await expect(listRemoteModels('file:///etc')).resolves.toStrictEqual({ result: 'unreachable' })
})
