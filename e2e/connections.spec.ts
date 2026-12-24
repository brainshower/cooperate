// Settings Connections — saving, checking, switching and removing keys and tokens — Phase 17 (REQ-019, REQ-036, REQ-040, REQ-041, REQ-043, REQ-045, REQ-005)
// Test Plan: settings-reorg §4.2.12, §4.5.3, §4.5.7, §4.5.12
// Each test launches its own app with an empty auth file (or a seeded one) and points every key check at
// keyCheckFake, a local server that answers each service with a status, a dropped connection, no answer, or an
// answer held until the test releases it (so a cancelled check can be answered late).
// Settings open through the harness (arrange); keys are typed, saved, replaced and removed through the rows.
// The web search keys (Brave, Firecrawl) moved from Connections to External tools › Built in
// (External tools REQ-011 AC2), so T-E-023 and T-E-009's Firecrawl case use their rows there.
// What the store holds is read through the same IPC the rows use (voiceKeyStatus, authStatus, …).
// Apps close in afterEach, so a failure keeps its screenshot and trace.
import fs from 'node:fs/promises'
import path from 'node:path'
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import { keyCheckFake } from './fixtures/keyCheckFakes'
import { SKILLS_CATALOG_ENABLED } from '../src/shared/skillsCatalogSwitch'
import { makeTestTemp } from '../src/test/testTempFolder'

let electronApp: ElectronApplication | undefined
let fake: Awaited<ReturnType<typeof keyCheckFake>> | undefined
const folders: string[] = []

test.afterEach(async () => {
  if (electronApp) await closeApp(electronApp)
  electronApp = undefined
  await fake?.close()
  fake = undefined
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
})

/** Every file under a folder, at any depth. */
async function filesUnder(dir: string): Promise<string[]> {
  const result: string[] = []
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name)
    if (item.isDirectory()) result.push(...await filesUnder(file))
    else if (item.isFile()) result.push(file)
  }
  return result
}

