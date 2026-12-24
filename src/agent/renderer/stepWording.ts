import { activityResult, describeToolActivity } from '../../shared/agentActivity'
import type { ExternalToolActivity } from '../../shared/externalTools/types'
import { t, type AppKey } from '../../shared/i18n'
import { canvasResource, canvasView, isCanvasTool, type CanvasIndex, type CanvasTarget } from './canvasActivity'
import type { ToolMessage } from './codingStore'
import { lowerStart, phraseForm, startsInPast, type StepForm } from './verbForms'

type Target = CanvasTarget | {kind:'file'|'web'|'artifact'|'extension'; id:string}
/** One line of a work box: `verb`, then `subject` (the thing touched, linked when it has a target), then `after`. */
export interface WorkStep {
  verb:string
  subject:string
  after?:string
  target?:Target
  calls:ToolMessage[]
}
type Wording = Omit<WorkStep,'calls'>

const LONGEST=120
const SHELL=new Set(['bash','shell','run_terminal_command'])
// Terminal calls that run nothing of their own: they join the nearest terminal line.
const TERMINAL_SIDE=new Set(['terminal_select','terminal_read','terminal_acquire','terminal_release','terminal_clear_target','terminal_list'])
const SERVICE_VERBS:Record<string,string>={get:'read',fetch:'read',create:'make'}
const UNCOUNTED=new Set(['content','data','info','information','mail','metadata','availability','access','history','media'])
const EXTENSION_ACTIONS=new Set(['add','reload','screenshot','logs','describe'])
const ARTIFACT_ACTIONS=new Set(['create','show','changes','screenshot','update'])
const CARD_ACTIONS:Record<string,string>={board_add:'add',board_move:'move',board_comment:'comment',board_edit:'edit',board_archive:'archive',board_restore:'restore'}
const CARD_TOOLS=new Set([...Object.keys(CARD_ACTIONS),'board_assign','board_set_blocked','board_link','board_unlink','board_reorder'])
const SPLIT='\u0001'

