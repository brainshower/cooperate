import { basename, extname } from 'node:path'
import { documentConnector } from './documentConnector'
import { runFileHook } from './fileHookWorker'
import { englishT, type AppKey } from '../../../../shared/i18n'

interface Parsed { document:unknown; summary:Record<string,unknown>; problems:string[] }

function documentScript(title:string) {
  // The script runs in the sandbox, which has no i18n: its messages are resolved here and passed
  // in, a value the sandbox fills (the rule's problem) kept as its {{placeholder}}.
  const text = (key: AppKey) => JSON.stringify(englishT(key, { problem: '{{problem}}', reason: '{{reason}}' }) as string)
  return `
const fill=(template,values)=>template.replace(/\\{\\{(\\w+)\\}\\}/g,(token,name)=>name in values?values[name]:token)
const declaration=hook.contract ?? hook.default ?? hook
const parse=hook.parse ?? declaration.parse
if(typeof parse!=='function'||typeof declaration.format!=='string'||!declaration.format||typeof declaration.summarize!=='function') throw Error(${text('officeFiles:document.hook.contractIncomplete')})
const doc=await parse(fileBytes)
if(doc==null) throw Error(${text('officeFiles:document.hook.parserFoundNothing')})
const summary=declaration.summarize(doc,{title:${JSON.stringify(title)}})
function plain(v,seen=new Set()){
 if(v===null||typeof v==='string'||typeof v==='boolean') return true
 if(typeof v==='number') return Number.isFinite(v)
 if(typeof v!=='object'||seen.has(v)||(!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null)) return false
 seen.add(v);const valid=Object.values(v).every(x=>plain(x,seen));seen.delete(v);return valid
}
if(!summary||Array.isArray(summary)||typeof summary!=='object'||!plain(summary)) throw Error(${text('officeFiles:document.hook.summaryNotPlain')})
const problems=[]
if(declaration.rules!==undefined&&!Array.isArray(declaration.rules)) throw Error(${text('officeFiles:document.hook.rulesNotList')})
for(const rule of declaration.rules??[]){
 if(typeof rule?.problem!=='string'||!rule.problem||typeof rule.test!=='function') throw Error(${text('officeFiles:document.hook.ruleNeedsTest')})
 try{const ok=rule.test(JSON.parse(JSON.stringify(summary))); if(ok?.then) problems.push(fill(${text('officeFiles:document.hook.ruleCantWait')},{problem:rule.problem})); else if(!ok)problems.push(rule.problem)}
 catch(e){problems.push(fill(${text('officeFiles:document.hook.ruleCheckFailed')},{problem:rule.problem,reason:String(e?.message??e)}))}
}
export const result={document:doc,summary,problems}
`
}

export function installedDocument(folder:string,module:string,path:string,timeout=15_000) {
  const name=basename(path), format=extname(path).slice(1)||'document'
  const script=documentScript(basename(name,extname(name))||name)
  const connector=documentConnector(path,{format,summarize:doc=>(doc as Parsed).summary},
    async bytes=>{try{return await runFileHook(folder,module,script,new Uint8Array(bytes),timeout)}catch(error){throw new Error((error as Error).message)}},{timeoutMs:timeout})
  return {...connector,
    async check(){
      const errors=await connector.check()
      if(errors.length) return errors
      const parsed=await connector.document() as Parsed
      return parsed.problems.map(problem=>({id:name,problem}))
    },
    async document(){return (await connector.document() as Parsed).document},
  }
}