test('T-E-022 a checked key: a rejected one keeps its draft, an unreachable check offers Save anyway, Cancel while saving saves nothing even when the company answers later, and an accepted one is saved', async () => {
  fake = await keyCheckFake()
  const launched = await launchApp({ env:{ PI_OFFLINE:'1',CATE_E2E_KEY_CHECK_ENDPOINT:fake.endpoint,CATE_E2E_AUTH_FILE:'', GROQ_API_KEY:'' } })
  electronApp = launched.electronApp
  const page = launched.mainWindow
  const keys = fake
  await page.evaluate(() => window.__cateE2E!.openSettings({screen:'global',section:'connections'}))
  const row = page.locator('[data-anchor="deepgram"]')
  const canary = 'phase17-canary-rejected-secret'

  await test.step('a rejected key keeps the typed draft open and saves nothing', async () => {
    await row.getByRole('button',{name:'Add key',exact:true}).click()
    keys.set('deepgram',401)
    await row.locator('input').fill(canary)
    await row.getByRole('button',{name:'Save',exact:true}).click()
    await expect(row.getByRole('alert')).toContainText('Check that it was copied in full')
    await expect(row.locator('input')).toHaveValue(canary)
    expect((await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram).toBe('missing')
  })

  await test.step('an unreachable check offers Save anyway, which stores the key', async () => {
    keys.set('deepgram','drop')
    await row.getByRole('button',{name:'Save',exact:true}).click()
    await expect(row).toContainText("Couldn't check this key with Deepgram right now.")
    await expect(row.getByRole('button',{name:'Save anyway',exact:true})).toBeVisible()
    expect((await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram).toBe('missing')
    await row.getByRole('button',{name:'Save anyway',exact:true}).click()
    await expect(row).toContainText('Key saved')
    await expect(row.locator('input')).toHaveCount(0)
    expect((await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram).toBe('stored')
    expect(await page.content()).not.toContain(canary)
  })

  await test.step('Cancel while Saving… closes the field, and the company accepting afterwards saves nothing', async () => {
    // Deepgram is Voice's Primary by default, so removing its key asks first.
    await row.getByRole('button',{name:'Remove key',exact:true}).click()
    await page.locator('[data-settings-confirm]').getByRole('button',{name:'Remove key',exact:true}).click()
    await expect(row.getByRole('button',{name:'Add key',exact:true})).toBeFocused()
    keys.set('deepgram','hold')
    await row.getByRole('button',{name:'Add key',exact:true}).click()
    await row.locator('input').fill('phase17-cancelled-key')
    await row.getByRole('button',{name:'Save',exact:true}).click()
    await expect(row.getByText('Saving…',{exact:true})).toBeVisible()
    await expect.poll(() => keys.held('deepgram')).toBe(1)
    await row.getByRole('button',{name:'Cancel',exact:true}).click()
    await expect(row.locator('input')).toHaveCount(0)
    // Cancel abandons the check: the app hangs up on the company. The 5 s limit stays under the app's own
    // 10 s check timeout (keyCheck.ts), so a check that Cancel left running fails here instead of timing out.
    await expect.poll(() => keys.held('deepgram'),{timeout:5_000}).toBe(0)
    // The company now accepts the key; the answer reaches no one.
    expect(keys.release('deepgram',200)).toBe(0)
    await expect(row.getByRole('button',{name:'Add key',exact:true})).toBeVisible()
    expect((await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram).toBe('missing')
  })

  await test.step('an accepted key commits and clears the field', async () => {
    keys.set('deepgram',200)
    await row.getByRole('button',{name:'Add key',exact:true}).click()
    await row.locator('input').fill('phase17-accepted-key')
    await row.getByRole('button',{name:'Save',exact:true}).click()
    await expect(row).toContainText('Key saved')
    await expect(row.locator('input')).toHaveCount(0)
    expect((await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram).toBe('stored')
  })
})

test('T-E-024 removing Groq updates Voice in a second window: its slot stays and is skipped',async()=>{
  fake=await keyCheckFake()
  const launched=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_KEY_CHECK_ENDPOINT:fake.endpoint,CATE_E2E_AUTH_FILE:'',GROQ_API_KEY:''}})
  electronApp=launched.electronApp
  const app=electronApp,page=launched.mainWindow
  await page.evaluate(async()=>{
    await window.electronAPI.authSaveApiKey({ id: 'groq', key: 'phase17-groq-key', skipCheck:true })
    await window.electronAPI.voiceKeySet({id:'deepgram',key:'phase17-deepgram-key',skipCheck:true})
    await window.electronAPI.settingsSet('voiceSpeechChain',[{service:'groq'},{service:'deepgram'}])
  })
  expect((await page.evaluate(()=>window.electronAPI.voiceKeyStatus())).deepgram).toBe('stored')
  const panel=await page.evaluate(()=>window.__cateE2E!.createDockEditor())
  const opened=app.waitForEvent('window')
  expect(await page.evaluate(id=>window.__cateE2E!.detachPanel(id),panel)).toBe(true)
  const detached=await opened
  await expect(detached.locator(`[data-panel-host="${panel}"]`)).toBeVisible()
  const dockWindow=await app.browserWindow(detached)
  await dockWindow.evaluate(window=>window.webContents.send('menu:openSettings'))
  await expect(detached.locator('[data-settings-dialog]')).toBeVisible()
  await detached.getByRole('navigation',{name:'Global Settings',exact:true}).getByRole('button',{name:'Voice',exact:true}).click()
  const primary=detached.locator('[data-speech-slot="0"]')
  await expect(primary.locator('[data-select-shown]')).toHaveText('Groq · Whisper Turbo')
  await expect(primary.locator('.speech-chain-tag')).toHaveText('Text only after you stop')
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'connections'}))
  await page.locator('[data-anchor="groq"]').getByRole('button',{name:'Remove key',exact:true}).click()
  const confirm=page.locator('[data-settings-confirm]')
  await expect(confirm).toContainText('Groq is used as Primary in Voice, and is skipped there until you add a key again.')
  await confirm.getByRole('button',{name:'Remove key',exact:true}).click()
  // The other window follows: Groq keeps its place as the Primary, says why and is skipped.
  await expect(primary.locator('.speech-chain-tag')).toHaveText('Skipped')
  await expect(primary).toContainText('No Groq key. Add one in Connections.')
  await expect(primary.locator('[data-select-shown]')).toHaveText('Groq · Whisper Turbo')
  await expect(detached.locator('[data-speech-slot="1"] [data-select-shown]')).toHaveText('Deepgram · Nova-3')
})


