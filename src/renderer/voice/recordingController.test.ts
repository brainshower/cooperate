import { afterEach, expect, vi, test } from 'vitest'
import { RecordingController, type RecordingPort } from './recordingController'
import type { SpeechResult, VoiceMode } from '../../shared/voice'
const result: SpeechResult = { transcript:'words',service:'deepgram',model:'nova-3',audioMs:1000,finalizeMs:1 }
function harness() {
  const complete = vi.fn(), failed = vi.fn(), cancelled = vi.fn()
  let level: (value:number) => void = () => {}
  const ports: RecordingPort[] = []
  const create = vi.fn((_mode: VoiceMode): RecordingPort => {
    const port = {sessionId:String(ports.length), start:vi.fn(async (fn:(n:number)=>void) => {level=fn}),
      finish:vi.fn(async (released:()=>void) => {released(); return result}), cancel:vi.fn(async () => {}),release:vi.fn(async () => {})}
    ports.push(port); return port
  })
  const controller = new RecordingController({create,complete,failed,cancelled})
  return {controller,ports,create,complete,failed,cancelled,level:(n:number)=>level(n)}
}
afterEach(() => vi.useRealTimers())
test('T-U-047 T-U-048 keeps the starting mode when either voice key finishes', async () => {
  for (const first of ['new','continue'] as const) for (const second of ['new','continue'] as const) {
    const h=harness(); const states:string[]=[]
    const off=h.controller.subscribe(() => states.push(h.controller.getSnapshot().kind))
    await h.controller.press(first)
    expect(h.controller.getSnapshot()).toMatchObject({kind:'recording',mode:first,seconds:0})
    await h.controller.press(second)
    expect(states).toContain('finalizing')
    expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({mode:first}),result,false)
    expect(h.controller.getSnapshot().kind).toBe('idle');off();h.controller.dispose()
  }
})
test('T-U-049 ignores the other recording family', async () => {
  for (const [first,other] of [['new','dictate'],['dictate','continue']] as const) {
    const h=harness();await h.controller.press(first);await h.controller.press(other)
    expect(h.create).toHaveBeenCalledTimes(1);expect(h.ports[0].finish).not.toHaveBeenCalled()
    await h.controller.cancel();h.controller.dispose()
  }
})
test('T-U-050 consumes Escape only while recording and inserts nothing on cancel', async () => {
  const h=harness()
  expect(h.controller.escape()).toBe(false)
  await h.controller.press('dictate','original target')
  expect(h.controller.escape()).toBe(true)
  await Promise.resolve()
  expect(h.ports[0].cancel).toHaveBeenCalledTimes(1)
  expect(h.complete).not.toHaveBeenCalled();expect(h.controller.getSnapshot().kind).toBe('idle')
  expect(h.controller.escape()).toBe(false);h.controller.dispose()
})
test('T-U-051 continuous silence auto-stops, quiet speech resets the clock, and auto-stop stays unsent', async () => {
  vi.useFakeTimers();const h=harness();await h.controller.press('new')
  await vi.advanceTimersByTimeAsync(119000);h.level(0.021)
  await vi.advanceTimersByTimeAsync(119000)
  expect(h.ports[0].finish).not.toHaveBeenCalled()
  h.level(0.019);await vi.advanceTimersByTimeAsync(1000)
  expect(h.ports[0].finish).toHaveBeenCalledTimes(1)
  expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({mode:'new'}),result,true)
  h.controller.dispose()
})
test('T-U-052 a new key waits for microphone release while finalization continues; timer uses whole seconds', async () => {
  vi.useFakeTimers();const h=harness();await h.controller.press('dictate','first')
  await vi.advanceTimersByTimeAsync(1999)
  expect(h.controller.getSnapshot()).toMatchObject({seconds:1})
  let release!:()=>void, finish!:(value:SpeechResult)=>void
  vi.mocked(h.ports[0].finish).mockImplementation(fn => {release=fn; return new Promise(resolve => {finish=resolve})})
  const stopping=h.controller.press('dictate')
  const next=h.controller.press('dictate','second')
  await Promise.resolve();expect(h.create).toHaveBeenCalledTimes(1)
  release();await next
  expect(h.create).toHaveBeenCalledTimes(2)
  expect(h.controller.getSnapshot()).toMatchObject({kind:'recording',target:'second'})
  finish(result);await stopping
  expect(h.controller.getSnapshot()).toMatchObject({kind:'recording',target:'second'})
  await h.controller.cancel();h.controller.dispose()
})

