import { create } from 'zustand'
import type { VoiceAction } from '../../shared/shortcutPlatform'
import type { GuestDictationRequest, SpeechFailure, SpeechResult, SpeechWords, VoiceTurnRow } from '../../shared/voice'
import { speechEntryModel, shownSpeechOutcome, speechRecoveryNotice, speechWordsText } from '../../shared/voice'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { computeTerminalHasFocus } from '../hooks/useShortcuts'
import { RecordingController, type RecordingTurn } from './recordingController'
import { SpeechRecording } from './recordingPipeline'
import { playTone } from './tones'
import { captureDictationTarget, editableField, type DictationTarget } from './dictation/target'
import { insertDictation } from './dictation/insert'
import { startLiveInsert, type LiveInsert } from './dictation/liveInsert'
import { useLiveWords } from './liveWords'
import { appendDictationText } from './dictation/DictationPopup'
import { t } from '../../shared/i18n'

export interface TurnContext { workspaceId:string; target:DictationTarget | null; guestTargetId?:string; /** Set by the voice-mode bridge for a ⌘⌃S / ⌘⌃X recording. */ voice?:unknown }
export type VoiceRecordingTurn = RecordingTurn<TurnContext>
interface FailureContext { turn:RecordingTurn<TurnContext>;failure:SpeechFailure }
interface PendingDictation { sessionId: string; since: number; element?: HTMLElement }
/** Dictation's own surfaces only. Voice mode shows nothing here: its recording
 *  card, its words and its failures belong to the Voice view (REQ-022, REQ-030). */
interface VoiceUIState {
  text:string; error:FailureContext | null; empty:boolean; retrying:boolean; notice:string | null
  pendingDictations: PendingDictation[]
  /** Words as you speak with nowhere to type them: the pill shows the latest (Build Spec C-10). */
  pillWords:string
}
/** Voice mode lives in the Voice view; this is how a finished recording reaches
 *  it. The main window registers one. A window without one (a detached dock
 *  window) has no voice mode: the two keys do nothing there. */
export interface VoiceModeBridge {
  /** Key-down. Takes the capture first, synchronously; null means do not record. */
  begin(mode:'new' | 'continue',workspaceId:string):Promise<unknown | null>
  completed(turn:VoiceRecordingTurn,result:SpeechResult,autoStopped:boolean):Promise<void>
  failed(turn:VoiceRecordingTurn,failure:SpeechFailure):Promise<void>
  cancelled(turn:VoiceRecordingTurn):Promise<void>
}
let bridge:VoiceModeBridge | null=null
export function setVoiceModeBridge(next:VoiceModeBridge | null):void { bridge=next }
export const useVoiceUIStore=create<VoiceUIState>(()=>({text:'',error:null,empty:false,retrying:false,notice:null,pendingDictations:[],pillWords:''}))

// -----------------------------------------------------------------------------
// Words as you speak in dictation (Build Spec C-09, C-10): typed at the cursor while the person
// speaks and replaced by the final text, or, with nowhere to type, shown in the pill.

type LiveRun =
  | { kind:'local'; insert:LiveInsert; lost?:boolean }
  | { kind:'guest'; id:string; lost?:boolean; queue:Promise<unknown> }
  | { kind:'none'; lost?:boolean }