test('T-E-023 saved canaries stay out of rendered windows, settings, logs and workspace files',async()=>{
  const temp=makeTestTemp('key-canaries-')
  folders.push(temp)
  const workspace=path.join(temp,'workspace');await fs.mkdir(workspace)
  fake=await keyCheckFake()
  const launched=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_KEY_CHECK_ENDPOINT:fake.endpoint,CATE_E2E_AUTH_FILE:'',GROQ_API_KEY:''}})
  electronApp=launched.electronApp
  const app=electronApp,page=launched.mainWindow
  const canaries=['phase17-groq-private-canary','phase17-deepgram-private-canary','phase17-brave-private-canary']
  await expect.poll(()=>page.evaluate(()=>window.electronAPI.runtimeLocalStatus()),{timeout:60000}).toMatchObject({phase:'connected'})
  const opening=page.evaluate(root=>window.__cateE2E!.setWorkspaceRoot(root),workspace)
  // The trust prompt shows only for a folder not trusted before; a fresh profile normally asks.
  await page.getByRole('button',{name:'Trust and open',exact:true}).click({timeout:10000}).catch(()=>{})
  expect(await opening).toBe(true)
  // Groq and Deepgram are saved in Connections; Brave in External tools › Built in.
  const rows=[
    {section:'connections',provider:'groq',canary:canaries[0]},
    {section:'connections',provider:'deepgram',canary:canaries[1]},
    {section:'external-tools',provider:'brave',canary:canaries[2]},
  ] as const
  for(const {section,provider,canary} of rows){
    await page.evaluate(section=>window.__cateE2E!.openSettings({screen:'global',section}),section)
    const row=page.locator(`[data-section-id="${section}"] [data-anchor="${provider}"]`)
    await row.getByRole('button',{name:'Add key',exact:true}).click()
    await row.locator('input').fill(canary)
    await row.getByRole('button',{name:'Save',exact:true}).click()
    // Saved, not merely closed: a cancelled save closes the field too.
    await expect(row).toContainText('Key saved')
    await expect(row.locator('input')).toHaveCount(0)
  }
  // Each Settings page that shows a saved key is rendered while every window is read.
  for(const section of ['external-tools','connections'] as const){
    await page.evaluate(section=>window.__cateE2E!.openSettings({screen:'global',section}),section)
    await expect(page.locator(`[data-section-id="${section}"]`).getByText('Key saved').first()).toBeVisible()
    for(const window of app.windows()) for(const canary of canaries) expect((await window.content()).includes(canary),`${canary} on ${section}`).toBe(false)
  }
  const paths=await app.evaluate(({app})=>({settings:app.getPath('userData')+'/settings.json',log:app.getPath('logs')+'/main.log'}))
  for(const file of [paths.settings,paths.log]){
    // Each file must exist, or the check below would pass without reading anything.
    const content=await fs.readFile(file,'utf8')
    expect(content.length,path.basename(file)).toBeGreaterThan(0)
    for(const canary of canaries) expect(content.includes(canary),path.basename(file)).toBe(false)
  }
  // The walk must read something: wait for the workspace state the app writes (debounced) after opening.
  await expect.poll(()=>fs.access(path.join(workspace,'.cooperate','workspace.json')).then(()=>true,()=>false)).toBe(true)
  for(const file of await filesUnder(workspace)){
    const bytes=await fs.readFile(file)
    for(const canary of canaries) expect(bytes.includes(Buffer.from(canary)),path.relative(workspace,file)).toBe(false)
  }
})

