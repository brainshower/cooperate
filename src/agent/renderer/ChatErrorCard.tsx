import {useContext,useEffect,useRef,useState,type ReactNode,type ButtonHTMLAttributes} from 'react'
import {CircleNotch,Warning} from '@phosphor-icons/react'
import type {CateAgentModelRef} from '../../shared/types'
import type {AgentErrorCode} from '../../shared/agentErrorMessage'
import {modelCompanyName,modelSubscriptionName} from '../../shared/modelPaymentLabel'
import {useT} from '../../renderer/i18n'
import {useUIStore} from '../../renderer/stores/uiStore'
import {SecondaryButton} from '../../renderer/settings/SettingsComponents'
import {btn} from '../../renderer/ui/Modal'
import {ModelFailureContext} from './ModelFailureContext'
import type {FailurePlace} from '../../shared/modelServerPlace'
import {serverNetworkBlockLine,unreachableSentence} from './modelServerUnreachable'
import {KeyField,type KeyFieldState} from '../../renderer/settings/connections/KeyField'

export function FailurePrimaryButton(props:ButtonHTMLAttributes<HTMLButtonElement>){
 return <button type="button" {...props} className={`${btn.primary} !h-7 !px-2.5 !text-[12.5px] ${props.className??''}`}/>
}
export function ChatFailureCard({children,actions,icon=true,lead,below}:{children:ReactNode;actions:ReactNode;icon?:boolean;lead?:ReactNode;below?:ReactNode}){
 // The text keeps 14rem before the actions wrap below it, so a narrow panel never squeezes it (DGAP-011).
 return <div
  role="alert"
  className="flex flex-wrap items-center gap-3 px-[14px] py-3 rounded-[10px] border text-[13.5px] leading-[20.25px] text-primary"
  style={{
   background:'color-mix(in srgb, var(--status-waiting) 10%, transparent)',
   borderColor:'color-mix(in srgb, var(--status-waiting) 35%, transparent)',
  }}
 >
  {lead??(icon&&<Warning size={15} aria-hidden className="shrink-0 text-status-waiting"/>)}
  <span className="basis-[14rem] grow min-w-0">{children}</span><div className="flex shrink-0 items-center gap-3">{actions}</div>
  {below}
 </div>
}
export function ChatErrorCard({code,id,model,place}:{code:AgentErrorCode;id:string;model?:CateAgentModelRef;place?:FailurePlace}){
 const t=useT(),actions=useContext(ModelFailureContext)
 // The agent's connection to the server dropped (REQ-013, C-7): the server is
 // named, and Retry resends once the workspace is connected again.
 if(code==='connectionDropped') return <ChatFailureCard actions={
  <SecondaryButton disabled={actions?.connected===false} onClick={()=>actions?.retry(id,false)}>{t('settings:connections.retry')}</SecondaryButton>
 }>
  {t('agent:errors.connectionDropped',{server:place?.server??''})}
 </ChatFailureCard>
 if(!model) return null
 if(code==='authFailed'&&actions?.workspaceId&&model.method!=='custom') return <AuthFailedCard id={id} model={model} place={place} workspaceId={actions.workspaceId}/>
 return <ShippedErrorCard code={code} id={id} model={model} place={place}/>
}

type ServerSignIn={server:string;serverHas:boolean;localKey:boolean}

/**
 * Before a chat on a joined server can start (Always-On Server REQ-012 AC2, C-12):
 * the server has no usable sign-in or key for the chosen model, so the composer
 * shows the same row a failed turn would, about the server. Signing the server in
 * releases the chat by itself (the server's sign-ins change); Switch model opens
 * the model picker.
 */
export function ServerSignInRow({model,workspaceId,onSwitchModel,onSentence}:{model:CateAgentModelRef;workspaceId:string;onSwitchModel:()=>void;
 /** The row's sentence, for the held composer to repeat (DGAP-004). */
 onSentence?:(sentence:string)=>void}){
 return <ModelFailureContext.Provider value={{connected:true,workspaceId,retry:(_id,switchModel)=>{if(switchModel)onSwitchModel()}}}>
  <AuthFailedCard id="" model={model} workspaceId={workspaceId} onSentence={onSentence}/>
 </ModelFailureContext.Provider>
}

/**
 * A sign-in or key a chat needs (Always-On Server REQ-012 AC2–AC4, C-12). In a
 * workspace joined to a server app the agent uses the server's sign-ins, so the
 * row is about the server, on every screen showing the chat: sign the server in
 * (the page opens on this computer), or lend it this computer's API key when the
 * person says so. Elsewhere the shipped row.
 */
