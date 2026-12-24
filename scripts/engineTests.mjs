// The unit tests of the source engines and of the action runner on its own, by engine.
// They run only through `npm run test:engines` (scripts/test-engines.mjs), never in
// `npm test`: the engines rarely change, so their tests stay out of the everyday runs.
// The stress corpus lives beside them in src/main/sources/engines/stress/.
const engines = 'src/main/sources/engines'

export const engineTests = {
  core: [
    engines + '/{byPosition,discovery,kitJsonRandom,layout,recordDiscovery,rules,sabotage}.test.{ts,mjs}',
    'src/main/actions/{inputs,pocExamples,ruleProjections,runner,runnerBoundaryCases,runnerMoments,runnerRefusals,runnerSabotage}.test.mjs',
    'scripts/mutation/*.test.ts',
    // The write worker stopped or stalled, and a 100,000-row workbook; its quick cases are in
    // \`npm test\` (writeWorker.test.ts).
    'src/main/sources/writeWorkerStalls.test.ts',
    // The change journal: what it refuses and settles, and the app killed, or the disk failing, at
    // every step of it. Its quick cases are in `npm test` (interruptedWrites, snapshots).
    'src/main/sources/{changeJournal,changeCrashPoints}.test.ts',
    // Quitting mid-write: stalled write workers, and a process killed mid-write; the quick
    // cases are in \`npm test\` (writesAtQuit.test.ts).
    'src/main/sources/writesAtQuitMidWrite.test.ts',
    // The helper the engine tests compare written files with.
    'src/test/fileDiff.test.ts',
  ],
  csv: [engines + '/csv/**/*.test.{ts,mjs}'],
  document: [engines + '/document/**/*.test.{ts,mjs}'],
  'markdown-folder': [engines + '/markdownFolder/**/*.test.{ts,mjs}'],
  'records-file': [engines + '/recordsFile/**/*.test.{ts,mjs}'],
  records: ['src/main/extensionData/{recordsConnector.test.ts,recordsConnector.system.test.mjs,recordsFieldMatrix.test.mjs}'],
  spreadsheet: [engines + '/{spreadsheet,ods}/**/*.test.{ts,mjs}'],
}

export const engineTestFiles = Object.values(engineTests).flat()
export const stressTestFiles = [engines + '/stress/**/*.stress.test.ts']