test('T-E-021 switches Anthropic only after an accepted replacement key',async()=>{
  const temp=makeTestTemp('anthropic-switch-')
  folders.push(temp)
  const auth=path.join(temp,'auth.json')
  const original={type:'oauth',access:'isolated-fake-access',refresh:'isolated-fake-refresh',expires:4102444800000}
  await fs.writeFile(auth,JSON.stringify({anthropic:original}))
  fake=await keyCheckFake()
  const launched=await launchApp({env:{PI_OFFLINE:'1',CATE_E2E_AUTH_FILE:auth,CATE_E2E_KEY_CHECK_ENDPOINT:fake.endpoint}})
  electronApp=launched.electronApp
  const page=launched.mainWindow
  await page.evaluate(()=>window.__cateE2E!.openSettings({screen:'global',section:'connections'}))
  const row=page.locator('[data-anchor="anthropic"]')
  await expect(row).toContainText('Signed in')
  await row.getByRole('button',{name:'Change',exact:true}).click()
  await page.getByRole('menuitem',{name:'Use an API key instead…',exact:true}).click()
  await page.locator('[data-settings-confirm]').getByRole('button',{name:'Use API key',exact:true}).click()
  await expect(row).toContainText('Your subscription stays signed in until this key is saved.')
  fake.set('anthropic',401)
  await row.locator('input').fill('isolated-anthropic-replacement')
  await row.getByRole('button',{name:'Save',exact:true}).click()
  await expect(row.getByRole('alert')).toContainText('Check that it was copied in full')
  await expect(row.getByRole('alert')).toContainText('Your subscription is still signed in.')
  expect(JSON.parse(await fs.readFile(auth,'utf8')).anthropic).toEqual(original)
  fake.set('anthropic',200)
  await row.getByRole('button',{name:'Save',exact:true}).click()
  await expect(row).toContainText('Key saved')
  expect(JSON.parse(await fs.readFile(auth,'utf8')).anthropic).toEqual({type:'api_key',key:'isolated-anthropic-replacement'})
})


