// Serial Playwright execution and descendant-RSS watchdog adapted from
// 0-AI-UG/cate scripts/run-e2e-perf.mjs (MIT). No changes to upstream app code.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { cpus, arch } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_OUT, resolveArtifact, machineTag, validateArtifact } from './perf/perfArtifact.mjs'
import { compareArtifacts, formatReport } from './perf/perfCompare.mjs'
import { getProfile } from './perf/perfProfiles.mjs'
import { testTempFolder } from './testTempFolder.mjs'
const root=fileURLToPath(new URL('../',import.meta.url))
export function parseArgs(args) {
  const [mode,...rest]=args.filter(x=>x!=='--')
  if(!['baseline','compare'].includes(mode))throw new Error('Expected baseline or compare')
  const o={mode,profile:mode==='baseline'?'full':'quick',out:process.env.CATE_PERF_OUT || DEFAULT_OUT,expect:[]}
  const boolean={'--allow-dirty':'allowDirty','--allow-drift':'allowDrift','--cross-machine':'crossMachine'}
  const values={'--label':'label','--baseline':'baseline','--current':'current','--profile':'profile','--scenarios':'scenarios','--out':'out','--seed':'seed','--iterations':'iterations','--launches':'launches'}
  for(let i=0;i<rest.length;i++) {
    const flag=rest[i]
    if(boolean[flag])o[boolean[flag]]=true
    else if(values[flag] || flag==='--expect') {
      const value=rest[++i];if(!value || value.startsWith('--'))throw new Error(`Missing value for ${flag}`)
      if(flag==='--expect')o.expect.push(value);else o[values[flag]]=value
    } else throw new Error(`Unknown option: ${flag}`)
  }
  if(mode==='baseline' && !o.label)throw new Error('--label required')
  if(mode==='compare' && !o.baseline)throw new Error('--baseline required')
  for(const key of ['iterations','launches'])if(o[key]!==undefined && (!Number.isInteger(Number(o[key])) || Number(o[key])<1))throw new Error(`${key} must be positive`)
  o.seed=o.seed===undefined?42:Number(o.seed)
  if(!Number.isInteger(o.seed))throw new Error('seed must be an integer')
  getProfile(o.profile,o.scenarios)
  o.label??=`compare-${new Date().toISOString().replace(/[^0-9]/g,'')}`
  return o
}
export function enforceBaseline(o,dirtyPaths,visible=true) {
  if(dirtyPaths.length && !o.allowDirty)throw new Error(`Dirty working tree; use --allow-dirty to record it:\n${dirtyPaths.join('\n')}`)
  if(!visible && /^(subphase-|A\.|A-gate)/.test(o.label))throw new Error('Refusing hidden-window baseline/checkpoint/gate')
  return dirtyPaths.length>0
}
export function launchOptions(o) {
  return {args:[path.join(root,'node_modules/@playwright/test/cli.js'),'test','e2e/canvas-gestures-perf.spec.ts','--workers=1'],env:{...process.env,E2E_INCLUDE_PERF:'1',CATE_PERF_PROFILE:o.profile,CATE_PERF_SCENARIOS:o.scenarios??'',CATE_PERF_LABEL:o.label,CATE_PERF_OUT:path.resolve(o.out),CATE_PERF_VISIBLE:'1',...(o.iterations?{CATE_PERF_ITERATIONS:String(o.iterations)}:{}),...(o.launches?{CATE_PERF_LAUNCHES:String(o.launches)}:{})}}
}
export function treeRssKB(rows,pid) {
  const descendants=new Set([pid]);let changed=true
  while(changed){changed=false;for(const r of rows)if(descendants.has(r.ppid) && !descendants.has(r.pid)){descendants.add(r.pid);changed=true}}
  return rows.reduce((sum,r)=>sum+(descendants.has(r.pid)?r.rssKB:0),0)
}
function processTable() {
  return new Promise((resolve,reject)=>execFile('ps',['-axo','pid=,ppid=,pgid=,rss='],(error,stdout)=>{
    if(error)return reject(error)
    resolve(stdout.trim().split('\n').map(line=>{const [pid,ppid,pgid,rssKB]=line.trim().split(/\s+/).map(Number);return {pid,ppid,pgid,rssKB}}))
  }))
}
async function terminateGroup(pid) {
  if (!pid) return
  const signal = name => { try { process.kill(-pid, name); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error } }
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  if (!signal('SIGTERM')) return
  const deadline = Date.now() + 5000
  while (signal(0)) {
    if (Date.now() >= deadline) { signal('SIGKILL'); return }
    await delay(50)
  }
}
export async function runSpec(o) {
  const cap=Number(process.env.CATE_E2E_MAX_RAM_MB??6144)
  if(!Number.isFinite(cap)||cap<=0)throw new Error('CATE_E2E_MAX_RAM_MB must be positive')
  const {args,env}=launchOptions(o)
  const child=spawn(process.execPath,args,{cwd:root,env,detached:true,stdio:'inherit'})
  let exceeded=false,busy=false,shutdown
  const ownedGroups=new Set([child.pid])
  const rememberGroups=rows=>{
    // Retain detached groups after reparenting, but forget exited groups so a
    // later unrelated process cannot be mistaken for one from an old launch.
    for(const group of ownedGroups)if(!rows.some(r=>r.pgid===group))ownedGroups.delete(group)
    const descendants=new Set([child.pid]);let changed=true
    while(changed){changed=false;for(const r of rows)if(descendants.has(r.ppid)&&!descendants.has(r.pid)){descendants.add(r.pid);changed=true}}
    for(const r of rows)if(descendants.has(r.pid)&&descendants.has(r.pgid))ownedGroups.add(r.pgid)
  }
  const stop=()=>shutdown??=(async()=>{
    try { rememberGroups(await processTable()) } catch { /* use the last owned groups */ }
    ownedGroups.add(child.pid)
    await Promise.all([...ownedGroups].map(terminateGroup))
  })()
  const interrupt=()=>{void stop()}
  process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt)
  const timer=setInterval(async()=>{
    if(busy || child.exitCode!==null)return
    busy=true
    try {
      const rows=await processTable();rememberGroups(rows)
      const rss=treeRssKB(rows,child.pid)
      if(rss>cap*1024){exceeded=true;console.error(`RAM cap exceeded: ${Math.round(rss/1024)} MB > ${cap} MB`);await stop()}
    }catch(e){exceeded=true;console.error(`RAM watchdog failed: ${e.message}`);await stop()}
    finally{busy=false}
  },1000)
  try {
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code)=>resolve(code??1))})
    return exceeded?137:code
  } finally {
    clearInterval(timer)
    // The leader can exit before its helpers; keep escalation alive until the
    // entire owned process group has exited or received SIGKILL.
    try { await stop() } finally { process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt) }
  }
}
export async function main(args=process.argv.slice(2)) {
  const o=parseArgs(args),tag=machineTag(arch(),cpus()[0].model)
  let currentPath=o.current
  let baselinePath
  if(o.mode==='compare')baselinePath=resolveArtifact(o.baseline,o.out,tag)
  if(!currentPath) {
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
    const dirtyPaths=git('status','--porcelain').split('\n').filter(Boolean)
    const dirty=enforceBaseline(o,dirtyPaths)
    // A machine-wide lock also serializes invocations from separate checkouts.
    const lock=path.join(testTempFolder(),'performance-run.lock')
    let fd
    try {fd=openSync(lock,'wx')}catch {throw new Error(`Performance run already locked: ${lock}`)}
    try {
      writeFileSync(fd,`${process.pid}\n`)
      process.env.CATE_PERF_GIT_SHA=git('rev-parse','HEAD');process.env.CATE_PERF_GIT_BRANCH=git('branch','--show-current');process.env.CATE_PERF_DIRTY=String(dirty)
      const code=await runSpec(o);if(code)return code
      currentPath=resolveArtifact(o.label,o.out,tag)
    } finally {closeSync(fd);unlinkSync(lock)}
  }
  const current=validateArtifact(JSON.parse(readFileSync(currentPath,'utf8')))
  enforceBaseline({...o,allowDirty:true},[],current.env.windowVisible)
  if(o.mode==='baseline'){console.log(`Baseline: ${currentPath}`);return 0}
  const result=compareArtifacts(JSON.parse(readFileSync(baselinePath,'utf8')),current,o)
  const report=formatReport(result)
  console.log(report)
  writeFileSync(currentPath.replace(/\.json$/,'.compare.md'),report)
  return result.exitCode
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(code=>{process.exitCode=code},error=>{console.error(error.message);process.exitCode=2})
