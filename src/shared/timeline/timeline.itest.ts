// Opt-in synthetic transcripts only. Pi gets an empty profile and one environment key.
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { advanceTimeline, emptyTimeline, EVERY } from './index'

const topics = [
  'museum lighting', 'visitor surveys', 'ferry routes', 'weekend catering', 'first aid training',
  'solar panels', 'library acquisitions', 'pottery lessons', 'marathon sponsorship', 'garden irrigation',
  'studio acoustics', 'operating budget', 'lantern parade', 'stage design', 'choir rehearsals',
  'oral histories', 'archive digitization', 'street signs', 'access ramps', 'print advertisements',
]
const questions = ['Plan', 'Estimate costs for', 'Suggest alternatives for', 'List dependencies of', 'Draft a checklist for', 'Summarize our decisions about']
const models = [
  ['anthropic', process.env.CATE_LIVE_TIMELINE_SONNET ?? 'claude-sonnet-4-6','ANTHROPIC_API_KEY'],
  [process.env.CATE_LIVE_TIMELINE_PROVIDER ?? 'openai',process.env.CATE_LIVE_TIMELINE_OTHER ?? 'gpt-4.1-mini',process.env.CATE_LIVE_TIMELINE_KEY_NAME ?? 'OPENAI_API_KEY'],
]
it.skipIf(process.env.CATE_LIVE_TIMELINE !== '1').each(models)('T-I-26.1.29 %s %s synthetic timelines',async(provider,model,key)=>{
  const useDriver = process.env.CATE_LIVE_TIMELINE_DRIVER === '1' && !process.env[key]
  if (!useDriver) expect(!!process.env[key],key).toBe(true)
  const cwd = await mkdtemp(path.join(tmpdir(),'timeline-'))
  const env = { HOME:cwd, PATH:process.env.PATH, PI_CODING_AGENT_DIR:cwd, [key]:process.env[key] }
  const cli = (prompt:string) => new Promise<string>((resolve,reject)=>{
    const args = [path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
      '--provider',provider,'--model',model,'--thinking','off','--no-tools','--no-session','--no-extensions',
      '--no-skills','--no-context-files','--no-prompt-templates','--print',prompt]
    execFile(process.execPath,args,{cwd,env,timeout:90000},(err,out)=>{
      if(err) reject(new Error(model))
      else resolve(out)
    }).stdin?.end()
  })
  let driver: Awaited<ReturnType<typeof import('./liveDriver.itest-helper').launchTimelineDriver>> | undefined
  try {
    if (useDriver) driver = await (await import('./liveDriver.itest-helper')).launchTimelineDriver(cwd)
    const ask = (prompt:string) => driver ? driver.ask(provider, model, prompt) : cli(prompt)
    for(const count of [42,120]){
      const turns = Array.from({length:count},(_,i)=>{
        const topic=topics[count===42 ? 19-Math.floor(i/6) : Math.floor(i/6)]
        return { entryId:String(i),n:i+1,timestamp:Date.UTC(2026,0,1,0,i),user:questions[i%6]+' '+topic,
          reply:'Here is the requested outline for '+topic+'. The city council can review it Friday.' }
      })
      let file=emptyTimeline('synthetic')
      while(file.sentThrough+EVERY<=count){
        file=await advanceTimeline(file,turns,ask)
        expect(file.entries.length).toBeLessThanOrEqual(20)
        const labels=file.entries.map(e=>e.label.toLowerCase())
        expect(new Set(labels).size).toBe(labels.length)
        file.entries.slice(1).forEach((e,i)=>expect(e.start-file.entries[i].start).toBeGreaterThanOrEqual(3))
      }
      console.log(model,count,file.entries.map(e=>[e.start,e.label]))
    }
  } finally { await driver?.close(); await rm(cwd,{recursive:true,force:true,maxRetries:5}) }
},3600000)
