import {vi} from 'vitest'
interface State {activeMutant?:string;currentTestId?:string;mutantCoverage?:{static:Record<string,number>;perTest:Record<string,Record<string,number>>}}
vi.mock('node:worker_threads',async importOriginal=>{
  const real=await importOriginal<typeof import('node:worker_threads')>()
  return {...real,Worker:class extends real.Worker{
    constructor(filename:string|URL,options:import('node:worker_threads').WorkerOptions={}){
      const data=options.workerData, state=(globalThis as typeof globalThis & {__stryker__?:State}).__stryker__
      const act=data?.bootstrap?.match(/\b(stryMutAct_\w+)\(/)?.[1]
      const cov=data?.bootstrap?.match(/\b(stryCov_\w+)\(/)?.[1]
      const test=state?.currentTestId
      if(state&&act&&cov&&typeof filename==='string'){
        const bootstrap=`function(){const hits=Object.create(null);globalThis.__mutationHits=hits;
          const ${act}=id=>String(id)===${JSON.stringify(state.activeMutant)};
          const ${cov}=(...ids)=>{for(const id of ids) hits[id]=(hits[id]||0)+1};
          (${data.bootstrap})()}`
        filename=filename.replace('parentPort.postMessage({value:entry.namespace.result})',
          "parentPort.postMessage({hits:vm.runInContext('__mutationHits',context),value:entry.namespace.result})")
        options={...options,workerData:{...data,bootstrap}}
      }
      super(filename,options)
      this.on('message',reply=>{
        if(!reply?.hits||!state)return
        const coverage=state.mutantCoverage??={static:{},perTest:{}}
        const counts=test?(coverage.perTest[test]??={}):coverage.static
        for(const [id,count] of Object.entries(reply.hits as Record<string,number>))counts[id]=(counts[id]??0)+count
      })
    }
  }}
})
