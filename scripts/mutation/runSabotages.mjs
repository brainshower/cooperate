// Run each historical sabotage in a private copy, including the production
// TypeScript modules for every phase-A engine. A baseline failure aborts the gate.
import console from 'node:console'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { catalog, changeOnce, resolveSabotage } from './sabotageCatalog.mjs'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const relative = 'src/test/fixtures/connector-reference'
const root = mkdtempSync(join(tmpdir(), 'cooperate-sabotages-'))
const copy = join(root, 'cate'), poc = join(copy, relative)
const destination = join(app, 'reports/mutation/connector-sabotages.json')
const argument = process.argv[2]
const known = JSON.parse(readFileSync(join(app,relative,'kit/known-misses.json'),'utf8'))
const baselines = new Set(), results = []
const SUITES_CONFIG = 'vitest.sabotages.config.ts'

// A resume is valid only for the same source, suite, fixture and dependency versions.
function treeDigest() {
  const hash = createHash('sha256')
  function visit(folder, prefix = '') {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name
      if (entry.isDirectory()) visit(join(folder, entry.name), name + '/')
      else if (entry.isFile()) {
        hash.update(name + '\0')
        hash.update(createHash('sha256').update(readFileSync(join(folder, entry.name))).digest())
      }
    }
  }
  visit(root)
  hash.update(readFileSync(join(app, 'package-lock.json')))
  hash.update(readFileSync(fileURLToPath(import.meta.url)))
  for (const file of ['sabotageCatalog', 'recoverySabotages']) hash.update(readFileSync(join(app, 'scripts', 'mutation', file + '.mjs')))
  hash.update(process.version)
  return hash.digest('hex')
}

