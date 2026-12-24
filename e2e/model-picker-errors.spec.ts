// Model error recovery — select a replacement and resend a plan-limited message — Phase 17 (REQ-048)
// Test Plan: settings-reorg §4
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture } from './fixtures/board'
import { installFauxResponder, focusPanel } from './fixtures/faux-pi'

test('T-E-025 plan limit waits for a chosen model, then resends the failed message',async()=>{
  const f=await launchBoardFixture({env:{CATE_E2E_AUTH_FILE:''}})
  try {
    await installFauxResponder(f,`() => pickedModel === 'faux-1' ? fauxAssistantMessage('', {stopReason:'error',errorMessage:'HTTP 402 insufficient_quota'}) : fauxAssistantMessage('Recovered with the explicitly chosen model.')`)
    const extension=path.join(f.workspace,'.cooperate/agent/extensions/header-faux.ts')
    const calls=path.join(f.userData,'.header-provider/model-calls.jsonl')
    let source=await fs.readFile(extension,'utf8')
    source="import { appendFileSync } from 'node:fs'\n"+source
      .replace('export default function (pi)',"let pickedModel = ''\nexport default function (pi)")
      .replace('return faux.streamSimple(model, context, options)',`pickedModel = model.id; appendFileSync(${JSON.stringify(calls)}, JSON.stringify({model:model.id,users:context.messages.filter(m=>m.role==='user')})+'\\n'); return faux.streamSimple(model, context, options)`)
    await fs.writeFile(extension,source)
    const panel=await f.page.evaluate(()=>window.__cateE2E!.createCateAgentPanel({x:500,y:100}))
    const surface=await focusPanel(f,panel)
    const composer=surface.locator('textarea').first()
    await composer.fill('Repeat this exact failed message')
    await composer.press('Enter')
    const error=surface.getByRole('alert').filter({hasText:'usage limit'})
    await expect(error).toBeVisible({timeout:30000})
    let rows=(await fs.readFile(calls,'utf8')).trim().split('\n').map(row=>JSON.parse(row))
    expect(rows.map(row=>row.model)).toEqual(['faux-1'])
    await error.getByRole('button',{name:'Switch model',exact:true}).click()
    await f.page.getByRole('button',{name:'Faux Basic · API key',exact:true}).click()
    await expect(surface).toContainText('Recovered with the explicitly chosen model.',{timeout:30000})
    rows=(await fs.readFile(calls,'utf8')).trim().split('\n').map(row=>JSON.parse(row))
    expect(rows.map(row=>row.model)).toEqual(['faux-1','faux-basic'])
    expect(JSON.stringify(rows[1].users.at(-1))).toContain('Repeat this exact failed message')
  } finally {await f.close()}
})