test('records send time before asynchronous transcription completes', async () => {
  vi.useFakeTimers();const h=harness();await h.controller.press('dictate')
  await vi.advanceTimersByTimeAsync(1000)
  const sentAt=Date.now()
  vi.mocked(h.ports[0].finish).mockImplementation(async released=>{released();await new Promise(resolve=>setTimeout(resolve,500));return result})
  const stopping=h.controller.stop();await vi.advanceTimersByTimeAsync(500);await stopping
  expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({stoppedAt:sentAt}),result,false)
  h.controller.dispose()
})

test('reports one failure when Send races a pending microphone permission rejection', async () => {
  const h=harness()
  let reject!: (error:unknown)=>void
  const pending=new Promise<void>((_resolve,fail)=>{reject=fail})
  h.create.mockImplementationOnce(()=>{
    const port={sessionId:'pending',start:()=>pending,finish:async()=>{await pending;return result},cancel:async()=>{},release:async()=>{}}
    h.ports.push(port);return port
  })
  const start=h.controller.press('dictate')
  const send=h.controller.press('dictate')
  reject({kind:'mic-blocked',reason:'Microphone blocked'})
  await Promise.all([start,send])
  expect(h.failed).toHaveBeenCalledTimes(1)
  expect(h.controller.getSnapshot().kind).toBe('idle')
  h.controller.dispose()
})

test('T-U-061 a failed preflight reports the failure without starting, and presses during it are ignored', async () => {
  const h=harness(); const states:string[]=[]
  h.controller.subscribe(() => states.push(h.controller.getSnapshot().kind))
  let answer:((failure:{kind:'not-set-up';reason:string}|null)=>void)|undefined
  const asked=async()=>{await vi.waitFor(()=>expect(answer).toBeDefined());const reply=answer!;answer=undefined;return reply}
  h.create.mockImplementation(()=>{
    const port={sessionId:String(h.ports.length),preflight:()=>new Promise<{kind:'not-set-up';reason:string}|null>(resolve=>{answer=resolve}),
      start:vi.fn(async()=>{}),finish:vi.fn(async(released:()=>void)=>{released();return result}),cancel:vi.fn(async()=>{}),release:vi.fn(async()=>{})}
    h.ports.push(port);return port
  })
  const first=h.controller.press('dictate')
  await h.controller.press('dictate')
  await vi.waitFor(()=>expect(answer).toBeDefined())
  expect(h.create).toHaveBeenCalledTimes(1)
  ;(await asked())({kind:'not-set-up',reason:'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models'});await first
  expect(h.ports[0].start).not.toHaveBeenCalled();expect(states).toStrictEqual([])
  expect(h.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({mode:'dictate'}),{kind:'not-set-up',reason:'Voice needs a speech service: a Deepgram or Groq key, or a model server with speech models'})
  const second=h.controller.press('dictate');(await asked())(null);await second
  expect(h.ports[1].start).toHaveBeenCalledTimes(1);expect(h.controller.getSnapshot().kind).toBe('recording')
  await h.controller.cancel();h.controller.dispose()
})

