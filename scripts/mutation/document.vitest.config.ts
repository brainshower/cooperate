import {defineConfig} from 'vitest/config'

export default defineConfig({test:{setupFiles:['./scripts/mutation/documentWorkerCoverage.ts'],globalSetup:['./scripts/buildSourceFile.mjs'],include:["src/main/sources/engines/document/*.test.{ts,mjs}"],exclude:["**/fieldMatrix*.test.mjs"],maxWorkers:1,fileParallelism:false}})