/** The four credential kinds Settings adds, replaces and removes: the page and row, its labels, the company check it reaches, and the store that holds it. */
const credentials: {
  name: string; where: string; section: 'connections' | 'external-tools'
  anchor: string; check: string; add: string; replace: string; saved: string
  remove: (page: Page, row: Locator) => Promise<void>
  stored: (page: Page) => Promise<boolean>
}[] = [
  {
    name: 'a key-provider key (Groq)', where: 'Connections', section: 'connections', anchor: 'groq', check: 'groq', add: 'Add key', replace: 'Replace key', saved: 'Key saved',
    // With no other speech key, Groq is the first speech service set up, so it became Voice's Primary
    // (Voice Models Plan §7, Decision 6): removing its key asks first and names that slot.
    async remove(page, row) {
      await row.getByRole('button', { name: 'Remove key', exact: true }).click()
      const confirm = page.locator('[data-settings-confirm]')
      // The confirm names the slot (waited for here: helpers hold no expect).
      await confirm.getByText('Groq is used as Primary in Voice, and is skipped there until you add a key again.').waitFor()
      await confirm.getByRole('button', { name: 'Remove key', exact: true }).click()
    },
    stored: async page => (await page.evaluate(() => window.electronAPI.authStatus())).some(status => status.id === 'groq' && status.connected),
  },
  {
    name: 'the Deepgram key', where: 'Connections', section: 'connections', anchor: 'deepgram', check: 'deepgram', add: 'Add key', replace: 'Replace key', saved: 'Key saved',
    // Deepgram is Voice's Primary by default, so removing its key asks first and names the slot.
    async remove(page, row) {
      await row.getByRole('button', { name: 'Remove key', exact: true }).click()
      const confirm = page.locator('[data-settings-confirm]')
      // The confirm names the slot (waited for here: helpers hold no expect).
      await confirm.getByText('Deepgram is used as Primary in Voice, and is skipped there until you add a key again.').waitFor()
      await confirm.getByRole('button', { name: 'Remove key', exact: true }).click()
    },
    stored: async page => (await page.evaluate(() => window.electronAPI.voiceKeyStatus())).deepgram === 'stored',
  },
  {
    name: 'the Firecrawl key', where: 'External tools › Built in', section: 'external-tools', anchor: 'firecrawl', check: 'firecrawl', add: 'Add key', replace: 'Replace key', saved: 'Key saved',
    remove: (_page, row) => row.getByRole('button', { name: 'Remove key', exact: true }).click(),
    stored: async page => (await page.evaluate(() => window.electronAPI.searchKeyStatus('firecrawl'))).stored,
  },
  {
    name: 'the GitHub token', where: 'Connections', section: 'connections', anchor: 'github-token', check: 'github', add: 'Add token', replace: 'Replace token', saved: 'Token saved',
    remove: (_page, row) => row.getByRole('button', { name: 'Remove token', exact: true }).click(),
    stored: async page => (await page.evaluate(() => window.electronAPI.skillsGetToken())).hasToken,
  },
]

// The GitHub token row exists only while the skills catalog is on (it is off: CoOperate Rename REQ-023).
for (const c of credentials.filter(entry => entry.anchor !== 'github-token' || SKILLS_CATALOG_ENABLED)) {
  test(`T-E-009 ${c.name} is added, kept after reopening, replaced with a second checked value and removed through ${c.where}`, async () => {
    fake = await keyCheckFake()
    const keys = fake
    const launched = await launchApp({ env: { PI_OFFLINE: '1', CATE_E2E_KEY_CHECK_ENDPOINT: fake.endpoint, CATE_E2E_AUTH_FILE: '', GROQ_API_KEY: '' } })
    electronApp = launched.electronApp
    const page = launched.mainWindow
    const open = () => page.evaluate(section => window.__cateE2E!.openSettings({ screen: 'global', section }), c.section)
    const row = page.locator(`[data-section-id="${c.section}"] [data-anchor="${c.anchor}"]`)
    await open()

    await test.step('the person adds it and it is saved after its check', async () => {
      await row.getByRole('button', { name: c.add, exact: true }).click()
      await row.locator('input').fill(`phase17-roundtrip-${c.anchor}`)
      await row.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(row).toContainText(c.saved)
      await expect(row.locator('input')).toHaveCount(0)
      await expect.poll(() => c.stored(page)).toBe(true)
    })

    await test.step(`reopening ${c.where} still shows it saved`, async () => {
      await page.evaluate(() => window.__cateE2E!.closeSettings()); await open()
      await expect(row).toContainText(c.saved)
    })

    await test.step('the person replaces it with a second value, which is checked and saved', async () => {
      await row.getByRole('button', { name: c.replace, exact: true }).click()
      await row.locator('input').fill(`phase17-replaced-${c.anchor}`)
      await row.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(row).toContainText(c.saved)
      await expect(row.locator('input')).toHaveCount(0)
      // One check for the add, one for the replacement.
      expect(keys.calls.filter(id => id === c.check)).toEqual([c.check, c.check])
      await expect.poll(() => c.stored(page)).toBe(true)
    })

    await test.step('the person removes it and the store no longer holds it', async () => {
      await c.remove(page, row)
      await expect(row.getByRole('button', { name: c.add, exact: true })).toBeVisible()
      await expect.poll(() => c.stored(page)).toBe(false)
    })
  })
}
