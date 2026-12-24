import {vi} from 'vitest'

interface MutationState {
  activeMutant?:string
  currentTestId?:string
  mutantCoverage?:{static:Record<string,number>;perTest:Record<string,Record<string,number>>}
}

/** The rule evaluator runs in a VM in another OS thread. Carry Stryker's active ID in
 * with the evaluator, and return the actually visited IDs to the originating test. No
 * extension code or application process receives a reference to the Vitest worker. */
vi.mock('../../src/main/actions/actionModule',async importOriginal=>{
  const real=await importOriginal<typeof import('../../src/main/actions/actionModule')>()
  return {...real, async executeRuleModule(folder:string,source:string,rows:Record<string,unknown>,evaluator:string) {
    const state=(globalThis as typeof globalThis & {__stryker__?:MutationState}).__stryker__
    const activeName=evaluator.match(/\b(stryMutAct_\w+)\(/)?.[1]
    const coverageName=evaluator.match(/\b(stryCov_\w+)\(/)?.[1]
    if(!state || !activeName || !coverageName) return real.executeRuleModule(folder,source,rows,evaluator)
    const testId=state.currentTestId
    const wrapped=`(...args) => {
      const hits = {};
      const ${coverageName} = (...ids) => { for (const id of ids) hits[id] = (hits[id] ?? 0) + 1 };
      const ${activeName} = id => id === ${JSON.stringify(state.activeMutant ?? null)};
      const result = (${evaluator})(...args);
      return {result,hits};
    }`
    const reply = await real.executeRuleModule(folder,source,rows,wrapped) as {result:unknown;hits:Record<string,number>}
    const coverage=state.mutantCoverage ??= {static:{},perTest:{}}
    const counter=testId ? (coverage.perTest[testId] ??= {}) : coverage.static
    for (const [id,count] of Object.entries(reply.hits)) counter[id]=(counter[id] ?? 0)+count
    return reply.result
  }}
})