function suite(s) {
  if (s.format === 'recovery') return s.tests
  if (s.extension) return ['src/main/actions/pocExamples.test.mjs', '-t', 'of '+s.extension+'$']
  if (s.file === 'kit/document-connector.mjs') return ['src/main/sources/engines/document']
  if (s.file === 'kit/records-connector.mjs') return ['src/main/extensionData/recordsConnector.test.ts', 'src/main/extensionData/recordsConnector.system.test.mjs']
  if (s.file.startsWith('kit/json/')) return ['src/main/sources/engines/recordsFile']
  if (s.file.startsWith('kit/xlsx/')) return ['src/main/sources/engines/spreadsheet', 'src/main/sources/engines/byPosition', 'src/main/sources/engines/sabotage']
  if (s.file.startsWith('kit/csv/')) return ['src/main/sources/engines/csv', 'src/main/sources/engines/byPosition','src/main/sources/engines/sabotage']
  if (s.file === 'kit/rules.mjs') return ['src/main/sources/engines/rules', 'src/main/actions/ruleProjections']
  return ['src/main/actions/runner.test','src/main/actions/runnerRefusals','src/main/actions/runnerBoundaryCases','src/main/actions/sourceSafetyBoundaries','src/main/actions/writeDurability','src/main/actions/inputs','src/main/actions/workspaceAction','src/main/sources/fileSafety','src/main/sources/safeWrite','src/shared/actionSchema.test']
}
function test(args, baseline = false) {
  const historical = args[0] === 'historical'
  const command = historical ? args.slice(1) : [join(app,'node_modules/vitest/vitest.mjs'),'run','--config',SUITES_CONFIG,'--maxWorkers=1','--bail=1','--reporter=json',...args]
  const r = spawnSync(process.execPath, command, {cwd:historical?poc:copy,encoding:'utf8',timeout:240000,maxBuffer:16*1024*1024})
  if (r.error || r.signal) throw r.error ?? Error('Test process received '+r.signal)
  if (historical) {
    if (!/pass(ed)?\b/i.test(r.stdout) || (r.status && !/\bFAIL\s/.test(r.stdout))) throw Error('Historical suite did not complete: '+(r.stderr+r.stdout).slice(-1000))
    return r.status===0
  }
  let report
  try { report=JSON.parse(r.stdout) } catch { throw Error('Vitest did not produce a report: '+(r.stderr+r.stdout).slice(-1200)) }
  if (!report.numTotalTests || (r.status && !report.numFailedTests)) throw Error('Vitest did not execute the requested assertions: '+JSON.stringify(report.testResults?.map(t=>t.message)).slice(-1000))
  if (baseline && r.status) {
    for (const suite of report.testResults) for (const assertion of suite.assertionResults ?? []) {
      if (assertion.status === 'failed') console.error(assertion.fullName, assertion.failureMessages.join(' ').slice(0, 1500))
    }
  }
  return r.status===0
}
try {
  mkdirSync(copy,{recursive:true})
  for (const path of ['src','scripts','resources','package.json','tsconfig.json','vitest.config.ts']) cpSync(join(app,path),join(copy,path),{recursive:true,filter:path=>!path.startsWith(join(app,relative))})
  if (existsSync(join(app,'dist/native/source-file'))) {
    mkdirSync(join(copy,'dist/native'),{recursive:true})
    cpSync(join(app,'dist/native/source-file'),join(copy,'dist/native/source-file'))
  }
  symlinkSync(join(app,'node_modules'),join(copy,'node_modules'),'dir')
  // The engine suites are left out of `npm test` (vitest.config.ts) and the everyday ones out of
  // `npm run test:engines`; a sabotage's suites can be either, so the copy runs both, without the
  // stress corpus.
  writeFileSync(join(copy, SUITES_CONFIG), `import { defineConfig } from 'vitest/config'
import base, { include as everyday, testProjects } from './vitest.config'
import { engineTestFiles } from './scripts/engineTests.mjs'
export default defineConfig({ ...base, test: { ...base.test, unstubGlobals: false, unstubEnvs: false, projects: testProjects([...everyday, ...engineTestFiles], ['**/*.stress.test.ts', '**/node_modules/**']) } })
`)
  mkdirSync(dirname(poc), { recursive: true })
  cpSync(join(app,relative),poc,{recursive:true,filter:path=>!path.endsWith('/node_modules')&&!path.endsWith('/out')})
  // Removing the parser timeout leaves the original Node suite awaiting a promise
  // with no active handles. Enforce the suite's own two-second limit so the
  // failure is an assertion with a name, even on versions of Node that exit early.
  const documentSuite = join(poc, 'kit/document.test.mjs')
  const boundedCase = `if (name.startsWith('a parser that never finishes') || name.startsWith('a parser that timed out once')) {
    let timer
    try {
      await Promise.race([fn(work), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Parser exceeded the two-second test deadline')), 2000)
      })])
    } finally { clearTimeout(timer) }
  } else { await fn(work) }`
  writeFileSync(documentSuite, changeOnce(readFileSync(documentSuite, 'utf8'), {
    find: 'await fn(work); passed++', replace: boundedCase + '; passed++',
  }))
  const lock = readFileSync(join(poc,'package-lock.json'))
  const cache = join(app,'reports/mutation/fixture-dependencies',createHash('sha256').update(lock).digest('hex'))
  const ready = join(cache,'.installed')
  if (!existsSync(ready)) {
    mkdirSync(cache,{recursive:true})
    cpSync(join(poc,'package.json'),join(cache,'package.json'))
    writeFileSync(join(cache,'package-lock.json'),lock)
    const install=spawnSync('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:cache,encoding:'utf8'})
    if (install.status!==0) throw Error('Historical fixture dependencies: '+install.stderr)
    writeFileSync(ready,'')
  }
  symlinkSync(join(cache,'node_modules'),join(poc,'node_modules'),'dir')
  const digest = treeDigest()
  const checkpoint = join(dirname(destination), 'sabotage-progress', digest + '.json')
  mkdirSync(dirname(checkpoint), { recursive: true })
  const saved = new Map((existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, 'utf8')) : []).map(record => [record.index, record]))
  function save() {
    const entries = [...saved.values()].sort((a, b) => a.index - b.index)
    const data = JSON.stringify(entries, null, 2) + '\n'
    for (const path of [checkpoint, destination]) {
      const temporary = path + '.' + process.pid + '.tmp'
      writeFileSync(temporary, data)
      renameSync(temporary, path)
    }
  }
  for(const [index,s] of (await catalog(poc)).entries()) {
    if(argument && !argument.split(',').includes(String(index)) && s.format!==argument && s.extension!==argument)continue
    const previous = saved.get(index)
    if (previous?.caught || previous?.known) {
      results.push(previous)
      continue
    }
    const target=resolveSabotage(copy,poc,s)
    const args=suite(s), key=JSON.stringify(args)
    if(!baselines.has(key)) { if(!test(args,true))throw Error('Baseline failed: '+key);baselines.add(key) }
    let caught
    try {
      writeFileSync(target.path,target.changed)
      caught=!test(args)
      if(!caught && !s.extension && s.format!=='recovery' && args[0]!=='historical') {
        const fallback=['src/main/actions/pocExamples.test.mjs'], key=JSON.stringify(fallback)
        if(!baselines.has(key)) {
          writeFileSync(target.path,target.original)
          if(!test(fallback,true))throw Error('Example baseline failed')
          baselines.add(key);writeFileSync(target.path,target.changed)
        }
        caught=!test(fallback)
      }
    } finally {writeFileSync(target.path,target.original)}
    const reason=known.extensions?.[s.extension]?.[s.name] ?? known.engine?.[s.name]
    const result={index,group:s.extension??s.format,name:s.name,caught,...(reason&&{known:reason})}
    results.push(result);console.log(index,caught?'caught':reason?'known miss':'MISSED',s.name)
    saved.set(index, result);save()
    if(!caught&&!reason)process.exitCode=1
  }
  if(!results.length)throw Error('No matching sabotages')
  save()
} finally {rmSync(root,{recursive:true,force:true})}