const liveRuns=new Map<string,LiveRun>()
function liveRunFor(sessionId:string,context:TurnContext | undefined):LiveRun {
  let run=liveRuns.get(sessionId)
  if(!run) {
    run=context?.guestTargetId ? {kind:'guest',id:context.guestTargetId,queue:Promise.resolve()}
      : context?.target ? {kind:'local',insert:startLiveInsert(context.target)} : {kind:'none'}
    liveRuns.set(sessionId,run)
  }
  return run
}
function showLiveWords(words:SpeechWords):void {
  const state=voiceController.getSnapshot()
  // Only the dictation being recorded types; words for anything else wait for its final text.
  if(state.kind!=='recording' || state.mode!=='dictate' || state.sessionId!==words.sessionId) return
  const run=liveRunFor(words.sessionId,state.target)
  const text=speechWordsText(words)
  if(!text) return
  if(run.kind==='local' && !run.lost) run.lost=!run.insert.update(words)
  if(run.kind==='guest' && !run.lost) {
    // The page gets the colour resolved here, and how much of the end may still change (Build Spec C-09).
    const tail=words.unsettled.trim().length
    const tint=getComputedStyle(document.documentElement).getPropertyValue('--voice-dictate').trim()
    const request:GuestDictationRequest={id:run.id,action:'live',text,...(tail && tint?{tail,tint}:{})}
    run.queue=run.queue.then(async()=>{ if(!run.lost && !await guestTarget(request)) { run.lost=true; useVoiceUIStore.setState({pillWords:text}) } })
  }
  // Nowhere to type, or the box went away or was changed: the pill shows the words.
  if(run.kind==='none' || run.lost) useVoiceUIStore.setState({pillWords:text})
}
useLiveWords.subscribe((state,previous)=>{
  for(const [sessionId,words] of Object.entries(state.bySession)) if(previous.bySession[sessionId]!==words) showLiveWords(words)
})
/** The turn's live run, done with: the caller settles it. */
function takeLiveRun(sessionId:string):LiveRun | undefined {
  const run=liveRuns.get(sessionId)
  liveRuns.delete(sessionId)
  return run
}
/** Takes away the words typed for a turn that ends with no final text (cancel, close, discard). */
function clearLiveRun(sessionId:string):void {
  const run=takeLiveRun(sessionId)
  if(run?.kind==='local') run.insert.clear()
  // A guest's run is taken away by releasing its target.
}
export function usePendingDictation(field: { readonly current: HTMLElement | null }): boolean {
  return useVoiceUIStore(state => state.pendingDictations.some(turn => turn.element === field.current))
}

function startDictationProgress(turn: VoiceRecordingTurn, since: number) {
  const target = turn.target?.target
  const element = target && 'element' in target ? target.element : undefined
  useVoiceUIStore.setState(state => ({ pendingDictations: [...state.pendingDictations, { sessionId: turn.sessionId, since, element }] }))
}

function finishDictationProgress(turn: VoiceRecordingTurn, update?: (state: VoiceUIState) => Partial<VoiceUIState>) {
  useVoiceUIStore.setState(state => ({
    ...update?.(state),
    pendingDictations: state.pendingDictations.filter(pending => pending.sessionId !== turn.sessionId),
  }))
}
let noticeTimer:ReturnType<typeof setTimeout> | undefined
let emptyTimer:ReturnType<typeof setTimeout> | undefined
export type VoiceKeySource = 'renderer' | 'menu' | 'guest'
const keyDeliveries:Record<string,number>={}
export const voiceKeyDeliveries=():Record<string,number>=>({...keyDeliveries})
export function voiceTurnSettings(turn:RecordingTurn<TurnContext>) { return settingsFor(turn) }
function settingsFor(turn:RecordingTurn<TurnContext>) { return (turn.recording as SpeechRecording).settings ?? useSettingsStore.getState() }
function failedTone(turn:RecordingTurn<TurnContext>) {
  const settings=settingsFor(turn)
  playTone('failed',{enabled:settings.voiceSoundsEnabled,chime:settings.voiceFinishedChime})
}
async function logTurn(turn:RecordingTurn<TurnContext>,outcome:VoiceTurnRow['outcome'],result?:SpeechResult,failure?:SpeechFailure) {
  if(!turn.target?.workspaceId) return
  const primary=settingsFor(turn).voiceSpeechChain[0]
  const service=result?.service ?? failure?.service ?? primary.service
  const serviceLabel=result?.serviceLabel ?? failure?.serviceLabel
  const row:VoiceTurnRow={v:1,at:new Date(turn.stoppedAt ?? turn.startedAt).toISOString(),mode:turn.mode,service,...(serviceLabel?{sttServiceLabel:serviceLabel}:{}),
    sttModel:result?.model ?? (service===primary.service ? speechEntryModel(primary) : speechEntryModel({service})),
    transcript:result?.transcript ?? '',context:null,timings:{audioMs:result?.audioMs ?? Math.max(0,Date.now()-turn.startedAt),
      ...(result?.firstWordMs!==undefined?{firstWordMs:result.firstWordMs}:{}),...(result?{finalizeMs:result.finalizeMs}:{})},outcome,
    ...(failure?{failure:failure.kind}:{}),...((result?.attempts ?? failure?.attempts)?{attempts:result?.attempts ?? failure?.attempts}:{})}
  try { await window.electronAPI.voiceLogTurn({workspaceId:turn.target.workspaceId,row}) } catch { /* Main logs disk failures; the turn remains usable. */ }
}
const SETUP_FAILURES:SpeechFailure['kind'][]=['not-set-up','mic-blocked']
async function guestTarget(request: GuestDictationRequest): Promise<boolean> {
  try { return await window.electronAPI.voiceGuestTarget(request) } catch { return false }
}
function releaseGuestTarget(context?: TurnContext): void {
  if (context?.guestTargetId) void guestTarget({id:context.guestTargetId,action:'release'})
}
function discardFailedTurn(turn: RecordingTurn<TurnContext>): void {
  clearLiveRun(turn.sessionId)
  releaseGuestTarget(turn.target)
  void turn.recording.release()
}
/** A finished turn retires its own failure, and any setup failure: a recording
 *  that produced a result proves the key and the microphone work (GAP-014). */
