import { test, expect } from '@playwright/test'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { launchApp, closeApp, type LaunchResult } from './fixtures/electron-app'
import { startVoiceFake } from './fixtures/voiceFakes'
let app: LaunchResult
let fake: Awaited<ReturnType<typeof startVoiceFake>>
test.beforeEach(async () => {
  fake = await startVoiceFake({ transcript: 'testing one two three Cate voice' })
  app = await launchApp({ chromiumArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${path.resolve(__dirname, 'fixtures/voice/testing.wav')}`],
    env: { CATE_E2E_SPEECH_ENDPOINT: fake.endpoint } })
  await app.electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('coding:listModels')
    ipcMain.handle('coding:listModels', () => [{ provider: 'fixture', id: 'brain', label: 'Fixture brain', contextWindow: 0, reasoning: false }])
    // The Chromium fake microphone must not require a real macOS permission prompt.
    for (const channel of ['voice:micAccess', 'voice:requestMicAccess']) {
      ipcMain.removeHandler(channel); ipcMain.handle(channel, () => 'granted')
    }
  })
  await app.mainWindow.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'voice' }))
  await expect(app.mainWindow.locator('[data-voice-settings]')).toBeVisible()
})
// eslint-disable-next-line no-empty-pattern
 test.afterEach(async ({}, info) => {
  if (app && info.status !== info.expectedStatus && !app.mainWindow.isClosed()) await app.mainWindow.screenshot({ path: info.outputPath('voice-settings-failure.png') }).catch(() => {})
  if (app) await closeApp(app.electronApp)
  await fake?.close()
})
async function saveKey(service: 'Deepgram' | 'Groq') {
  await app.mainWindow.evaluate(async service => {
    if(service==='Deepgram') await window.electronAPI.voiceKeySet({id:'deepgram',key:'fake-speech-key',skipCheck:true})
    else await window.electronAPI.authSaveApiKey({id:'groq',key:'fake-speech-key',skipCheck:true})
  },service)
  await expect.poll(() => app.mainWindow.evaluate(() => window.electronAPI.voiceKeyStatus())).toMatchObject({ [service.toLowerCase()]: 'stored' })
  await app.mainWindow.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'voice' }))
}
test('T-E-001 T-E-003 T-U-029 lists the microphone, reads the connected speech state and stops its meter on close', async () => {
  const sections = await app.mainWindow.locator('[data-section-id]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-section-id')))
  expect(sections).toEqual(['voice'])
  await expect(app.mainWindow.locator('.voice-active')).toBeInViewport()
  await expect(app.mainWindow.locator('.voice-active')).toContainText('No Deepgram key — set it up in Connections')
  const devices = app.mainWindow.locator('[data-voice-settings] [data-srow]').filter({ has: app.mainWindow.locator('[data-voice-meter]') }).locator('select option')
  await expect.poll(() => devices.allTextContents()).toEqual(expect.arrayContaining(['System default', expect.stringMatching(/^Fake .*Audio Input/)]))
  // Voice must not render the saved speech credential. Key entry is covered in Connections.
  const dom = () => app.mainWindow.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((e) => (e as HTMLInputElement).value).join('\n'))
  await saveKey('Deepgram')
  expect(await dom()).not.toContain('fake-speech-key')
  await expect(app.mainWindow.locator('.voice-active')).toContainText('✓ Ready')
  await expect.poll(() => app.mainWindow.locator('[data-voice-meter]').getAttribute('data-voice-meter')).not.toBe('0')
  const userData = await app.electronApp.evaluate(({ app }) => app.getPath('userData'))
  const settings = await readFile(path.join(userData, 'settings.json'), 'utf8')
  expect(settings).not.toContain('fake-speech-key')
  await app.mainWindow.keyboard.press('Escape')
  await expect.poll(() => app.mainWindow.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(false)
})
test('T-E-004 T-E-005 Test uses Deepgram and reports final words and first-word timing', async () => {
  await saveKey('Deepgram')
  const greeting = /\b(hello|hi there|hey there|welcome|greetings|good (morning|afternoon|evening)|how can i help|what can i do for you)\b/i
  // Everything Cate writes in Settings. Skill catalog and inventory entries are
  // third-party names and descriptions (e.g. an email skill's "welcome sequence"),
  // not Cate speaking, so their text is left out.
  const cateText = () => app.mainWindow.evaluate(() => {
    let text = document.body.innerText
    for (const entry of document.querySelectorAll<HTMLElement>('[data-skill]')) text = text.split(entry.innerText).join('')
    return text
  })
  expect(await cateText()).not.toMatch(greeting)
  await app.mainWindow.getByRole('button', { name: 'Test speech to text', exact: true }).click()
  await expect(app.mainWindow.locator('[data-voice-test-result]')).toContainText('Recording…')
  const recordingFrom = Date.now()
  await expect(app.mainWindow.locator('[data-voice-test-result]')).toContainText('Last test:', { timeout: 15000 })
  const recordedMs = Date.now() - recordingFrom
  // Three one-second ticks, less the poll that noticed the start and plus the fake's finalize.
  expect(recordedMs).toBeGreaterThan(2700); expect(recordedMs).toBeLessThan(4500)
  await expect(app.mainWindow.locator('[data-voice-test-result]')).toHaveText(/^Last test: "testing one two three Cate voice" · first word \d+ ms · Deepgram$/)
  expect(await app.mainWindow.evaluate(() => window.__cateE2E!.voiceSounds())).toEqual(['start', 'stop'])
  expect(fake.messages.some((m) => Buffer.isBuffer(m))).toBe(true)
  expect(fake.messages.filter((m) => m === '{"type":"Finalize"}')).toHaveLength(1)
  // The catalog has loaded by now; the probe must still be reading real Settings text.
  expect(await cateText()).toContain('Test speech to text')
  expect(await cateText()).not.toMatch(greeting)
})
test('T-E-006 Test uses Groq once on send and gives a plain authentication error', async () => {
  await saveKey('Groq')
  await app.mainWindow.getByRole('combobox', { name: 'Primary speech service', exact: true }).selectOption('groq')
  await app.mainWindow.getByRole('button', { name: 'Test speech to text', exact: true }).click()
  await expect(app.mainWindow.locator('[data-voice-test-result]')).toContainText('transcribed in', { timeout: 15000 })
  expect(fake.requests).toHaveLength(1)
  fake.script.status = 401
  await app.mainWindow.getByRole('button', { name: 'Test speech to text', exact: true }).click()
  await expect(app.mainWindow.locator('[data-voice-test-result]')).toHaveText("Groq didn't accept your key. Replace it in Connections.", { timeout: 15000 })
})
test('T-E-002 Escape cancels Test before it closes Settings and releases the socket', async () => {
  await saveKey('Deepgram')
  await app.mainWindow.getByRole('button', { name: 'Test speech to text', exact: true }).click()
  await expect(app.mainWindow.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  await app.mainWindow.keyboard.press('Escape')
  await expect(app.mainWindow.locator('[data-voice-settings]')).toBeVisible()
  await expect.poll(() => fake.closes).toBeGreaterThan(0)
  expect(await app.mainWindow.evaluate(() => window.__cateE2E!.voiceSounds())).toEqual(['start', 'cancel'])
  await app.mainWindow.keyboard.press('Escape')
  await expect.poll(() => app.mainWindow.evaluate(() => window.__cateE2E!.voiceMicLive())).toBe(false)
})

test('T-M-002 cold-start setup exercises every Voice settings row through the UI',async()=>{
  const section=app.mainWindow.locator('[data-voice-settings]')
  await expect(section.locator('.voice-active')).toContainText('No Deepgram key — set it up in Connections')
  await saveKey('Deepgram');await saveKey('Groq')
  await expect(section.locator('.voice-active')).toContainText('✓ Ready')
  const primary=section.getByRole('combobox',{name:'Primary speech service',exact:true})
  for(const service of ['deepgram','groq']) {
    await primary.selectOption(service)
    await section.getByRole('button',{name:'Test speech to text',exact:true}).click()
    await expect(section.locator('[data-voice-test-result]')).toContainText('Last test:',{timeout:15000})
  }
  await primary.selectOption('deepgram')
  await section.getByRole('button',{name:'Add fallback',exact:true}).click()
  await expect(section.getByRole('combobox',{name:'Fallback 1',exact:true})).toHaveValue('groq')
  await section.getByRole('button',{name:'Remove Fallback 1',exact:true}).click()
  await expect(section.locator('[data-speech-slot]')).toHaveCount(1)
  await section.locator('.voice-model-trigger').click()
  await app.mainWindow.getByRole('menuitem',{name:'Fixture brain fixture',exact:true}).focus()
  await app.mainWindow.keyboard.press('Enter')
  await expect(section.locator('.voice-active')).toContainText('Fixture brain')
  const chime=section.locator('[data-anchor="finished-chime"] select')
  await chime.selectOption('bright')
  await chime.selectOption('wood')
  await chime.selectOption('soft')
  const input=section.locator('[data-srow]').filter({has:app.mainWindow.locator('[data-voice-meter]')}).locator('select')
  await input.selectOption({index:1})
  await input.selectOption('')
  const headings=await section.locator('h4').allTextContents()
  expect(headings).toEqual(['Speech to text','Voice agent','Sounds','Microphone','Shortcuts'])
  for(const label of ['Send immediately','Play sounds']) {
    const toggle=section.getByRole('switch',{name:label,exact:true})
    await expect(toggle).toHaveAttribute('aria-checked','true')
    await toggle.click();await expect(toggle).toHaveAttribute('aria-checked','false')
    await toggle.click();await expect(toggle).toHaveAttribute('aria-checked','true')
  }
  await section.getByRole('button',{name:'Play "failed"',exact:true}).click()
  await section.getByRole('button',{name:'Play "needs you"',exact:true}).click()
  await section.getByRole('button',{name:'Play',exact:true}).click()
  await expect(section.locator('[data-voice-meter]')).toBeVisible()
  await expect(section.getByRole('button',{name:'Open log',exact:true})).toHaveCount(0)
  await section.getByRole('button',{name:'Keyboard shortcuts',exact:true}).first().click()
  await expect(app.mainWindow.getByText('New Voice Conversation',{exact:true})).toBeVisible()
})