const str=(value:unknown)=>typeof value==='string' ? value : ''
const obj=(value:unknown)=>value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {}
const quoted=(text:string)=>t('agent:work.quoted',{text})
const address=(url:string)=>url.replace(/^https?:\/\//i,'')
const cut=(line:string)=>line.length>LONGEST ? line.slice(0,LONGEST-1)+'…' : line

/** Fills a `work.*` template, keeping the `{{name}}` slot apart as the line's subject. */
function fromTemplate(key:string, form:StepForm, name:string, values:Record<string,string>={}, target?:Target):Wording {
  const line=t(`agent:work.${key}.${form}` as AppKey,{...values,name:SPLIT})
  const [before,after]=line.split(SPLIT)
  if (after===undefined) return {verb:line,subject:''}
  return {verb:before.trimEnd(),subject:name,...(after?{after}:{}),...(target?{target}:{})}
}

function failedCall(call:ToolMessage) {
  const outcome=call.externalTool?.outcome
  return call.status==='error' || call.status==='denied' || outcome==='failed' || outcome==='refused' || outcome==='declined'
}

/** The agent's own description of a shell command, in the form asked for. */
function commandWording(description:unknown, form:StepForm):Wording {
  const line=str(description).trim().split('\n')[0].trim()
  if (!line) return {verb:t(`agent:work.command.${form}`),subject:''}
  if (startsInPast(line)) return {verb:form==='failed' ? t('agent:work.command.failed') : cut(line),subject:''}
  const verb=form==='failed' ? t('agent:work.failed',{action:lowerStart(line)}) : phraseForm(line,form)
  return {verb:cut(verb),subject:''}
}

/** "trash_message" in Gmail → "Trashed a message in Gmail". */
function serviceWording(tool:ExternalToolActivity, form:StepForm):Wording {
  const [first='',...rest]=tool.action.toLowerCase().split(/[_\s-]+/).filter(Boolean)
  const thing=rest.join(' ')
  const counted=thing && !/[^s]s$/.test(thing) && !UNCOUNTED.has(rest.at(-1)!)
  const action=[SERVICE_VERBS[first] ?? first, counted ? (/^[aeiou]/.test(thing)?'an ':'a ')+thing : thing].filter(Boolean).join(' ')
  const shown=form==='failed' ? action : phraseForm(action[0].toUpperCase()+action.slice(1),form)
  const line=t(thing ? 'agent:work.service.withObject' : 'agent:work.service.plain',{action:shown,service:tool.service})
  return {verb:form==='failed' ? t('agent:work.failed',{action:line}) : line,subject:''}
}

function terminalWording(call:ToolMessage, form:StepForm, sent=false):Wording|undefined {
  const args=obj(call.args)
  const panel=str(activityResult(call.result).panelName)
  const terminal=panel || t('agent:work.names.terminal')
  if (call.name==='terminal_type' && str(args.text).trim()) {
    const text=str(args.text)
    const line=cut(text.trim().split('\n')[0])
    return fromTemplate(sent || /[\r\n]$/.test(text) ? 'terminal.ran' : 'terminal.typed',form,quoted(line),{terminal})
  }
  if (call.name==='terminal_press' && str(args.key)) return fromTemplate('terminal.pressed',form,str(args.key),{terminal})
  if (TERMINAL_SIDE.has(call.name)) return panel ? fromTemplate('terminal.used',form,panel) : {verb:t(`agent:work.terminal.usedUnnamed.${form}`),subject:''}
  return undefined
}

function canvasWording(call:ToolMessage, index:CanvasIndex, form:StepForm):Wording {
  const {name}=call
  const args=obj(call.args), result=activityResult(call.result)
  const kind=name.startsWith('map_')?'map':'board'
  if (name.endsWith('_list')) return {subject:'',verb:t(`agent:work.${kind}.list.${form}`)}
  const resource=canvasResource(call,index)
  const row=canvasView(call,index).rows[0]
  const ref=str(args[kind] ?? args.name)
  const id=resource?.id || ref
  const target=row?.target ?? (id?{kind,id}:undefined)
  if (CARD_TOOLS.has(name)) {
    const cards=Array.isArray(args.cards) ? args.cards : []
    const card=str(obj(result.card).id) || str(args.card) || (cards.length===1 ? str(cards[0]) : '')
    const at=index.order.get(call.id) ?? Number.MAX_SAFE_INTEGER
    const states=index.cards.get(card) ?? []
    const title=str(obj(result.card).title) || (name==='board_add' ? str(args.title) : '')
      || (states.findLast(s=>s.at<=at) ?? states[0])?.state.title
    if (title) {
      const board=index.boards.get(resource?.id ?? '') ?? index.boards.get(str(states.at(-1)?.state.board))
      const column=str(args.column)
      const columnName=board?.columns.find(c=>c.id===column || c.name===column)?.name ?? column
      return fromTemplate(`card.${CARD_ACTIONS[name] ?? 'other'}`,form,quoted(title),{column:columnName},target)
    }
  }
  const boardName=resource?.name || ref || row?.subject || ''
  if (name==='todo_board' && result.created===true && boardName) return fromTemplate('card.made',form,boardName,{},target)
  const action=/_(read|show|history|changes|search|next|join)$/.test(name) || (name==='todo_board' && result.created!==true) ? 'read' : 'update'
  return {verb:t(`agent:work.${kind}.${action}.${form}`),subject:boardName,...(target?{target}:{})}
}

function itemWording(call:ToolMessage, index:CanvasIndex, form:StepForm):Wording|undefined {
  const args=obj(call.args), result=activityResult(call.result)
  const kind=call.name.startsWith('artifact_')?'artifact':'extension'
  const action=call.name.slice(kind.length+1)
  const known=(key:string)=>key ? index.names.get(key) : undefined
  if (kind==='extension' && action==='open') {
    const item=obj(result.item)
    const id=str(item.id) || str(args.target) || str(args.item)
    const name=str(item.name) || known(`item:${id}`)?.name
    return name ? fromTemplate('opened',form,name,{},id ? {kind:'extension',id} : undefined) : fromTemplate('opened',form,t('agent:work.names.item'))
  }
  if (kind==='extension') {
    const id=str(obj(result.extension).id) || str(args.extension) || (action==='describe' ? str(result.id) : '')
    if (!id && !EXTENSION_ACTIONS.has(action)) return undefined
    const name=str(obj(result.extension).name) || (action==='describe' ? str(result.name) : '') || known(`extension:${id}`)?.name || t('agent:work.names.extension')
    return fromTemplate(`extension.${EXTENSION_ACTIONS.has(action) ? action : 'other'}`,form,name)
  }
  const shot=str(result.path).match(/artifact-(art_[a-z0-9]+)-/i)?.[1]
  const key=str(result.id) || str(args.artifact) || str(args.id) || shot || ''
  if (!key && action!=='create') return undefined
  const entry=known(`artifact:${key}`) ?? (shot ? known(`artifact:${shot}`) : undefined)
  const name=str(result.label) || entry?.name || (action==='create' ? str(args.label) : '')
  const id=entry?.id || (str(result.id).startsWith('art_') ? str(result.id) : '')
  const template=action==='open' ? 'opened' : `artifact.${ARTIFACT_ACTIONS.has(action) ? action : 'other'}`
  return name ? fromTemplate(template,form,name,{},id ? {kind:'artifact',id} : undefined) : fromTemplate(template,form,t('agent:work.names.artifact'))
}

function browserWording(call:ToolMessage, index:CanvasIndex, form:StepForm):Wording|undefined {
  const args=obj(call.args), result=activityResult(call.result)
  const url=str(result.url) || index.pageOf.get(call.id)?.url || (/^https?:\/\//i.test(str(args.url)) ? str(args.url) : '')
  const target=url ? {kind:'web' as const,id:url} : undefined
  const page=url ? address(url) : t('agent:work.names.page')
  if (call.name==='browser_open' || call.name==='browser_navigate') return url ? fromTemplate('opened',form,page,{},target) : undefined
  if (call.name==='browser_read') return fromTemplate('web.read',form,page,{},target)
  if (call.name==='browser_search') return fromTemplate('web.search',form,page,{query:quoted(str(args.query))},target)
  return undefined
}

/** A tool CoOperate has no wording for: "Used {extension}" when the chat installed the extension that adds it. */
function unwordedTool(name:string, index:CanvasIndex, form:StepForm):Wording {
  const tool=name.toLowerCase().replace(/-/g,'_')
  for (const [key,{id,name:extension}] of index.names) {
    const slug=id.toLowerCase().replace(/-/g,'_')
    if (key.startsWith('extension:') && (tool===slug || tool.startsWith(slug+'_'))) return fromTemplate('tool.named',form,extension)
  }
  return {verb:t(`agent:work.tool.unnamed.${form}`),subject:''}
}

function wording(call:ToolMessage, index:CanvasIndex, form:StepForm):Wording {
  const {name}=call
  const args=obj(call.args)
  if (call.externalTool) return serviceWording(call.externalTool,form)
  if (SHELL.has(name)) return commandWording(args.description,form)
  if (isCanvasTool(name)) return canvasWording(call,index,form)
  const special=name.startsWith('terminal_') ? terminalWording(call,form)
    : name.startsWith('browser_') ? browserWording(call,index,form)
    : /^(artifact|extension)_/.test(name) ? itemWording(call,index,form) : undefined
  if (special) return special
  const description=describeToolActivity(name,args,call.result)
  if (typeof args.url==='string' && /^https?:\/\//i.test(args.url)) return fromTemplate('opened',form,address(args.url),{},{kind:'web',id:args.url})
  if (description.unworded) return unwordedTool(name,index,form)
  const verb=form==='live' ? description.runningVerb : form==='done' ? description.doneVerb
    : t('agent:work.failed',{action:description.baseVerb ?? lowerStart(description.doneVerb)})
  return {verb,subject:description.subject,...(description.path?{target:{kind:'file' as const,id:description.path}}:{})}
}

export function stepWording(call:ToolMessage, index:CanvasIndex, live=false):WorkStep {
  return {calls:[call],...wording(call,index,live ? 'live' : failedCall(call) ? 'failed' : 'done')}
}

/** The line as plain text, for places that show it without links. */
export function stepText(step:Pick<WorkStep,'verb'|'subject'|'after'>) {
  return `${step.verb}${step.subject ? ` ${step.subject}` : ''}${step.after ?? ''}`
}

const isEnter=(call:ToolMessage)=>call.name==='terminal_press' && /^(enter|return)$/i.test(str(obj(call.args).key))
const panelOf=(call:ToolMessage)=>str(activityResult(call.result).panelId) || str(activityResult(call.result).panelName)

export function workSteps(tools:ToolMessage[],index:CanvasIndex) {
  const steps:WorkStep[]=[]
  const byKey=new Map<string,WorkStep>()
  const add=(step:WorkStep)=>{
    const key=JSON.stringify([stepText(step),step.target ?? null])
    const previous=byKey.get(key)
    if (previous) { previous.calls.push(...step.calls); return previous }
    byKey.set(key,step)
    steps.push(step)
    return step
  }
  // Terminal side calls wait for the next terminal line, or join the last one.
  let waiting:ToolMessage[]=[]
  let waitingAt=0
  let lastTerminal:WorkStep|undefined
  let typed:{step:WorkStep;call:ToolMessage}|undefined
  for (const tool of tools) {
    if (TERMINAL_SIDE.has(tool.name)) {
      if (!waiting.length) waitingAt=steps.length
      waiting.push(tool)
      continue
    }
    if (isEnter(tool) && typed && panelOf(typed.call)===panelOf(tool)) {
      const form=failedCall(typed.call) || failedCall(tool) ? 'failed' : 'done'
      Object.assign(typed.step,terminalWording(typed.call,form,true))
      typed.step.calls.push(tool)
      typed=undefined
      continue
    }
    const step=add(stepWording(tool,index))
    if (tool.name.startsWith('terminal_')) {
      step.calls.unshift(...waiting)
      waiting=[]
      lastTerminal=step
      typed=tool.name==='terminal_type' && !/[\r\n]$/.test(str(obj(tool.args).text)) ? {step,call:tool} : undefined
    }
  }
  if (waiting.length && lastTerminal) lastTerminal.calls.push(...waiting)
  else if (waiting.length) {
    const before=steps.length
    for (const tool of waiting) add(stepWording(tool,index))
    steps.splice(waitingAt,0,...steps.splice(before))
  }
  const order=new Map(tools.map((tool,at)=>[tool.id,at]))
  for (const step of steps) step.calls.sort((a,b)=>(order.get(a.id) ?? 0)-(order.get(b.id) ?? 0))
  return steps
}
