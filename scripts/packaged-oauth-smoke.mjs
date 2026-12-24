import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { BRAND } from './brand.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const root = path.resolve(import.meta.dirname, '..')
const executablePath = path.resolve(process.env.CATE_PACKAGED_EXECUTABLE ?? path.join(root, `release/mac/${BRAND.name}.app/Contents/MacOS/${BRAND.name}`))
const providerIds = ['anthropic', 'openai-codex', 'github-copilot']

await access(executablePath)
const profileDir = makeTestTemp('packaged-oauth-smoke-')

const env = {
  ...process.env,
  CATE_E2E: '1',
  CATE_E2E_USER_DATA: profileDir,
  HOME: profileDir,
  USERPROFILE: profileDir,
  NODE_ENV: 'production',
}
delete env.ELECTRON_RUN_AS_NODE
delete env.NO_COLOR

let electronApp
try {
  process.stdout.write(`Launching unsigned packaged ${BRAND.name}...\n`)
  electronApp = await electron.launch({ executablePath, env })
  process.stdout.write('Packaged main process launched; waiting for renderer...\n')
  const window = await electronApp.firstWindow({ timeout: 30_000 })
  await window.waitForLoadState('domcontentloaded')
  const actualUserData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  assert.equal(path.resolve(actualUserData), path.resolve(profileDir), `Packaged app used unexpected profile: ${actualUserData}`)
  const authPath = path.join(actualUserData, BRAND.pinned.agentDirName, 'auth.json')
  process.stdout.write('Renderer loaded; installing OAuth network/browser guards...\n')

  await electronApp.evaluate(({ shell }) => {
    globalThis.__catePackagedOAuthSmoke = { fetches: [], externalUrls: [] }
    globalThis.fetch = (async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      globalThis.__catePackagedOAuthSmoke.fetches.push(url)
      throw new Error(`Packaged OAuth smoke forbids network access: ${url}`)
    })
    shell.openExternal = async (url) => {
      globalThis.__catePackagedOAuthSmoke.externalUrls.push(url)
    }
  })

  await window.waitForFunction(async () => {
    try {
      return (await window.electronAPI?.authListProviders?.())?.length > 0
    } catch {
      return false
    }
  }, undefined, { timeout: 20_000 })
  process.stdout.write('Auth IPC ready; starting packaged OAuth flows...\n')

  const results = []
  for (const providerId of providerIds) {
    process.stdout.write(`Starting ${providerId}...\n`)
    const result = await window.evaluate(async (id) => {
      const withTimeout = async (promise, message, timeoutMs) => {
        let timer
        try {
          return await Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs) }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }
      const events = []
      let resolveInteraction
      const interaction = new Promise((resolve) => { resolveInteraction = resolve })
      const unsubscribe = window.electronAPI.onAuthOAuthEvent((eventProviderId, event) => {
        if (eventProviderId !== id) return
        events.push(event)
        if (event.type === 'prompt' || event.type === 'select' || event.type === 'manualCode') {
          void window.electronAPI.authOAuthPromptReply(event.promptId, null)
          resolveInteraction(event.type)
        } else if (event.type === 'error') {
          resolveInteraction('error')
        }
      })
      try {
        const start = window.electronAPI.authOAuthStart(id)
        const firstInteraction = await withTimeout(interaction, `Timed out waiting for ${id} OAuth interaction`, 15_000)
        const startResult = await withTimeout(start, `Timed out waiting for ${id} OAuth cleanup`, 15_000)
        return { id, firstInteraction, startResult, events }
      } finally {
        unsubscribe()
      }
    }, providerId)

    assert.notEqual(result.firstInteraction, 'error', `${providerId}: ${JSON.stringify(result.events)}`)
    assert.equal(result.startResult.ok, false, `${providerId} unexpectedly completed sign-in`)
    assert.ok(result.events.some((event) => ['prompt', 'select', 'manualCode'].includes(event.type)), `${providerId} did not load its interactive OAuth flow`)
    assert.ok(!result.events.some((event) => event.type === 'error' && /module|import|resolve|cannot find/i.test(event.message)), `${providerId} flow module failed to load`)
    results.push(result)
  }

  const instrumentation = await electronApp.evaluate(() => globalThis.__catePackagedOAuthSmoke)
  const oauthFetches = instrumentation.fetches.filter((url) =>
    /claude\.ai\/oauth|platform\.claude\.com\/v1\/oauth|auth\.openai\.com|\/login\/(?:device\/code|oauth\/access_token)|githubcopilot\.com/.test(url),
  )
  assert.deepEqual(oauthFetches, [], `OAuth attempted network access: ${oauthFetches.join(', ')}`)

  let authContents
  try {
    authContents = await readFile(authPath, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  assert.ok(authContents === undefined || authContents.trim() === '' || authContents.trim() === '{}', `OAuth smoke wrote credentials: ${authContents}`)

  process.stdout.write(`Unsigned packaged OAuth smoke passed: ${results.map((result) => `${result.id} (${result.firstInteraction})`).join(', ')}; OAuth fetches: 0; external browser launches suppressed: ${instrumentation.externalUrls.length}; unrelated app fetches blocked: ${instrumentation.fetches.length}; credentials: untouched\n`)
} finally {
  if (electronApp) await electronApp.close().catch(() => {})
  await rm(profileDir, { recursive: true, force: true })
}
