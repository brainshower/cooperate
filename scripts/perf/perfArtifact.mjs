import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mean, median, iqr, mad, spearmanTrend } from './perfStats.mjs'
export const DEFAULT_OUT = fileURLToPath(new URL('../../test-results/performance',import.meta.url))
export const machineTag=(arch,cpu)=>`${arch}-${cpu.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')}`
export const isTimeMetric=key=> /^(frames\.(p50|p95|max)|input\.|longTasks\.maxMs)/.test(key)
export function buildCell({id,config,samples,excluded=[],warmupDiscarded=0,launches=1,relaunches=0,clockSkew=false}) {
  const keys=[...new Set(samples.flatMap(s=>Object.keys(s).filter(k=>!['launch','iter'].includes(k))))]
  // Missing counters mean zero events; missing timing/CPU is invalid, never fabricated.
  const normalized=samples.map(s=>({...s,...Object.fromEntries(keys.filter(k=>k.startsWith('counter.') && !(k in s)).map(k=>[k,0]))}))
  const summary={}
  for(const key of keys) {
    const values=normalized.map(s=>s[key])
    const m=median(values),spread=iqr(values)
    const groups=[...new Set(normalized.map(s=>s.launch))].map(launch=>normalized.filter(s=>s.launch===launch).sort((a,b)=>a.iter-b.iter).map(s=>s[key]))
    const trends=groups.map(values=>spearmanTrend(values)), medians=groups.map(median)
    summary[key]={n:values.length,mean:mean(values),median:m,iqr:spread,mad:mad(values),min:Math.min(...values),max:Math.max(...values),drift:groups.some((v,i)=>v.length>=10 && Math.abs(trends[i])>=0.5),wide:isTimeMetric(key) && spread>m,launchVariance:Math.max(...medians)-Math.min(...medians)>spread,launchTrends:trends}
  }
  const reason=clockSkew?'clock-skew':(!samples.length || excluded.length/(samples.length+excluded.length)>0.2)?'too-many-excluded':null
  return {id,config,iterations:{n:samples.length,warmupDiscarded,launches,...(relaunches?{relaunches}:{})},...(reason?{invalid:{reason}}:{}),summary,samples:normalized}
}
export function validateArtifact(a) {
  const required=(o,k)=>{if(o?.[k]===undefined || o[k]===null)throw new Error(`artifact missing ${k}`)}
  for(const k of ['runId','gitSha','gitBranch','dirty','label','profile','env','cells','excluded'])required(a,k)
  for(const k of ['arch','cpu','os','electron','dpr','refreshHz','displays','windowVisible','machineTag'])required(a.env,k)
  if(typeof a.dirty!=='boolean' || typeof a.env.windowVisible!=='boolean')throw new Error('artifact boolean fields invalid')
  if(!['full','quick'].includes(a.profile))throw new Error('artifact profile invalid')
  for(const k of ['dpr','refreshHz','displays'])if(!Number.isFinite(a.env[k]) || a.env[k]<=0)throw new Error(`artifact env ${k} invalid`)
  if(!/^[a-z0-9-]+$/.test(a.env.machineTag))throw new Error('artifact machineTag invalid')
  if(!/^[a-zA-Z0-9_.-]+$/.test(a.label))throw new Error('artifact label invalid')
  if(!Array.isArray(a.cells) || !a.cells.length || !Array.isArray(a.excluded))throw new Error('artifact cells/excluded invalid')
  const seen=new Set()
  for(const c of a.cells) {
    for(const k of ['id','config','iterations','summary','samples'])required(c,k)
    if(seen.has(c.id))throw new Error(`artifact duplicate cell ${c.id}`);seen.add(c.id)
    if(c.samples.length!==c.iterations.n)throw new Error(`artifact ${c.id} sample count mismatch`)
    for(const s of c.samples) {
      if(!Number.isInteger(s.launch)||!Number.isInteger(s.iter))throw new Error(`artifact ${c.id} launch/iter invalid`)
      for(const k of Object.keys(c.summary))if(!Number.isFinite(s[k]))throw new Error(`artifact ${c.id} ${k} nonfinite sample`)
    }
    for(const [key,s] of Object.entries(c.summary))for(const k of ['n','mean','median','iqr','mad','min','max'])if(!Number.isFinite(s[k]))throw new Error(`artifact ${c.id} ${key}.${k} invalid`)
    const recomputed = buildCell({ id: c.id, config: c.config, samples: c.samples }).summary
    for (const key of new Set([...Object.keys(c.summary), ...Object.keys(recomputed)])) {
      const recorded = c.summary[key], expected = recomputed[key]
      if (!recorded || !expected) throw new Error(`artifact summary ${c.id} ${key} missing`)
      for (const field of ['n', 'mean', 'median', 'iqr', 'mad', 'min', 'max', 'drift', 'wide']) {
        if (recorded[field] !== expected[field]) throw new Error(`artifact summary ${c.id} ${key}.${field} disagrees with raw samples`)
      }
    }
  }
  return a
}
export function writeArtifact(a,out=process.env.CATE_PERF_OUT || DEFAULT_OUT) {
  validateArtifact(a)
  if (!a.env.windowVisible && /^(subphase-|A\.|A-gate)/.test(a.label)) throw new Error('Cannot write a hidden standard baseline')
  const dir=path.join(out,a.env.machineTag)
  mkdirSync(dir,{recursive:true})
  const date=a.runId.slice(0,19).replace(/[-:]/g,'').replace('T','-')
  const file=path.join(dir,`${a.label}__${date}__${a.gitSha.slice(0,7)}.json`)
  writeFileSync(file,JSON.stringify(a,null,2)+'\n',{flag:'wx'})
  const indexPath=path.join(dir,'index.json')
  const index=existsSync(indexPath)?JSON.parse(readFileSync(indexPath,'utf8')):{}
  index[a.label]=path.basename(file)
  writeFileSync(`${indexPath}.tmp`,JSON.stringify(index,null,2)+'\n');renameSync(`${indexPath}.tmp`,indexPath)
  return file
}
export function resolveArtifact(labelOrPath,out,tag) {
  if(existsSync(labelOrPath))return path.resolve(labelOrPath)
  const index=JSON.parse(readFileSync(path.join(out,tag,'index.json'),'utf8'))
  if(!index[labelOrPath])throw new Error(`Unknown baseline label: ${labelOrPath}`)
  return path.join(out,tag,index[labelOrPath])
}
