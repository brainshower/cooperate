import { BRAND } from '../../shared/brand'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { runInSandbox } from './extensionSandbox'
import { SourceError, sourceText } from '../sources/fileSafety'

// Builds the entry module an action or a rule hook runs as, inside the sandbox
// (extensionSandbox.ts). Only JSON text goes in; the reply comes out as JSON text.

// This code runs inside the extension realm, including its mutation traps.
function readOnlyTree(value: unknown, refuse: () => never): unknown {
  if (value === null || typeof value !== 'object') return value
  const tree = value as Record<string, unknown>
  for (const key of Object.keys(tree)) tree[key] = readOnlyTree(tree[key], refuse)
  return new Proxy(tree, {
    set: refuse, deleteProperty: refuse, defineProperty: refuse,
    setPrototypeOf: refuse, preventExtensions: refuse,
  })
}

function entryProgram(payload: Record<string, unknown>, rule?: string, evaluate?: string, ruleModule?: string): string {
  const data = JSON.stringify(JSON.stringify(payload))
  return (rule ? [
    'import rules from ' + JSON.stringify('./' + (ruleModule || ('sources/' + rule + '.rules.mjs'))),
    'let attemptedWrite = false',
    'const refuse = () => { attemptedWrite = true; throw new TypeError(' + JSON.stringify(sourceText({ key: 'sources:sandbox.ruleReadOnly' })) + ') }',
    'const rows = (' + readOnlyTree.toString() + ')(JSON.parse(' + data + '), refuse)',
    'const evaluate = (' + evaluate + ')',
    'const value = evaluate(' + JSON.stringify(rule) + ',rules,rows)',
    'const reply = JSON.stringify(attemptedWrite ? {ok:false,code:"changed-outside",message:' + JSON.stringify(sourceText({ key: 'sources:sandbox.ruleWrote' })) + '} : {ok:true,value})',
    'export {reply}',
  ] : [
    "import actions from './actions.mjs'",
    'const {name,input,ctx,sources,servers=[]} = JSON.parse(' + data + ')',
    'const checked = new Set()',
    'const readers = Object.fromEntries(Object.entries(sources).map(([id,data]) => [id, Object.fromEntries(Object.entries(data).map(([method,value]) => [method, () => structured(value)]))]))',
    'for(const [id,d] of Object.entries(sources)) { if(d.canFind) readers[id].find=value=>readTool(id,"find",{value}); if(d.recordKinds) readers[id].read=(o={})=>structured(o.kind ? (d.recordKinds[o.kind]??[]) : d.read); delete readers[id].canFind; delete readers[id].recordKinds }',
    'for(const [id,d] of Object.entries(sources)) if (Array.isArray(d.check)) readers[id].check=()=>{checked.add(id);return structured(d.check)}',
    'for(const id of servers) readers[id]={call:(tool,args)=>readTool(id,tool,args)}',
    'const structured = value => JSON.parse(JSON.stringify(value))',
    'let reply',
    'try { reply = JSON.stringify({ok:true,value:await actions[name](input,readers,ctx),checked:[...checked]}) }',
    'catch (error) { reply = JSON.stringify({ok:false,code:String(error?.code ?? "unexpected"),message:String(error?.message ?? error),details:error?.details}) }',
    'export {reply}',
  ]).join('\n')
}

export type ReadTool=(source:string,tool:string,input:Record<string,unknown>)=>Promise<unknown>
export async function executeActionModule(folder: string, payload: Record<string, unknown>, timeout = 10_000, readTool?:ReadTool, reported?: (sources:string[])=>void): Promise<unknown> {
  return runModule(folder, payload, timeout, undefined,undefined,readTool,undefined,reported)
}

export function executeRuleModule(folder: string, source: string, rows: Record<string, unknown>, evaluate: string, ruleModule?:string) {
  return runModule(folder, rows, 10_000, source, evaluate,undefined,ruleModule)
}

async function runModule(folder: string, payload: Record<string, unknown>, timeout: number, rule?: string, evaluate?: string, readTool?:ReadTool,ruleModule?:string,reported?: (sources:string[])=>void): Promise<unknown> {
  let root: string
  try { root = await realpath(folder) } catch (error) { throw new SourceError('unexpected', String((error as Error).message)) }
  const action = String(payload.name ?? '')
  const result = await runInSandbox({
    key: 'extension:' + root, root, timeoutMs: timeout,
    label: `${path.basename(root)}:${rule ? 'rules' : 'action'}:${rule ?? action}`,
    imports: { bareImport: sourceText({ key: 'sources:sandbox.actionBareImport' }), outside: sourceText({ key: 'sources:sandbox.actionOutside' }) },
    job: { kind: 'module', entry: entryProgram(payload, rule, evaluate, ruleModule), entryIdentifier: path.join(root, '<host>'), exportName: 'reply',
      apiModule: BRAND.pinned.cliCommand, readTools: !!readTool, timeout, bareImport: sourceText({ key: 'sources:sandbox.actionBareImport' }) },
    errors: { timeout: () => new SourceError('unexpected', { key: 'sources:sandbox.actionTimedOut' }), stopped: () => new SourceError('unexpected', { key: 'sources:sandbox.actionStopped' }),
      outOfMemory: () => new SourceError('unexpected', rule ? { key: 'sources:sandbox.rulesOutOfMemory', params: { source: rule } } : { key: 'sources:sandbox.actionOutOfMemory', params: { action } }) },
    onRead: readTool && ((wire, reply, fail) => {
      let request
      try { request=JSON.parse(wire) } catch { fail(new SourceError('invalid-input',{ key: 'sources:sandbox.badToolRequest' }));return }
      if(!Number.isSafeInteger(request?.id)||typeof request.source!=='string'||typeof request.tool!=='string'){
        fail(new SourceError('invalid-input',{ key: 'sources:sandbox.badToolRequest' }));return
      }
      void readTool(request.source,request.tool,request.input).then(value=>reply({id:request.id,value}),e=>reply({id:request.id,error:{code:e.code,message:e.message}}))
    }),
  })
  if (!result.ok) throw new SourceError('unexpected', result.message)
  if (typeof result.value !== 'string') throw new SourceError('unexpected', { key: 'sources:sandbox.actionReturnedNothing' })
  const reply = JSON.parse(result.value)
  if (reply.ok) { if (reported) reported(Array.isArray(reply.checked) ? reply.checked.filter((s: unknown) => typeof s === 'string') : []); return reply.value }
  throw new SourceError(reply.code, reply.message, reply.details)
}
