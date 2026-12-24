import {defineConfig} from 'vitest/config'

export default defineConfig({test:{globalSetup:['./scripts/buildSourceFile.mjs'],include:["src/main/extensionData/recordsConnector.test.ts","src/main/extensionData/recordsConnector.system.test.mjs"],maxWorkers:1,fileParallelism:false}})