/** The shipped SpeechRecording behind the controller, on fake media and a stubbed bridge. */
async function shipped(level: number) {
  const { fakeMedia, FakeAudioContext, FakeMediaRecorder } = await import('./__tests__/fakeMedia')
  const { DEFAULT_SETTINGS } = await import('../../shared/types')
  vi.stubGlobal('navigator', { mediaDevices: fakeMedia() })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('AudioContext', class extends FakeAudioContext {
    createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData: (data: Float32Array) => data.fill(level) } }
  })
  const order: string[] = []; const services: string[] = []
  vi.stubGlobal('window', { electronAPI: {
    voiceKeyStatus: async () => ({ deepgram: 'stored', groq: 'stored' }), voiceMicAccess: async () => 'granted',
    voiceRequestMicAccess: async () => 'granted', voiceStart: async (opts: { chain: { service: string }[] }) => { services.push(opts.chain[0].service); return null },
    voiceAudio: async () => {}, voiceRelease: async () => {}, voiceCancel: async () => ({ partial: '' }), voiceFinalize: async () => result,
  } })
  const { SpeechRecording } = await import('./recordingPipeline')
  const { observeVoiceSounds } = await import('./tones')
  const unsubscribe = observeVoiceSounds(sound => order.push(sound))
  const settings = { ...DEFAULT_SETTINGS }
  const complete = vi.fn()
  const controller = new RecordingController({ create: mode => new SpeechRecording(settings, mode), complete, failed: vi.fn(), cancelled: vi.fn() })
  controller.subscribe(() => order.push(`state:${controller.getSnapshot().kind}`))
  return { controller, settings, order, services, complete, close: () => { unsubscribe(); controller.dispose(); vi.unstubAllGlobals() } }
}
test('T-U-027 the start tone is requested before the state becomes recording', async () => {
  const h = await shipped(0.5)
  await h.controller.press('dictate')
  expect(h.order.slice(0, 2)).toStrictEqual(['start', 'state:recording'])
  await h.controller.cancel(); h.close()
})
test('T-U-033 a service change applies from the next recording, not the current one', async () => {
  const h = await shipped(0.5)
  await h.controller.press('dictate')
  h.settings.voiceSpeechChain = [{ service: 'groq' }]
  await h.controller.press('dictate')
  expect(h.services).toStrictEqual(['deepgram'])
  expect(h.complete).toHaveBeenCalledTimes(1)
  await h.controller.press('dictate')
  expect(h.services).toStrictEqual(['deepgram', 'groq'])
  await h.controller.cancel(); h.close()
})
test('T-U-051 auto-stop plays the stop tone through the shipped recording pipeline', async () => {
  vi.useFakeTimers()
  const h = await shipped(0)
  await h.controller.press('dictate')
  await vi.advanceTimersByTimeAsync(120_100)
  expect(h.order.filter(entry => !entry.startsWith('state:'))).toStrictEqual(['start', 'stop'])
  expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dictate' }), result, true)
  h.close()
})

test('a key pressed right after Cancel waits for the cancelled turn to give up the microphone', async () => {
  const h=harness();await h.controller.press('dictate')
  let cancelled!:()=>void
  vi.mocked(h.ports[0].cancel).mockReturnValue(new Promise<void>(resolve=>{cancelled=resolve}))
  const cancelling=h.controller.cancel()
  expect(h.controller.getSnapshot().kind).toBe('idle')
  const next=h.controller.press('new')
  await Promise.resolve();await Promise.resolve()
  expect(h.create).toHaveBeenCalledTimes(1)
  cancelled();await cancelling;await next
  expect(h.create).toHaveBeenCalledTimes(2);expect(h.controller.getSnapshot()).toMatchObject({kind:'recording',mode:'new'})
  await h.controller.cancel();h.controller.dispose()
})


test.each(['new','continue','dictate'] as const)('Enter sends %s with its original target and never starts another turn', async mode => {
  const h=harness()
  expect(h.controller.send()).toBe(false)
  expect(h.create).not.toHaveBeenCalled()
  const target={original:true}
  await h.controller.press(mode,target)
  let finish!: (value:SpeechResult)=>void
  vi.mocked(h.ports[0].finish).mockImplementation(released=>{released();return new Promise(resolve=>{finish=resolve})})
  expect(h.controller.send()).toBe(true)
  expect(h.controller.getSnapshot().kind).toBe('finalizing')
  expect(h.controller.send()).toBe(false)
  expect(h.ports[0].finish).toHaveBeenCalledOnce()
  finish(result)
  await vi.waitFor(()=>expect(h.controller.getSnapshot().kind).toBe('idle'))
  expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({mode,target}),result,false)
  expect(h.controller.send()).toBe(false)
  expect(h.create).toHaveBeenCalledOnce()
  h.controller.dispose()
})