function errorAfter(turn:RecordingTurn<TurnContext>,error:FailureContext | null):FailureContext | null {
  if(!error || error.turn===turn) return null
  if(!SETUP_FAILURES.includes(error.failure.kind)) return error
  discardFailedTurn(error.turn);return null
}
async function completed(turn:RecordingTurn<TurnContext>,result:SpeechResult,autoStopped:boolean) {
  useVoiceUIStore.setState(state=>({error:errorAfter(turn,state.error)}))
  if(turn.mode!=='dictate') {
    // The conversation bridge takes the words; it releases the audio once the
    // agent has them (INV-02).
    if(bridge) await bridge.completed(turn,result,autoStopped)
    else await turn.recording.release()
    return
  }
  if(!result.transcript.trim()) {
    clearLiveRun(turn.sessionId)
    releaseGuestTarget(turn.target)
    failedTone(turn);clearTimeout(emptyTimer)
    finishDictationProgress(turn, () => ({empty:true}))
    emptyTimer=setTimeout(()=>useVoiceUIStore.setState({empty:false,notice:null}),3000)
    await logTurn(turn,'empty',result);await turn.recording.release();return
  }
  const notice = speechRecoveryNotice(result)
  if (notice) {
    useVoiceUIStore.setState({notice})
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => useVoiceUIStore.setState({notice:null}), 5000)
  }
  const guestTargetId=turn.target?.guestTargetId
  // The final text replaces the words typed as you spoke, as one edit (the guest's own script
  // replaces its run); a run that was lost leaves the text to the pop-up.
  const run=takeLiveRun(turn.sessionId)
  if(run?.kind==='guest') await run.queue
  const inserted=guestTargetId
    ? await guestTarget({id:guestTargetId,action:'insert',text:result.transcript})
    : run?.kind==='local' ? run.insert.finish(result.transcript) : insertDictation(turn.target?.target,result.transcript)
  finishDictationProgress(turn, state => inserted ? {} : {text:appendDictationText(state.text,result.transcript)})
  await logTurn(turn,autoStopped?'auto-stopped':inserted?'inserted':'popup',result)
  await turn.recording.release()
}
async function failed(turn:RecordingTurn<TurnContext>,failure:SpeechFailure) {
  failedTone(turn)
  // A voice-mode failure is a strip in the Voice view, never the dictation pop-up.
  if(turn.mode!=='dictate') {
    if(bridge) await bridge.failed(turn,failure)
    else await turn.recording.release()
    return
  }
  const previous=useVoiceUIStore.getState().error
  if(previous && previous.turn!==turn) {
    finishDictationProgress(previous.turn)
    discardFailedTurn(previous.turn)
  }
  if(SETUP_FAILURES.includes(failure.kind)) releaseGuestTarget(turn.target)
  finishDictationProgress(turn, () => ({error:{turn,failure},retrying:false}))
  await logTurn(turn,'failed',undefined,failure)
}
export const voiceController=new RecordingController<TurnContext>({
  create:mode=>new SpeechRecording(useSettingsStore.getState(),mode),complete:completed,failed,
  stopping:turn=>{if(turn.mode==='dictate') {useVoiceUIStore.setState({pillWords:''});startDictationProgress(turn,turn.stoppedAt ?? Date.now())}},
  discardTarget:releaseGuestTarget,
  cancelled:async turn=>{
    // Cancel takes away the words typed as you spoke.
    useVoiceUIStore.setState({pillWords:''})
    clearLiveRun(turn.sessionId)
    releaseGuestTarget(turn.target)
    if(turn.mode==='dictate') {await logTurn(turn,'cancelled');await turn.recording.release();return}
    if(bridge) await bridge.cancelled(turn)
    else await turn.recording.release()
  },
})
export function runVoiceAction(action:VoiceAction,fromGuest=false, source:VoiceKeySource=fromGuest?'guest':'renderer',guestTargetId?:string):Promise<void> {
  const delivery=`${action}:${source}`
  keyDeliveries[delivery]=(keyDeliveries[delivery] ?? 0)+1
  const mode=action==='dictate'?'dictate':action==='voiceNew'?'new':'continue'
  const type=new URLSearchParams(window.location.search).get('type')
  if(mode!=='dictate' && ((type && type!=='main') || !bridge)) return Promise.resolve()
  const workspaceId=useAppStore.getState().selectedWorkspaceId
  if(mode!=='dictate') return runVoiceMode(mode,workspaceId)
  if(guestTargetId) void guestTarget({id:guestTargetId,action:'retain'})
  // A real sidebar field can retain a stale terminal panel pointer; DOM focus wins.
  const active=document.activeElement
  const nativeField=editableField(active) && !active.closest('.xterm,.xterm-helper-textarea')
  const target=captureDictationTarget({workspaceId,
    terminalFocused:!nativeField && computeTerminalHasFocus(),guestFocused:fromGuest || !document.hasFocus()})
  clearTimeout(emptyTimer);useVoiceUIStore.setState({empty:false,notice:null,pillWords:''})
  return voiceController.press(mode,{workspaceId,target,guestTargetId})
}
/** ⌘⌃S / ⌘⌃X. A press while a voice recording runs sends it; a press with none
 *  starts one, and the bridge takes the capture before anything else happens. */