function AuthFailedCard({id,model,place,workspaceId,onSentence}:{id:string;model:CateAgentModelRef;place?:FailurePlace;workspaceId:string;onSentence?:(sentence:string)=>void}){
 const t=useT(),actions=useContext(ModelFailureContext)
 const [state,setState]=useState<ServerSignIn|null|undefined>(undefined)
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false)
 useEffect(()=>{
  let live=true
  const ask=()=>{void window.electronAPI.serveSignInState(workspaceId,model.provider).then(next=>{if(live)setState(next)},()=>{if(live)setState(null)})}
  ask()
  const stop=window.electronAPI.onAuthChanged(ask)
  return ()=>{live=false;stop()}
 },[workspaceId,model.provider])
 const company=modelCompanyName(model),subscription=modelSubscriptionName(model)
 // The sentence the row says, as each branch below fills it.
 const sentence=state===undefined?undefined
  :state===null?t(model.method==='oauth'?'agent:modelFailure.expired':'agent:modelFailure.key',{company,subscription})
  :model.method==='oauth'?t(state.serverHas?'agent:modelFailure.serverExpired':'agent:modelFailure.serverNotSignedIn',{server:state.server,subscription})
  :state.serverHas||!state.localKey?t(state.serverHas?'agent:modelFailure.serverKeyRejected':'agent:modelFailure.serverNoKey',{server:state.server,company})
  :t('agent:modelFailure.serverKeyOffer',{server:state.server,company})
 useEffect(()=>{if(sentence)onSentence?.(sentence)},[sentence,onSentence])
 if(state===undefined) return null
 if(state===null) return <ShippedErrorCard code="authFailed" id={id} model={model} place={place}/>
 const server=state.server
 const switchModel=(primary:boolean)=>primary
  ?<FailurePrimaryButton onClick={event=>{event.stopPropagation();actions?.retry(id,true)}}>{t('agent:modelFailure.switch')}</FailurePrimaryButton>
  :<SecondaryButton onClick={event=>{event.stopPropagation();actions?.retry(id,true)}}>{t('agent:modelFailure.switch')}</SecondaryButton>
 if(model.method!=='oauth'&&(state.serverHas||!state.localKey)){
  // No key the server can use, and none here to lend (or the server's was
  // refused): type one for the server, saved there only (REQ-012 AC7).
  return <ServerKeyCard id={id} model={model} workspaceId={workspaceId} server={server} company={company} rejected={state.serverHas} switchModel={switchModel(false)}/>
 }
 if(model.method==='oauth'){
  const signIn=()=>{
   setBusy(true);setFailed(false)
   void window.electronAPI.serveSignIn(workspaceId,model.provider).then(done=>{setBusy(false);if(done)actions?.retry(id,false)},()=>{setBusy(false);setFailed(true)})
  }
  if(busy) return <ChatFailureCard lead={<CircleNotch size={15} aria-hidden className="shrink-0 animate-spin text-status-waiting"/>} actions={
   <button type="button" className="text-link" onClick={()=>void window.electronAPI.serveSignInAgain(model.provider)}>{t('settings:connections.openAgain')}</button>
  }>{t('settings:connections.signingIn')}</ChatFailureCard>
  return <ChatFailureCard actions={<FailurePrimaryButton onClick={signIn}>{t('agent:modelFailure.signInServer')}</FailurePrimaryButton>}>
   {t(state.serverHas?'agent:modelFailure.serverExpired':'agent:modelFailure.serverNotSignedIn',{server,subscription})}
   {failed&&` ${t('settings:connections.signInFailed')}`}
  </ChatFailureCard>
 }
 const useKey=()=>{
  setBusy(true)
  void window.electronAPI.serveUseKeyThere(workspaceId,model.provider).then(done=>{setBusy(false);if(done)actions?.retry(id,false)},()=>setBusy(false))
 }
 return <ChatFailureCard actions={<>
  <FailurePrimaryButton disabled={busy} onClick={useKey}>{t('agent:modelFailure.useKeyThere')}</FailurePrimaryButton>
  {switchModel(false)}
 </>}>{t('agent:modelFailure.serverKeyOffer',{server,company})}</ChatFailureCard>
}

/** The row's "Add a key for the server…" and the shipped Connections key field it
 *  opens, aimed at the server (Build Spec C-12, "The server key field"). */
