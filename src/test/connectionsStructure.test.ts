import fs from 'node:fs'
import { expect, test } from 'vitest'
test('phase17 T-U-032 Connections owns the credential forms without importing the retired 17a blocks',()=>{
  const source=fs.readFileSync('src/renderer/settings/ConnectionsSettings.tsx','utf8')
  for(const retired of ['ProvidersSettings','SearchSettings','VoiceSettings','SkillCatalogSources']) expect(source).not.toMatch(new RegExp(`import[^\\n]*${retired}`))
  expect(source).toContain('ConnectionKeyRow')
})

test('phase17 T-U-032 provider management has no retired view module or picker alias',()=>{
 const files=fs.readdirSync('src',{recursive:true}).map(file=>'src/'+String(file)).filter(file=>/\.tsx?$/.test(file))
 expect(files.some(file=>file.endsWith('/ProvidersView.tsx'))).toBe(false)
 for(const file of files){
  if(file.endsWith('.test.ts')||file.endsWith('.test.tsx'))continue
  const source=fs.readFileSync(file,'utf8')
  expect(source,file).not.toMatch(/ProvidersView|PickModels/)
 }
})