async function runVoiceMode(mode:'new' | 'continue',workspaceId:string):Promise<void> {
  const state=voiceController.getSnapshot()
  if(state.kind==='recording') return voiceController.press(mode)
  const voice=await bridge!.begin(mode,workspaceId)
  if(voice===null) return
  clearTimeout(emptyTimer);useVoiceUIStore.setState({empty:false,notice:null})
  return voiceController.press(mode,{workspaceId,target:null,voice})
}
export async function retryDictation():Promise<void> {
  const state=useVoiceUIStore.getState(),error=state.error
  if(!error || state.retrying) return
  startDictationProgress(error.turn, Date.now())
  useVoiceUIStore.setState({retrying:true})
  try {
    const result=shownSpeechOutcome(await window.electronAPI.voiceRetry({sessionId:error.turn.sessionId}))
    if(useVoiceUIStore.getState().error!==error) return
    if('kind' in result) {failedTone(error.turn);finishDictationProgress(error.turn,()=>({error:{...error,failure:result}}))}
    else await completed(error.turn,result,false)
  } catch {
    if(useVoiceUIStore.getState().error===error) finishDictationProgress(error.turn,()=>({error:{...error,failure:{kind:'network',reason:t('context:dictation.failure.recordingUnavailable')}}}))
  } finally {
    const current = useVoiceUIStore.getState().error
    if (!current || current.turn === error.turn) useVoiceUIStore.setState({retrying:false})
  }
}
export function closeDictation():void {
  const error=useVoiceUIStore.getState().error
  if(error) {
    finishDictationProgress(error.turn)
    discardFailedTurn(error.turn)
  }
  clearTimeout(noticeTimer)
  useVoiceUIStore.setState({text:'',error:null,retrying:false,notice:null})
}
export function disposeVoiceRuntime():void {
  for(const sessionId of [...liveRuns.keys()]) clearLiveRun(sessionId)
  clearTimeout(emptyTimer);voiceController.dispose();closeDictation();useVoiceUIStore.setState({pendingDictations:[],pillWords:''})
}