function ServerKeyCard({id,model,workspaceId,server,company,rejected,switchModel}:{id:string;model:CateAgentModelRef;workspaceId:string;server:string;company:string;rejected:boolean;switchModel:ReactNode}){
 const t=useT(),actions=useContext(ModelFailureContext)
 const [open,setOpen]=useState(false),[value,setValue]=useState(''),[visible,setVisible]=useState(false)
 const [fieldState,setFieldState]=useState<KeyFieldState>('idle')
 const run=useRef(0)
 const close=()=>{run.current+=1;setOpen(false);setValue('');setVisible(false);setFieldState('idle')}
 const save=(skipCheck?:boolean)=>{
  const key=value.trim()
  if(!key) return
  const mine=++run.current
  setFieldState('saving')
  void window.electronAPI.serveSaveKeyThere(workspaceId,model.provider,key,skipCheck).then(answer=>{
   if(run.current!==mine) return
   if('result' in answer&&answer.result==='saved'){close();actions?.retry(id,false);return}
   setFieldState('result' in answer?(answer.result==='rejected'?'rejected':answer.result==='unreachable'?'unreachable':'idle'):'failed')
  },()=>{if(run.current===mine)setFieldState('failed')})
 }
 return <ChatFailureCard
  actions={open?null:<>
   <FailurePrimaryButton onClick={event=>{event.stopPropagation();setOpen(true)}}>{t('agent:modelFailure.addKeyServer')}</FailurePrimaryButton>
   {switchModel}
  </>}
  below={open&&<div data-server-key-field style={{flexBasis:'100%'}}>
   <KeyField name={company} token={false} value={value} visible={visible} state={fieldState}
    onChange={next=>{setValue(next);if(fieldState==='rejected')setFieldState('idle')}}
    onVisible={()=>setVisible(shown=>!shown)} onSave={save} onCancel={close}
    caption={t('agent:modelFailure.serverKeyCaption',{server})}/>
  </div>}
 >{t(rejected?'agent:modelFailure.serverKeyRejected':'agent:modelFailure.serverNoKey',{server,company})}</ChatFailureCard>
}

/** Settings › Connections at the model's provider, starting its sign-in for a subscription. */
export function openConnectionsFor(model:Pick<CateAgentModelRef,'provider'|'method'>):void{
 const oauth=model.method==='oauth'
 useUIStore.getState().openSettings({
  screen:'global',section:'connections',
  anchor:oauth&&model.provider!=='anthropic'?`${model.provider}-subscription`:model.provider,
  startSignIn:oauth,
 })
}

function ShippedErrorCard({code,id,model,place}:{code:AgentErrorCode;id:string;model:CateAgentModelRef;place?:FailurePlace}){
 const t=useT(),actions=useContext(ModelFailureContext)
 const company=modelCompanyName(model),oauth=model.method==='oauth'
 const subscription=modelSubscriptionName(model)
 const openConnections=()=>openConnectionsFor(model)
 // A remote workspace's model server is reached from the server (REQ-014, C-8):
 // name the server and the address it couldn't reach, or the provider.
 const unreachable=unreachableSentence(t,model,place,true)
 const blockLine=code==='providerUnreachable'?serverNetworkBlockLine(t,place):undefined
 return <ChatFailureCard actions={code==='authFailed'
  ?<FailurePrimaryButton onClick={openConnections}>
   {t(oauth?'agent:modelFailure.signIn':'agent:modelFailure.connections')}
  </FailurePrimaryButton>
  :<>
  {code==='providerUnreachable'&&<SecondaryButton onClick={()=>actions?.retry(id,false)}>{t('settings:connections.retry')}</SecondaryButton>}
  {code==='providerUnreachable'
   ? <SecondaryButton onClick={event=>{event.stopPropagation();actions?.retry(id,true)}}>{t('agent:modelFailure.switch')}</SecondaryButton>
   : <FailurePrimaryButton onClick={event=>{event.stopPropagation();actions?.retry(id,true)}}>{t('agent:modelFailure.switch')}</FailurePrimaryButton>}

 </>}>
  {code==='authFailed'
   ?t(oauth?'agent:modelFailure.expired':'agent:modelFailure.key',{company,subscription})
   :code==='planLimit'
    ?t(oauth?'agent:modelFailure.planLimit':'agent:modelFailure.keyLimit',{company,subscription})
    :unreachable}
  {blockLine&&<span className="block" data-network-block-line>{blockLine}</span>}
 </ChatFailureCard>
}
